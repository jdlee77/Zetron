// Exported Views (JSON), the Call list as CSV, and time helpers.

import { ChannelResolver, isChannelName, isTransceiverName, siteOf } from './channels.ts';
import { trafficLabel, type Call } from './model.ts';
import type { ChannelMapRow } from './channelmap.ts';
import type { SitePositions } from './sites.ts';
import type { LogEvent } from './parse.ts';

export const VIEW_FORMAT = 'zetron-voting-view';

export interface ViewFilters {
  /** Query range, epoch ms as logged. */
  from: number;
  to: number;
  channels: string[] | null;
  sites: string[] | null;
}

export interface ViewFile {
  format: typeof VIEW_FORMAT;
  version: 1;
  exportedAt: string;
  system: string;
  node: string;
  filters: ViewFilters;
  window: { end: number; span: number };
  expanded: string[];
  pinned: string[];
  channels: string[];
  /** Transceiver -> Voted Channel as stated in the System's logs. */
  assignments?: Record<string, string>;
  /** The System's Channel Map, if one was set. */
  channelMap?: ChannelMapRow[];
  /** Where each Site is, if placed. */
  sites?: SitePositions;
  events: LogEvent[];
}

/** Keeps the events that belong to the chosen channels (all, when none chosen). */
export function eventsForChannels(
  events: LogEvent[],
  knownChannels: string[],
  channels: string[] | null,
  assignments: Record<string, string> = {},
): LogEvent[] {
  if (!channels) return events;
  const want = new Set(channels);
  const res = new ChannelResolver(knownChannels, assignments);
  return events.filter((e) => {
    if (!e.a) return true;
    if (e.k === 'consolestart' || e.k === 'consolestop') return want.has(res.forConsole(e.a));
    if (isChannelName(e.a)) return want.has(e.a);
    if (isTransceiverName(e.a)) return want.has(res.forTransceiver(e.a));
    return true;
  });
}

export function parseViewFile(text: string): ViewFile {
  let v: ViewFile;
  try {
    v = JSON.parse(text);
  } catch {
    throw new Error('Not a JSON file');
  }
  if (!v || v.format !== VIEW_FORMAT || v.version !== 1 || !Array.isArray(v.events) || !v.filters) {
    throw new Error('Not an exported View from this app');
  }
  return v;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** "07:26:36.631" — the time exactly as logged. */
export function fmtTime(t: number): string {
  const d = new Date(t);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${pad(d.getUTCMilliseconds(), 3)}`;
}

export function fmtDate(t: number): string {
  return new Date(t).toISOString().slice(0, 10);
}

export function fmtDateTime(t: number): string {
  return `${fmtDate(t)} ${fmtTime(t)}`;
}

export function fmtDuration(ms: number): string {
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m ${pad(s)}s`;
}

/** "hh:mm", "hh:mm:ss" or "hh:mm:ss.sss" -> ms since midnight; null if invalid. */
export function parseTimeOfDay(s: string): number | null {
  const m = /^\s*(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?\s*$/.exec(s);
  if (!m) return null;
  const h = +m[1];
  const mi = +m[2];
  const se = m[3] ? +m[3] : 0;
  const ms = m[4] ? +m[4].padEnd(3, '0') : 0;
  if (h > 23 || mi > 59 || se > 59) return null;
  return ((h * 60 + mi) * 60 + se) * 1000 + ms;
}

/** "2026-10-13" -> epoch ms of that midnight (as logged). */
export function parseDate(s: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null;
}

export const siteList = (tcvrs: string[]) => [...new Set(tcvrs.map(siteOf))];

export function selectedSummary(c: Call): string {
  return siteList(c.selected.map((s) => s.tcvr)).join(' → ');
}

function csvCell(v: string | number | undefined): string {
  const s = v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function callsToCsv(calls: Call[], system: string, node: string): string {
  const head = [
    'System', 'Node', 'Date', 'Start', 'End', 'Duration (s)', 'Voted Channel', 'Origin', 'Traffic Type', 'Squelch', 'Tone/Code', 'NAC',
    'Console Interface', 'Selected Site(s)', 'Heard By', 'Transmitted By', 'Late Starts', 'Alarms', 'Ongoing at end of log',
  ];
  const rows = calls.map((c) => [
    system, node, fmtDate(c.start), fmtTime(c.start), fmtTime(c.end), ((c.end - c.start) / 1000).toFixed(3), c.channel, c.origin,
    c.traffic, c.squelch, c.code, c.nac, c.via, selectedSummary(c), siteList(c.heardBy).join('; '), siteList(c.transmitted).join('; '),
    siteList(c.lateStarts).join('; '), c.alarms.join('; '), c.open ? 'yes' : '',
  ]);
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function callTypeLabel(c: Call): string {
  return c.origin === 'Console' ? `Console · ${c.traffic}` : trafficLabel(c);
}

export function download(name: string, data: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([data], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
