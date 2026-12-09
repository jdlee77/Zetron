// Maps Transceivers ("CB-Blossom-Ch1") and console interfaces to the Voted
// Channel they belong to, using only the channel identifiers that appear in
// the System's own logs (e.g. "CB-Ch1-PD1", "Ch2-LAW2"). Labels are never
// invented: a transceiver that cannot be placed goes under UNASSIGNED.
//
// VF.log does not name the channel, so the mapping comes from, in order:
//   1. what the logs state outright: BSC "Receiver_<tcvr>_<channel>" bindings
//      and SF "Channel(<channel>): ... slave <tcvr>" lines;
//   2. a stated mapping for another site in the same group on the same channel
//      number ("Receiver_CB-Blossom-Ch1_CB-Ch1-PD1" places every "CB-*-Ch1");
//   3. naming: a channel identifier from the logs with the same prefix and
//      number ("NB-DHS-Ch2" -> "NB-Ch2-Fire"), or, for sites without a group
//      prefix, the one channel with no prefix and that number ("Bennett-Ch2" -> "Ch2-LAW2").

export const UNASSIGNED = 'Unassigned';

/** Row for a transceiver that cannot be placed: "Unassigned · CB-Tribe-Ch4". */
export const unassignedRow = (tcvr: string) => `${UNASSIGNED} · ${tcvr}`;
export const isUnassigned = (channel: string) => channel.startsWith(UNASSIGNED);

const CHANNEL = /^(?:([A-Za-z0-9]+)-)?Ch(\d+)-([A-Za-z0-9]+)$/;
const TRANSCEIVER = /^(.+)-Ch(\d+)$/;

export interface ChannelName {
  prefix: string;
  n: number;
}

export function parseChannelName(name: string): ChannelName | null {
  const m = CHANNEL.exec(name);
  return m ? { prefix: m[1] ?? '', n: +m[2] } : null;
}

export function isChannelName(name: string): boolean {
  return CHANNEL.test(name);
}

export function isTransceiverName(name: string): boolean {
  return TRANSCEIVER.test(name) && !CHANNEL.test(name);
}

/** "CB-Blossom-Ch1" -> "CB-Blossom" */
export function siteOf(transceiver: string): string {
  const m = TRANSCEIVER.exec(transceiver);
  return m ? m[1] : transceiver;
}

/** Group prefix and channel number of a transceiver: "CB-Blossom-Ch1" -> CB|1, "Bennett-Ch2" -> |2. */
function groupKey(tcvr: string): string | null {
  const m = TRANSCEIVER.exec(tcvr);
  if (!m) return null;
  const dash = m[1].indexOf('-');
  return `${dash > 0 ? m[1].slice(0, dash) : ''}|${+m[2]}`;
}

export class ChannelResolver {
  private known: Set<string>;
  private byName = new Map<string, string[]>();
  private byGroup = new Map<string, string>();
  private stated: Map<string, string>;
  private cache = new Map<string, string>();

  constructor(knownChannels: Iterable<string>, stated: Map<string, string> | Record<string, string> = new Map()) {
    this.known = new Set(knownChannels);
    this.stated = stated instanceof Map ? new Map(stated) : new Map(Object.entries(stated));
    for (const c of [...this.known].sort()) {
      const p = parseChannelName(c);
      if (!p) continue;
      const key = `${p.prefix}|${p.n}`;
      const list = this.byName.get(key);
      if (list) list.push(c);
      else this.byName.set(key, [c]);
    }
    for (const [tcvr, ch] of this.stated) {
      const g = groupKey(tcvr);
      if (g && !this.byGroup.has(g)) this.byGroup.set(g, ch);
    }
  }

  /** Voted Channel for a transceiver name such as "Bennett-Ch2", or its own Unassigned row. */
  forTransceiver(tcvr: string): string {
    const hit = this.cache.get(tcvr);
    if (hit) return hit;
    let result = this.stated.get(tcvr);
    if (!result) {
      const g = groupKey(tcvr);
      const byGroup = g ? this.byGroup.get(g) : undefined;
      const byName = g ? this.byName.get(g) : undefined;
      // Only an unambiguous name match counts.
      result = byGroup ?? (byName && byName.length === 1 ? byName[0] : unassignedRow(tcvr));
    }
    this.cache.set(tcvr, result);
    return result;
  }

  /** Voted Channel for a console interface "Ch3-NC911" (from "DFSI-Ch3-NC911"). */
  forConsole(iface: string): string {
    if (this.known.has(iface)) return iface;
    const p = parseChannelName(iface);
    const list = p ? this.byName.get(`${p.prefix}|${p.n}`) : undefined;
    return list && list.length === 1 ? list[0] : iface;
  }
}
