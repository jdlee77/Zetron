// Turns single log lines into compact events. Anything not needed for the
// analysis (network statistics, version banners, ...) becomes null.

export type LogType = 'BSC' | 'SF' | 'VF';

export type EventKind =
  // VF.log
  | 'heard' // a: transceiver — voice detected at this transceiver
  | 'unheard' // a: transceiver — voice stopped at this transceiver
  | 'select' // a: transceiver — voter selected this transceiver; b: reason
  | 'vfstop' // a: transceiver — the selected transceiver's voice stopped: call over
  | 'sample' // a: transceiver; n: [f2, f3, quality, pctVoted, f6, f7]; b: tag (AC/AD/...)
  | 'rxstate' // a: transceiver; b: e.g. "Analog CTCSS"; n: [code]
  // BSC.log
  | 'rxstart' // a: voted channel; b: "Analog" | "Digital"
  | 'rxstop' // a: voted channel
  | 'squelch' // a: voted channel; b: "CTCSS" | "CDCSS"; n: [tone/code]
  | 'consolestart' // a: console interface name (DFSI-...); b: NAC
  | 'consolestop' // a: console interface name
  | 'ctrlvoice' // b: "Analog" | "Digital" — controller voice start (no channel named)
  | 'channel' // a: voted channel named in the log; b: transceiver the log binds to it, if any
  | 'assign' // a: transceiver; b: voted channel — the log states this transceiver is on this channel
  // SF.log
  | 'txstart' // a: voted channel; b: "Analog" | "Digital"
  | 'txstop' // a: voted channel
  | 'slaveon' // a: transceiver (simulcast site); b: "Analog" | "Digital"
  | 'slaveoff' // a: transceiver (simulcast site)
  | 'late' // a: voted channel; b: transceiver
  | 'synclost' // a: transceiver
  // any log
  | 'alarm'; // a: subject if known; b: message

export interface LogEvent {
  /** Stable id: re-importing the same line yields the same id. */
  id: string;
  /** System/Node id the line was imported under. */
  node: string;
  /** Timestamp as logged, encoded as UTC epoch milliseconds (no zone conversion). */
  t: number;
  src: LogType;
  k: EventKind;
  a?: string;
  b?: string;
  n?: number[];
}

export type ParsedLine = Omit<LogEvent, 'id' | 'node' | 'src'>;

const TS = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{3}) /;

/** "2026-10-13 07:26:36.631" -> epoch ms, treating the logged time as UTC. */
export function parseTimestamp(line: string): number | null {
  const m = TS.exec(line);
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]);
}

/** SF.log writes "andonFire" for BandonFire (first letter cut off). */
export function normalizeName(name: string): string {
  return name.startsWith('andonFire-') ? 'B' + name : name;
}

const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

function parseVF(rest: string): Omit<ParsedLine, 't'> | null {
  let m: RegExpExecArray | null;
  if (rest.startsWith('SOCK') || rest.includes('STATS_UPDATE')) return null;

  if ((m = /^VF\s+\(\d+\) Active Receiver Output: ([^,]+),(-?\d+),(-?\d+),(-?\d+),(-?\d+),(-?\d+),(-?\d+),(\w+)/.exec(rest))) {
    return { k: 'sample', a: m[1], b: m[8], n: [+m[2], +m[3], +m[4], +m[5], +m[6], +m[7]] };
  }
  if ((m = /^VF\s+\(\d+\) \[([^\]]+)\] (?:analog|digital|PN|\w+) voice detected/i.exec(rest))) {
    return { k: 'heard', a: m[1] };
  }
  if ((m = /^VF\s+\(\d+\) \[([^\]]+)\] \(voice ID \d+\) (\w+) voice started/.exec(rest))) {
    return { k: 'select', a: m[1], b: 'voice start' };
  }
  if ((m = /^VF\s+\(\d+\) Switching active \w+ channel to \[?([^\]\s]+)\]? due to (.+)$/.exec(rest))) {
    return { k: 'select', a: m[1], b: m[2].trim() };
  }
  if ((m = /^VF\s+\(\d+\) \[([^\]]+)\] \w+ voice STOP\s*$/.exec(rest))) {
    return { k: 'vfstop', a: m[1] };
  }
  if ((m = /^VF\s+\(\d+\) \[([^\]]+)\] (?:\w+ voice stop(?: on non active channel)?)\s*$/.exec(rest))) {
    return { k: 'unheard', a: m[1] };
  }
  if ((m = /^TCVR\(\d+\) \[([^\]]+)\] Rx state (.+?), code (\d+)/.exec(rest))) {
    const state = m[2].trim();
    if (/^Idle|^Closed/.test(state)) return null;
    return { k: 'rxstate', a: m[1], b: state, n: [+m[3]] };
  }
  if ((m = /^FMAN\(\d+\) (RaiseAlarm|ClearAlarm|SendAlert): (.+?)(?:, sourceId=.*)?$/.exec(rest))) {
    const subj = /Transceiver (\S+)/.exec(m[2]);
    return { k: 'alarm', a: subj?.[1], b: `${m[1]}: ${m[2]}` };
  }
  if ((m = /^VF\s+\(\d+\) \[([^\]]+)\] Advisory Id=HOST SubType=BUFFER_OVERFLOW/.exec(rest))) {
    return { k: 'alarm', a: m[1], b: 'Buffer overflow (VF)' };
  }
  if ((m = /^TCVR\(\d+\) Connection failed \[[^\]]*\] to transceiver (\S+)/.exec(rest))) {
    return { k: 'alarm', a: m[1], b: 'Connection to transceiver failed' };
  }
  if ((m = /^VF\s+\(\d+\) \[([^\]]+)\] Connection failed to BSC/.exec(rest))) {
    return { k: 'alarm', a: m[1], b: 'Connection to BSC failed' };
  }
  return null;
}

/** BSC bracket names like "Receiver_CB-Blossom-Ch1_CB-Ch1-PD1" or "Simulcast_Ch2-LAW2". */
function boundChannel(bracket: string): string | null {
  let m = /^Receiver_.+-Ch\d+_(.+)$/.exec(bracket);
  if (m) return m[1];
  m = /^Simulcast_(.+)$/.exec(bracket);
  if (m) return m[1];
  return null;
}

/** Transceiver bound in a "Receiver_<tcvr>_<channel>" bracket. */
function boundTransceiver(bracket: string): string | undefined {
  return /^Receiver_(.+-Ch\d+)_.+$/.exec(bracket)?.[1];
}

/** Voted channel named by a BSC "[...]" bracket, if any. */
function bracketChannel(bracket: string): string | null {
  const bound = boundChannel(bracket);
  if (bound) return bound;
  if (bracket.startsWith('DFSI-')) return null; // console interface, not a channel
  return /^(?:[A-Za-z0-9]+-)?Ch\d+-[A-Za-z0-9]+$/.test(bracket) ? bracket : null;
}

function parseBSC(rest: string): Omit<ParsedLine, 't'> | null {
  let m: RegExpExecArray | null;
  if (rest.includes('STATS_UPDATE')) {
    // Statistics are dropped, but they reveal which voted channels exist.
    m = /^TCVR\(\d+\) \[([^\]]+)\]/.exec(rest);
    const ch = m ? bracketChannel(m[1]) : null;
    return ch ? { k: 'channel', a: ch, b: boundTransceiver(m![1]) } : null;
  }

  if ((m = /^TCVR\(\d+\) \[([^\]]+)\] Start (\w+) voice rx/.exec(rest))) {
    return { k: 'rxstart', a: m[1], b: titleCase(m[2]) };
  }
  if ((m = /^TCVR\(\d+\) \[([^\]]+)\] Stop (\w+) voice rx/.exec(rest))) {
    return { k: 'rxstop', a: m[1] };
  }
  if ((m = /^TCVR\(\d+\) \[([^\]]+)\] \w+ : (CTCSS|CDCSS) Detection (?:Tone|Code): (\d+)/.exec(rest))) {
    return { k: 'squelch', a: m[1], b: m[2], n: [+m[3]] };
  }
  if ((m = /^TCVR\(\d+\) \[DFSI-([^\]]+)\] TransmitStartInd from host, NAC=(\S+)/.exec(rest))) {
    return { k: 'consolestart', a: m[1], b: m[2] };
  }
  if ((m = /^TCVR\(\d+\) \[DFSI-([^\]]+)\] TransmitStopInd/.exec(rest))) {
    return { k: 'consolestop', a: m[1] };
  }
  if ((m = /^CTRL\(\d+\) \[[^\]]*\] (\w+) Start voice event/.exec(rest))) {
    return { k: 'ctrlvoice', b: titleCase(m[1]) };
  }
  if ((m = /^FMAN\(\d+\) (RaiseAlarm|ClearAlarm|SendAlert): (.+?)(?:, sourceId=.*)?$/.exec(rest))) {
    const subj = /Transceiver (\S+)/.exec(m[2])?.[1];
    return { k: 'alarm', a: subj ? (boundChannel(subj) ?? subj) : undefined, b: `${m[1]}: ${m[2]}` };
  }
  if ((m = /^TCVR\(\d+\) \[([^\]]+)\] Advisory Id=HOST SubType=BUFFER_OVERFLOW/.exec(rest))) {
    const ch = boundChannel(m[1]) ?? m[1];
    return { k: 'alarm', a: ch, b: 'Buffer overflow (BSC)' };
  }
  if ((m = /^TCVR\(\d+\) TransceiverManager: transceiver (\S+) failed/.exec(rest))) {
    return { k: 'alarm', a: boundChannel(m[1]) ?? m[1], b: `Transceiver ${m[1]} failed` };
  }
  if ((m = /^TCVR\(\d+\) \[([^\]]+)\] /.exec(rest))) {
    const ch = bracketChannel(m[1]);
    if (ch) return { k: 'channel', a: ch, b: boundTransceiver(m[1]) };
  }
  return null;
}

function parseSF(rest: string): Omit<ParsedLine, 't'> | null {
  let m: RegExpExecArray | null;
  if (rest.startsWith('Xudp(')) return null;

  if ((m = /^SimulcastSlave\(([^)]+)\): EventInd sessionId: \d+ slaveTime \d+ (.+?)\s*$/.exec(rest))) {
    const slave = normalizeName(m[1]);
    const what = m[2];
    const act = /^Activated (\w+)/.exec(what);
    if (act) return { k: 'slaveon', a: slave, b: titleCase(act[1]) };
    if (what === 'Session Closed' || what === 'Session Timeout') return { k: 'slaveoff', a: slave };
    if (what === 'Sync Lost') return { k: 'synclost', a: slave };
    return null;
  }
  if ((m = /^Channel\(([^)]+)\): (\w+) transmission starting/.exec(rest))) {
    return { k: 'txstart', a: m[1], b: titleCase(m[2]) };
  }
  if ((m = /^Channel\(([^)]+)\): (\w+) transmission stopped/.exec(rest))) {
    return { k: 'txstop', a: m[1] };
  }
  if ((m = /^Channel\(([^)]+)\): Slave\(([^)]+)\) now assigned/.exec(rest))) {
    return { k: 'assign', a: normalizeName(m[2]), b: m[1] };
  }
  if ((m = /^Channel\(([^)]+)\): Late start call on slave (\S+)/.exec(rest))) {
    return { k: 'late', a: m[1], b: normalizeName(m[2]) };
  }
  if ((m = /^SimulcastSlave\(([^)]+)\): Session id \d+ Tx Failed: Reason - (.+)$/.exec(rest))) {
    return { k: 'alarm', a: normalizeName(m[1]), b: `Simulcast Tx failed: ${m[2].trim()}` };
  }
  if ((m = /^SimulcastSlave\(([^)]+)\): Updating failure status with Network=Failed/.exec(rest))) {
    return { k: 'alarm', a: normalizeName(m[1]), b: 'Simulcast network failed' };
  }
  if ((m = /^SimulcastSlave\(([^)]+)\): Slave socket failure/.exec(rest))) {
    return { k: 'alarm', a: normalizeName(m[1]), b: 'Simulcast slave socket failure' };
  }
  return null;
}

/** Parse one line. Returns null for lines the analyzer does not keep. */
export function parseLine(type: LogType, rawLine: string): ParsedLine | null {
  const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
  const t = parseTimestamp(line);
  if (t === null) return null;
  const rest = line.slice(24);
  const p = type === 'VF' ? parseVF(rest) : type === 'BSC' ? parseBSC(rest) : parseSF(rest);
  return p ? { t, ...p } : null;
}

/** Work out a file's log type from its name, falling back to its content. */
export function detectLogType(fileName: string, sample: string): LogType | null {
  const base = fileName.toLowerCase().replace(/^.*[\\/]/, '');
  if (/^bsc/.test(base)) return 'BSC';
  if (/^sf/.test(base)) return 'SF';
  if (/^vf/.test(base)) return 'VF';
  if (/ VF\s+\(\d+\) /.test(sample) || /Active Receiver Output/.test(sample)) return 'VF';
  if (/SimulcastSlave\(|Channel\([^)]*\): /.test(sample)) return 'SF';
  if (/ CTRL\(\d+\) /.test(sample) || /Start \w+ voice rx/.test(sample)) return 'BSC';
  return null;
}

/** Fast 53-bit string hash (cyrb53). */
export function hash53(str: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * Parses a whole file's lines into events with stable ids. Identical lines in
 * one file are told apart by their occurrence count, so importing the same
 * file (or a longer copy of it) again produces the same ids and adds nothing.
 */
export class LineParser {
  private seen = new Map<string, number>();
  private channels = new Set<string>();
  private readonly type: LogType;
  private readonly node: string;
  constructor(type: LogType, node: string) {
    this.type = type;
    this.node = node;
  }

  parse(rawLine: string): LogEvent | null {
    const p = parseLine(this.type, rawLine);
    if (!p) return null;
    if (p.k === 'channel') {
      // One per channel per file is enough to know it exists.
      const key = `${p.a}|${p.b ?? ''}`;
      if (this.channels.has(key)) return null;
      this.channels.add(key);
    }
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const h = hash53(line);
    const occ = this.seen.get(h) ?? 0;
    this.seen.set(h, occ + 1);
    return { id: `${this.node}|${this.type}|${p.t}|${h}|${occ}`, node: this.node, src: this.type, ...p };
  }
}
