// What each Site is doing at a moment, totals over a range, and Site
// positions (per System). Pure: no DOM, no storage.

import { siteOf } from './channels.ts';
import { lowerBound, overlaps, type Call, type Model } from './model.ts';

export interface SitePosition {
  lat: number;
  lon: number;
}

export type SitePositions = Record<string, SitePosition>;

export interface SiteState {
  selected: boolean;
  heard: boolean;
  transmitting: boolean;
  /** Raw quality and % voted from the latest vote sample within the last second, if any. */
  quality?: number;
  pct?: number;
  /** Voted Channels on which this Site is doing something at the moment. */
  channels: string[];
}

export interface SiteTotals {
  selected: number;
  heard: number;
  transmitted: number;
}

/**
 * State of every Site at time t, over the given Voted Channels.
 * A Site with several Transceivers is selected/heard/transmitting if any of them is.
 */
export function siteStatesAt(model: Model, t: number, channels: string[]): Map<string, SiteState> {
  const out = new Map<string, SiteState>();
  for (const ch of channels) {
    for (const tc of model.tcvrsByChannel.get(ch) ?? []) {
      const site = siteOf(tc);
      let st = out.get(site);
      if (!st) out.set(site, (st = { selected: false, heard: false, transmitting: false, channels: [] }));
      const sel = overlaps(model.selectedSegs.get(tc), t, t);
      const heard = overlaps(model.heard.get(tc), t, t);
      const tx = overlaps(model.tx.get(tc), t, t);
      const samples = model.samples.get(tc) ?? [];
      const i = lowerBound(samples, t);
      const s = samples[i] && samples[i].t - 1000 <= t ? samples[i] : undefined;
      if (sel) st.selected = true;
      if (heard || sel) st.heard = true;
      if (tx) st.transmitting = true;
      if (s && (heard || sel) && (st.quality === undefined || s.q > st.quality)) {
        st.quality = s.q;
        st.pct = s.pct;
      }
      if ((sel || heard || tx) && !st.channels.includes(ch)) st.channels.push(ch);
    }
  }
  return out;
}

/** Every Site involved in one Call: selected at any point, heard, or transmitting. */
export function siteStatesForCall(call: Call): Map<string, SiteState> {
  const out = new Map<string, SiteState>();
  const get = (site: string) => {
    let v = out.get(site);
    if (!v) out.set(site, (v = { selected: false, heard: false, transmitting: false, channels: [call.channel] }));
    return v;
  };
  for (const s of call.heardBy) get(siteOf(s)).heard = true;
  for (const s of call.selected) Object.assign(get(siteOf(s.tcvr)), { selected: true, heard: true });
  for (const s of call.transmitted) get(siteOf(s)).transmitting = true;
  return out;
}

/** Per Site: how many of these Calls it was selected for, heard, and transmitted. */
export function siteTotals(calls: Call[]): Map<string, SiteTotals> {
  const out = new Map<string, SiteTotals>();
  const get = (site: string) => {
    let v = out.get(site);
    if (!v) out.set(site, (v = { selected: 0, heard: 0, transmitted: 0 }));
    return v;
  };
  for (const c of calls) {
    for (const s of new Set(c.selected.map((x) => siteOf(x.tcvr)))) get(s).selected++;
    for (const s of new Set(c.heardBy.map(siteOf))) get(s).heard++;
    for (const s of new Set(c.transmitted.map(siteOf))) get(s).transmitted++;
  }
  return out;
}

/** "Site,Latitude,Longitude" CSV (header optional; tabs or commas). */
export function parseSitePositions(text: string): { positions: SitePositions; errors: string[] } {
  const positions: SitePositions = {};
  const errors: string[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  lines.forEach((line, i) => {
    const cells = line.split(/\t|,|;/).map((c) => c.trim().replace(/^"|"$/g, ''));
    if (i === 0 && /site|lat/i.test(line) && isNaN(parseFloat(cells[1]))) return; // header
    const [site, la, lo] = cells;
    const lat = parseFloat(la);
    const lon = parseFloat(lo);
    if (!site || !isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      errors.push(`Line ${i + 1}: expected "Site, Latitude, Longitude".`);
      return;
    }
    positions[site] = { lat, lon };
  });
  return { positions, errors };
}

export function sitePositionsToCsv(positions: SitePositions): string {
  const rows = Object.entries(positions)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([s, p]) => `${/[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s},${p.lat.toFixed(6)},${p.lon.toFixed(6)}`);
  return ['Site,Latitude,Longitude', ...rows].join('\r\n') + '\r\n';
}
