// Builds the analysis (Calls, who heard them, who was selected, who
// transmitted) from parsed events. Pure: no storage or DOM.

import { ChannelResolver, isChannelName, isTransceiverName, siteOf } from './channels.ts';
import type { LogEvent } from './parse.ts';

export interface Seg {
  s: number;
  e: number;
}

export interface Sample {
  t: number;
  q: number;
  pct: number;
  tag: string;
}

export type TrafficType = 'Analog' | 'Digital' | 'Unknown';
export type Squelch = 'CTCSS' | 'CDCSS';

export interface Selection {
  t: number;
  tcvr: string;
}

export interface Call {
  id: string;
  channel: string;
  start: number;
  end: number;
  /** True when the log ended before the call did. */
  open: boolean;
  origin: 'Radio' | 'Console';
  traffic: TrafficType;
  squelch?: Squelch;
  /** CTCSS tone or CDCSS code number as logged. */
  code?: number;
  nac?: string;
  /** Console interface the call came through, as logged (e.g. "DFSI-Ch3-NC911"). */
  via?: string;
  /** Each change of Selected Site during the call, in order. */
  selected: Selection[];
  heardBy: string[];
  transmitted: string[];
  lateStarts: string[];
  alarms: string[];
}

export interface Marker {
  t: number;
  kind: 'alarm' | 'late' | 'synclost';
  channel?: string;
  tcvr?: string;
  text: string;
}

export interface Model {
  channels: string[];
  tcvrsByChannel: Map<string, string[]>;
  calls: Call[];
  heard: Map<string, Seg[]>;
  selectedSegs: Map<string, Seg[]>;
  samples: Map<string, Sample[]>;
  tx: Map<string, Seg[]>;
  markers: Marker[];
  /** Observed range of the raw quality figure, for scaling bar heights. */
  qRange: [number, number];
  extent: [number, number] | null;
}

/** Voted Channel names that appear in a set of events. */
export function channelsInEvents(events: Iterable<LogEvent>): Set<string> {
  const out = new Set<string>();
  for (const e of events) {
    if (!e.a) continue;
    if (e.k === 'rxstart' || e.k === 'rxstop' || e.k === 'squelch' || e.k === 'channel' || e.k === 'txstart' || e.k === 'late') {
      if (isChannelName(e.a)) out.add(e.a);
    }
    if (e.k === 'assign' && e.b && isChannelName(e.b)) out.add(e.b);
  }
  return out;
}

/** Transceiver -> Voted Channel mappings that the logs state outright. */
export function assignmentsInEvents(events: Iterable<LogEvent>): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of events) {
    if (e.k === 'channel' && e.b && e.a) out.set(e.b, e.a);
    else if (e.k === 'assign' && e.a && e.b) out.set(e.a, e.b);
    else if (e.k === 'late' && e.a && e.b) out.set(e.b, e.a);
  }
  return out;
}

/** Transceiver names that appear in a set of events. */
export function transceiversInEvents(events: Iterable<LogEvent>): Set<string> {
  const out = new Set<string>();
  for (const e of events) {
    if (e.k === 'sample' || e.k === 'heard' || e.k === 'select' || e.k === 'slaveon') out.add(e.a!);
  }
  return out;
}

export function trafficFromTag(tag: string | undefined): { traffic: TrafficType; squelch?: Squelch } {
  if (!tag) return { traffic: 'Unknown' };
  const t = tag.toUpperCase();
  const traffic: TrafficType = t[0] === 'A' ? 'Analog' : t[0] === 'D' ? 'Digital' : 'Unknown';
  const squelch: Squelch | undefined = traffic === 'Analog' ? (t[1] === 'C' ? 'CTCSS' : t[1] === 'D' ? 'CDCSS' : undefined) : undefined;
  return { traffic, squelch };
}

function trafficFromRxState(state: string): { traffic: TrafficType; squelch?: Squelch } {
  const traffic: TrafficType = /analog/i.test(state) ? 'Analog' : /digital|p25|dmr/i.test(state) ? 'Digital' : 'Unknown';
  const squelch: Squelch | undefined = /CTCSS/.test(state) ? 'CTCSS' : /CDCSS|DCS/.test(state) ? 'CDCSS' : undefined;
  return { traffic, squelch };
}

const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
  const a = m.get(k);
  if (a) a.push(v);
  else m.set(k, [v]);
};

/** Index of first seg whose end >= t (segs sorted by start, non-overlapping per key). */
function firstEndingAfter(segs: Seg[], t: number): number {
  let lo = 0;
  let hi = segs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid].e < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function overlaps(segs: Seg[] | undefined, s: number, e: number): boolean {
  if (!segs) return false;
  const i = firstEndingAfter(segs, s);
  return i < segs.length && segs[i].s <= e;
}

/** Index of first item with t >= value in a list sorted by t. */
export function lowerBound<T extends { t: number }>(list: T[], value: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].t < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

interface OpenCall {
  start: number;
  traffic: TrafficType;
  squelch?: Squelch;
  code?: number;
  nac?: string;
  via?: string;
  selected: Selection[];
}

const MATCH_TOLERANCE = 1500;

/**
 * @param knownChannels Voted Channel identifiers seen in the System's logs (all Nodes).
 * @param stated Transceiver -> channel mappings the System's logs state outright.
 * @param configured The System's Channel Map (label -> channel); always wins.
 */
export function buildModel(
  input: LogEvent[],
  knownChannels: Iterable<string> = [],
  stated: Record<string, string> = {},
  configured: Record<string, string> = {},
): Model {
  const events = [...input].sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : 1));
  const known = new Set<string>(knownChannels);
  for (const c of channelsInEvents(events)) known.add(c);
  const assignments = new Map(Object.entries(stated));
  for (const [t, c] of assignmentsInEvents(events)) assignments.set(t, c);
  for (const [t, c] of Object.entries(configured)) assignments.set(t, c);
  for (const c of Object.values(configured)) known.add(c);
  const res = new ChannelResolver(known, assignments);

  const heard = new Map<string, Seg[]>();
  const selectedSegs = new Map<string, Seg[]>();
  const samples = new Map<string, Sample[]>();
  const tx = new Map<string, Seg[]>();
  const markers: Marker[] = [];
  const rxStates = new Map<string, { t: number; state: string; code: number }[]>();
  const tcvrChannel = new Map<string, string>();
  const channelSet = new Set<string>(known);

  const heardOpen = new Map<string, number>();
  const heardOnCh = new Map<string, Set<string>>();
  const txOpen = new Map<string, number>();
  const selOpen = new Map<string, { tcvr: string; s: number }>();
  const vfOpen = new Map<string, OpenCall>();
  const rxOpen = new Map<string, OpenCall>();
  const consoleOpen = new Map<string, OpenCall>();
  const pendingSquelch = new Map<string, { t: number; squelch: Squelch; code: number }>();
  let lastConsole: OpenCall | null = null;
  let pendingCtrl: { t: number; traffic: TrafficType } | null = null;

  const vfCalls: (OpenCall & { channel: string; end: number; open: boolean })[] = [];
  const bscCalls: (OpenCall & { channel: string; end: number; open: boolean; origin: 'Radio' | 'Console' })[] = [];

  let qMin = Infinity;
  let qMax = -Infinity;

  const chOf = (tcvr: string) => {
    let ch = tcvrChannel.get(tcvr);
    if (!ch) {
      ch = res.forTransceiver(tcvr);
      tcvrChannel.set(tcvr, ch);
      channelSet.add(ch);
    }
    return ch;
  };
  const closeSelection = (ch: string, t: number) => {
    const o = selOpen.get(ch);
    if (o) {
      push(selectedSegs, o.tcvr, { s: o.s, e: t });
      selOpen.delete(ch);
    }
  };

  for (const ev of events) {
    const t = ev.t;
    const a = ev.a ?? '';
    switch (ev.k) {
      case 'heard': {
        const ch = chOf(a);
        if (!heardOpen.has(a)) heardOpen.set(a, t);
        let set = heardOnCh.get(ch);
        if (!set) heardOnCh.set(ch, (set = new Set()));
        set.add(a);
        break;
      }
      case 'unheard': {
        const s = heardOpen.get(a);
        if (s !== undefined) {
          push(heard, a, { s, e: t });
          heardOpen.delete(a);
        }
        // Safety net: the voter does not always log "voice STOP" for the
        // selected transceiver. Once nothing on the channel is heard, the call is over.
        const ch = chOf(a);
        const set = heardOnCh.get(ch);
        set?.delete(a);
        const call = vfOpen.get(ch);
        if (call && (!set || set.size === 0)) {
          vfCalls.push({ ...call, channel: ch, end: t, open: false });
          vfOpen.delete(ch);
          closeSelection(ch, t);
        }
        break;
      }
      case 'select': {
        const ch = chOf(a);
        let call = vfOpen.get(ch);
        if (!call) {
          // "Switching ... due to voice stop" can name a transceiver after its
          // call already ended; only a real start opens a call.
          if (ev.b !== 'voice start' && !heardOpen.has(a)) break;
          call = { start: t, traffic: 'Unknown', selected: [] };
          vfOpen.set(ch, call);
        }
        const last = call.selected[call.selected.length - 1];
        if (!last || last.tcvr !== a) call.selected.push({ t, tcvr: a });
        const o = selOpen.get(ch);
        if (!o || o.tcvr !== a) {
          closeSelection(ch, t);
          selOpen.set(ch, { tcvr: a, s: t });
        }
        break;
      }
      case 'vfstop': {
        const ch = chOf(a);
        const call = vfOpen.get(ch);
        if (call) {
          vfCalls.push({ ...call, channel: ch, end: t, open: false });
          vfOpen.delete(ch);
        }
        closeSelection(ch, t);
        const s = heardOpen.get(a);
        if (s !== undefined) {
          push(heard, a, { s, e: t });
          heardOpen.delete(a);
        }
        heardOnCh.get(ch)?.delete(a);
        break;
      }
      case 'sample': {
        chOf(a);
        const n = ev.n ?? [];
        const q = n[2] ?? 0;
        if (q < qMin) qMin = q;
        if (q > qMax) qMax = q;
        push(samples, a, { t, q, pct: n[3] ?? 0, tag: ev.b ?? '' });
        break;
      }
      case 'rxstate':
        chOf(a);
        push(rxStates, a, { t, state: ev.b ?? '', code: ev.n?.[0] ?? 0 });
        break;
      case 'squelch': {
        const sq = ev.b as Squelch;
        const call = rxOpen.get(a);
        if (call && !call.squelch) {
          call.squelch = sq;
          call.code = ev.n?.[0];
        } else pendingSquelch.set(a, { t, squelch: sq, code: ev.n?.[0] ?? 0 });
        break;
      }
      case 'rxstart': {
        channelSet.add(a);
        if (rxOpen.has(a)) break;
        const p = pendingSquelch.get(a);
        const call: OpenCall = { start: t, traffic: (ev.b as TrafficType) ?? 'Unknown', selected: [] };
        if (p && t - p.t <= 50) {
          call.squelch = p.squelch;
          call.code = p.code;
        }
        pendingSquelch.delete(a);
        rxOpen.set(a, call);
        break;
      }
      case 'rxstop': {
        const call = rxOpen.get(a);
        if (call) {
          bscCalls.push({ ...call, channel: a, end: t, open: false, origin: 'Radio' });
          rxOpen.delete(a);
        }
        break;
      }
      case 'consolestart': {
        const ch = res.forConsole(a);
        channelSet.add(ch);
        if (consoleOpen.has(ch)) break;
        const call: OpenCall = { start: t, traffic: 'Unknown', nac: ev.b, via: `DFSI-${a}`, selected: [] };
        if (pendingCtrl && t - pendingCtrl.t <= 10) call.traffic = pendingCtrl.traffic;
        pendingCtrl = null;
        consoleOpen.set(ch, call);
        lastConsole = call;
        break;
      }
      case 'ctrlvoice':
        // Logged in the same millisecond as the console start, either side of it.
        if (lastConsole && t - lastConsole.start <= 10 && lastConsole.traffic === 'Unknown') {
          lastConsole.traffic = (ev.b as TrafficType) ?? 'Unknown';
        } else pendingCtrl = { t, traffic: (ev.b as TrafficType) ?? 'Unknown' };
        break;
      case 'consolestop': {
        const ch = res.forConsole(a);
        const call = consoleOpen.get(ch);
        if (call) {
          bscCalls.push({ ...call, channel: ch, end: t, open: false, origin: 'Console' });
          consoleOpen.delete(ch);
        }
        break;
      }
      case 'assign':
        chOf(a);
        break;
      case 'channel':
      case 'txstart':
      case 'txstop':
        if (a) channelSet.add(a);
        break;
      case 'slaveon':
        chOf(a);
        if (!txOpen.has(a)) txOpen.set(a, t);
        break;
      case 'slaveoff': {
        const s = txOpen.get(a);
        if (s !== undefined) {
          push(tx, a, { s, e: t });
          txOpen.delete(a);
        }
        break;
      }
      case 'late':
        markers.push({ t, kind: 'late', channel: a, tcvr: ev.b, text: `Late start at ${ev.b}` });
        if (ev.b) chOf(ev.b);
        break;
      case 'synclost':
        markers.push({ t, kind: 'synclost', channel: chOf(a), tcvr: a, text: `Simulcast sync lost at ${a}` });
        break;
      case 'alarm': {
        let channel: string | undefined;
        let tcvr: string | undefined;
        if (a && isChannelName(a)) channel = a;
        else if (a && isTransceiverName(a)) {
          tcvr = a;
          channel = chOf(a);
        }
        markers.push({ t, kind: 'alarm', channel, tcvr, text: ev.b ?? 'Alarm' });
        break;
      }
    }
  }

  const lastT = events.length ? events[events.length - 1].t : 0;
  for (const [k, s] of heardOpen) push(heard, k, { s, e: lastT });
  for (const [k, s] of txOpen) push(tx, k, { s, e: lastT });
  for (const ch of [...selOpen.keys()]) closeSelection(ch, lastT);
  for (const [ch, c] of vfOpen) vfCalls.push({ ...c, channel: ch, end: lastT, open: true });
  for (const [ch, c] of rxOpen) bscCalls.push({ ...c, channel: ch, end: lastT, open: true, origin: 'Radio' });
  for (const [ch, c] of consoleOpen) bscCalls.push({ ...c, channel: ch, end: lastT, open: true, origin: 'Console' });
  for (const m of [heard, tx, selectedSegs]) for (const segs of m.values()) segs.sort((x, y) => x.s - y.s);

  // Merge: BSC gives exact call boundaries; VF gives the voting. A VF call
  // that overlaps a BSC radio call on the same channel is the same Call.
  const radioByCh = new Map<string, typeof bscCalls>();
  for (const c of bscCalls) if (c.origin === 'Radio') push(radioByCh, c.channel, c);
  const merged = [...bscCalls];
  for (const v of vfCalls) {
    const cands = radioByCh.get(v.channel) ?? [];
    const hit = cands.find((c) => c.start - MATCH_TOLERANCE <= v.end && v.start <= c.end + MATCH_TOLERANCE);
    if (hit) {
      for (const s of v.selected) {
        const last = hit.selected[hit.selected.length - 1];
        if (!last || last.tcvr !== s.tcvr) hit.selected.push(s);
      }
    } else merged.push({ ...v, origin: 'Radio' });
  }

  // Per-channel transceiver lists.
  const tcvrsByChannel = new Map<string, string[]>();
  for (const [tcvr, ch] of tcvrChannel) push(tcvrsByChannel, ch, tcvr);
  for (const list of tcvrsByChannel.values()) list.sort();
  for (const ch of tcvrsByChannel.keys()) channelSet.add(ch);

  const markersByCh = new Map<string, Marker[]>();
  markers.sort((x, y) => x.t - y.t);
  for (const m of markers) if (m.channel) push(markersByCh, m.channel, m);

  const calls: Call[] = merged.map((c) => {
    const tcvrs = tcvrsByChannel.get(c.channel) ?? [];
    const s = c.start;
    const e = c.end;
    const heardBy = tcvrs.filter((x) => overlaps(heard.get(x), s, e));
    const transmitted = tcvrs.filter((x) => overlaps(tx.get(x), s, e + 500));
    let selected = c.selected;
    if (!selected.length) {
      selected = tcvrs
        .filter((x) => overlaps(selectedSegs.get(x), s, e))
        .map((x) => {
          const segs = selectedSegs.get(x)!;
          return { t: Math.max(s, segs[firstEndingAfter(segs, s)].s), tcvr: x };
        })
        .sort((p, q) => p.t - q.t);
    }
    let traffic = c.traffic;
    let squelch = c.squelch;
    let code = c.code;
    // Fill in traffic type and squelch from the voter when BSC did not say.
    const probe = selected[0]?.tcvr ?? heardBy[0];
    if (probe && (traffic === 'Unknown' || !squelch) && c.origin === 'Radio') {
      const list = samples.get(probe) ?? [];
      const i = lowerBound(list, s - MATCH_TOLERANCE);
      const smp = list[i] && list[i].t <= e + MATCH_TOLERANCE ? list[i] : undefined;
      const states = rxStates.get(probe) ?? [];
      const j = lowerBound(states, s - MATCH_TOLERANCE);
      const st = states[j] && states[j].t <= e ? states[j] : undefined;
      const fromState = st ? trafficFromRxState(st.state) : undefined;
      const fromTag = trafficFromTag(smp?.tag);
      if (traffic === 'Unknown') traffic = fromState?.traffic !== 'Unknown' && fromState ? fromState.traffic : fromTag.traffic;
      if (!squelch) {
        squelch = fromState?.squelch ?? fromTag.squelch;
        if (st && code === undefined) code = st.code;
      }
    }
    const chMarkers = markersByCh.get(c.channel) ?? [];
    const lateStarts: string[] = [];
    const alarms: string[] = [];
    for (let i = lowerBound(chMarkers, s - 500); i < chMarkers.length && chMarkers[i].t <= e; i++) {
      const m = chMarkers[i];
      if (m.kind === 'late' && m.tcvr) lateStarts.push(m.tcvr);
      else if (m.kind === 'alarm') alarms.push(m.text);
    }
    return {
      id: `${c.channel}@${c.start}:${c.origin[0]}`,
      channel: c.channel,
      start: s,
      end: e,
      open: c.open,
      origin: c.origin,
      traffic,
      squelch,
      code,
      nac: c.nac,
      via: c.via,
      selected,
      heardBy,
      transmitted,
      lateStarts: [...new Set(lateStarts)],
      alarms,
    };
  });
  calls.sort((x, y) => x.start - y.start || (x.channel < y.channel ? -1 : 1));

  return {
    channels: [...channelSet].sort(),
    tcvrsByChannel,
    calls,
    heard,
    selectedSegs,
    samples,
    tx,
    markers,
    qRange: qMin <= qMax ? [qMin, qMax] : [0, 1],
    extent: events.length ? [events[0].t, lastT] : null,
  };
}

export interface CallFilter {
  from: number;
  to: number;
  channels: Set<string> | null;
  sites: Set<string> | null;
}

export function callMatches(c: Call, f: CallFilter): boolean {
  if (c.end < f.from || c.start > f.to) return false;
  if (f.channels && !f.channels.has(c.channel)) return false;
  if (f.sites) {
    const any = (list: string[]) => list.some((x) => f.sites!.has(siteOf(x)));
    if (!any(c.heardBy) && !any(c.transmitted) && !c.selected.some((s) => f.sites!.has(siteOf(s.tcvr)))) return false;
  }
  return true;
}

export function trafficLabel(c: Pick<Call, 'traffic' | 'squelch'>): string {
  return c.squelch ? `${c.traffic} ${c.squelch}` : c.traffic;
}
