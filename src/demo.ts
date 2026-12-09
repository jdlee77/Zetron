// A fictional demo System set in Coos County, Oregon: BSC, SF and VF logs for
// two Nodes over two days, its Channel Map and its Site positions. Every name,
// address, location and call here is made up; nothing comes from a real system.
// The same seed always gives the same files.

import type { ChannelMapRow } from './channelmap.ts';
import type { SitePositions } from './sites.ts';

export const DEMO_SYSTEM = 'Coos County Demo';
export const DEMO_DAYS = ['2026-06-12', '2026-06-13'];
/** Busy few minutes worth opening first: a pursuit, a fire and an ambulance at once. */
export const DEMO_FEATURE = { day: DEMO_DAYS[0], from: '14:02:00.000', to: '14:12:00.000' };

export interface DemoFile {
  name: string;
  text: string;
}
export interface DemoNode {
  node: string;
  files: DemoFile[];
}
export interface Demo {
  system: string;
  nodes: DemoNode[];
  channelMap: ChannelMapRow[];
  sites: SitePositions;
}

// ---------- randomness ----------

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let rnd = mulberry32(1);
const uni = (a: number, b: number) => a + (b - a) * rnd();
const int = (a: number, b: number) => Math.floor(uni(a, b + 1));
const chance = (p: number) => rnd() < p;
const pick = <T>(list: T[]): T => list[Math.floor(rnd() * list.length)];
function gauss(): number {
  const u = 1 - rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
}
function shuffle<T>(list: T[]): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
/** Seconds until the next event of a Poisson process. */
const expo = (mean: number) => -Math.log(1 - rnd()) * mean;

// ---------- geography (rough land area of Coos County) ----------

interface Pt {
  lat: number;
  lon: number;
}
const KM_LAT = 111.0;
const KM_LON = 111.0 * Math.cos((43.25 * Math.PI) / 180);
const dist = (a: Pt, b: Pt) => Math.hypot((a.lat - b.lat) * KM_LAT, (a.lon - b.lon) * KM_LON);

/** Longitude of the coastline at a latitude, west of which is ocean. */
const COAST: [number, number][] = [
  [42.83, -124.5], [43.0, -124.45], [43.12, -124.42], [43.25, -124.4], [43.33, -124.36], [43.4, -124.3], [43.5, -124.24], [43.62, -124.2],
];
function coastLon(lat: number): number {
  for (let i = 1; i < COAST.length; i++) {
    const [la0, lo0] = COAST[i - 1];
    const [la1, lo1] = COAST[i];
    if (lat <= la1) return lo0 + ((lat - la0) / (la1 - la0)) * (lo1 - lo0);
  }
  return COAST[COAST.length - 1][1];
}
function onLand(p: Pt): boolean {
  if (p.lat < 42.86 || p.lat > 43.58 || p.lon > -123.86) return false;
  if (p.lon < coastLon(p.lat) + 0.035) return false;
  if (p.lat > 43.35 && p.lat < 43.48 && p.lon < -124.16 && p.lon > -124.33) return false; // the bay
  return true;
}
function randomLand(): Pt {
  for (;;) {
    const p = { lat: uni(42.86, 43.58), lon: uni(-124.45, -123.86) };
    if (onLand(p)) return p;
  }
}
function near(c: Pt, maxKm: number): Pt {
  for (let i = 0; i < 200; i++) {
    const r = maxKm * Math.sqrt(rnd());
    const a = uni(0, 2 * Math.PI);
    const p = { lat: c.lat + (r * Math.sin(a)) / KM_LAT, lon: c.lon + (r * Math.cos(a)) / KM_LON };
    if (onLand(p)) return p;
  }
  return c;
}

// ---------- the System ----------

const COUNTY_SITES = [
  'AlderRidge', 'CedarPeak', 'FernHill', 'HeronPoint', 'OspreyKnob', 'SalalButte', 'SpruceTop',
  'HemlockMtn', 'RavenRock', 'SitkaLookout', 'WillowCreek', 'JuniperFlat', 'TamarackHill', 'KestrelPeak',
];
const CITY_SITES = ['HV-Annex', 'HV-Reservoir', 'HV-Harbor', 'HV-Station2'];

type Mode = 'CTCSS' | 'CDCSS' | 'Digital';
interface ChannelDef {
  node: number;
  name: string;
  n: number;
  mode: Mode;
  code?: number;
  sites: string[];
  tx: string[];
  /** Conversations per hour at the busiest time of day. */
  busy: number;
  /** Where talkers are: near the channel's Sites, or around the city. */
  area: 'county' | 'city';
}

interface Unit {
  p: Pt;
  /** degrees per second */
  v: { lat: number; lon: number };
  /** Where the unit is at a time, for a planned route. */
  path?: (t: number) => Pt;
}

type Line = [number, string];

interface Ctx {
  pos: Map<string, Pt>;
  bonus: Map<string, number>;
  city: Pt;
  bsc: Line[][];
  vf: Line[][];
  sf: Line[][];
  voiceId: Map<string, number>;
  session: number;
}

const Q_HEARD = 25500;
const Q_MARGIN = 900;

function quality(ctx: Ctx, site: string, p: Pt, fade: number): number {
  const d = dist(ctx.pos.get(site)!, p);
  return Math.round(36800 + ctx.bonus.get(site)! - 420 * d + fade + 420 * gauss());
}

const tcvr = (site: string, n: number) => `${site}-Ch${n}`;
const lower = (m: Mode) => (m === 'Digital' ? 'digital' : 'analog');
const title = (m: Mode) => (m === 'Digital' ? 'Digital' : 'Analog');
const tag = (m: Mode) => (m === 'Digital' ? 'DP' : m === 'CTCSS' ? 'AC' : 'AD');

/** One radio transmission: voting in VF, receive in BSC, repeat in SF. Returns its end time. */
function radioCall(ctx: Ctx, ch: ChannelDef, unit: Unit, start: number, durS: number, opts: { late?: boolean } = {}): number | null {
  const vf = ctx.vf[ch.node];
  const bsc = ctx.bsc[ch.node];
  const node = ch.node;
  if (unit.path) unit.p = unit.path(start);
  const fades = new Map(ch.sites.map((s) => [s, 900 * gauss()]));
  const q0 = new Map(ch.sites.map((s) => [s, quality(ctx, s, unit.p, fades.get(s)!)]));
  const hearing = ch.sites.filter((s) => q0.get(s)! >= Q_HEARD).sort((a, b) => q0.get(b)! - q0.get(a)!);
  if (!hearing.length) return null;

  const id = (ctx.voiceId.get(ch.name) ?? 0) + 1;
  ctx.voiceId.set(ch.name, id);
  const m = lower(ch.mode);
  const T = title(ch.mode);
  const heard = new Set<string>();
  // First detections: the strongest usually first, a few ms apart.
  for (const [i, s] of hearing.entries()) {
    const tc = tcvr(s, ch.n);
    const at = start + i * int(2, 40);
    if (ch.mode !== 'Digital') vf.push([at - 40, `TCVR(${node}) [${tc}] Rx state Analog ${ch.mode}, code ${ch.code} (0x${ch.code!.toString(16)})`]);
    vf.push([at, `VF  (${node}) [${tc}] ${m} voice detected (${int(88, 93)})`]);
    heard.add(s);
  }
  let sel = hearing[0];
  vf.push([start, `VF  (${node}) [${tcvr(sel, ch.n)}] (voice ID ${id}) ${T} voice started`]);
  vf.push([start, `VF  (${node}) [${tcvr(sel, ch.n)}] (voice ID ${id}) new ${m} start voice sent to Bsc`]);

  const end = start + Math.round(durS * 1000);
  const rx = start + int(12, 45);
  if (ch.mode === 'CTCSS') bsc.push([rx, `TCVR(${node}) [${ch.name}] Analog : CTCSS Detection Tone: ${ch.code}`]);
  if (ch.mode === 'CDCSS') bsc.push([rx, `TCVR(${node}) [${ch.name}] Analog : CDCSS Detection Code: ${ch.code}`]);
  bsc.push([rx, `TCVR(${node}) [${ch.name}] Start ${m} voice rx`]);
  bsc.push([rx, `CTRL(${node}) [Conventional] ${T} Start voice event`]);

  // Second by second: the talker moves, Sites fade in and out, the voter follows the best.
  let p = unit.p;
  for (let k = 1; start + k * 1000 < end; k++) {
    const ts = start + k * 1000 + int(0, 6);
    p = unit.path ? unit.path(ts) : { lat: p.lat + unit.v.lat, lon: p.lon + unit.v.lon };
    const q = new Map(ch.sites.map((s) => [s, quality(ctx, s, p, fades.get(s)!)]));
    for (const s of ch.sites) {
      const tc = tcvr(s, ch.n);
      if (!heard.has(s) && q.get(s)! >= Q_HEARD + 300) {
        heard.add(s);
        vf.push([ts - int(100, 900), `VF  (${node}) [${tc}] ${m} voice detected (${int(88, 93)})`]);
      } else if (heard.has(s) && s !== sel && q.get(s)! < Q_HEARD - 300) {
        heard.delete(s);
        const at = ts - int(100, 900);
        vf.push([at, `VF  (${node}) [${tc}] ${m} voice stop`]);
        vf.push([at, `VF  (${node}) [${tc}] ${T} voice stop on non active channel`]);
      }
    }
    let best = sel;
    for (const s of heard) if (q.get(s)! > q.get(best)! + Q_MARGIN) best = s;
    let pctOld = 100;
    if (best !== sel) {
      pctOld = int(10, 70);
      vf.push([ts - int(1, 999) + 0, `VF  (${node}) Switching active ${m} channel to ${tcvr(best, ch.n)} due to better signal`]);
    }
    for (const s of heard) {
      const pct = s === sel ? pctOld : s === best ? 100 - pctOld : 0;
      vf.push([ts, `VF  (${node}) Active Receiver Output: ${tcvr(s, ch.n)},0,0,${Math.max(20000, q.get(s)!)},${pct},1,1,${tag(ch.mode)}`]);
    }
    sel = best;
  }
  unit.p = p;

  // End of the transmission.
  for (const s of heard) {
    if (s === sel) continue;
    const at = end - int(0, 30);
    vf.push([at, `VF  (${node}) [${tcvr(s, ch.n)}] ${m} voice stop`]);
    vf.push([at, `VF  (${node}) [${tcvr(s, ch.n)}] ${T} voice stop on non active channel`]);
  }
  vf.push([end + 5, `VF  (${node}) [${tcvr(sel, ch.n)}] ${m} voice stop`]);
  vf.push([end + 5, `VF  (${node}) [${tcvr(sel, ch.n)}] ${T} voice STOP`]);
  if (ch.mode !== 'Digital') bsc.push([end + 20, `TCVR(${node}) [${ch.name}] Analog : Detection Stopped`]);
  bsc.push([end + 20, `TCVR(${node}) [${ch.name}] Stop ${m} voice rx`]);
  bsc.push([end + 20, `CTRL(${node}) [Conventional] ${T} Stop voice event`]);
  simulcast(ctx, ch, rx, end + 20, opts.late);
  return end;
}

/** A dispatcher talking from a console: BSC console interface plus simulcast transmit. */
function consoleCall(ctx: Ctx, ch: ChannelDef, start: number, durS: number, opts: { late?: boolean } = {}): number {
  const bsc = ctx.bsc[ch.node];
  const node = ch.node;
  const end = start + Math.round(durS * 1000);
  const T = title(ch.mode);
  const nac = ch.mode === 'Digital' ? '0x293' : '0x000';
  bsc.push([start, `CTRL(${node}) [Conventional] ${T} Start voice event`]);
  bsc.push([start, `TCVR(${node}) [DFSI-${ch.name}] TransmitStartInd from host, NAC=${nac} connectionId ${node}`]);
  if (ch.mode !== 'Digital') bsc.push([start + 2, `TCVR(${node}) [DFSI-${ch.name}] Squelch Mode unsupported, returning failure to Host`]);
  bsc.push([end, `TCVR(${node}) [DFSI-${ch.name}] TransmitStopInd from host, connectionId ${node}`]);
  bsc.push([end, `CTRL(${node}) [Conventional] ${T} Stop voice event`]);
  simulcast(ctx, ch, start, end, opts.late);
  return end;
}

function simulcast(ctx: Ctx, ch: ChannelDef, start: number, end: number, late = chance(0.015)) {
  if (!ch.tx.length) return;
  const sf = ctx.sf[ch.node];
  const T = title(ch.mode);
  const session = ++ctx.session;
  sf.push([start + 35, `Channel(${ch.name}): ${T} transmission starting`]);
  const lateSite = late ? pick(ch.tx) : null;
  for (const s of ch.tx) {
    const tc = tcvr(s, ch.n);
    let at = start + int(37, 48);
    if (s === lateSite) {
      at = start + int(350, 1100);
      sf.push([at - 1, `Channel(${ch.name}): Late start call on slave ${tc}`]);
    }
    sf.push([at, `SimulcastSlave(${tc}): EventInd sessionId: ${session} slaveTime ${int(1, 9)} Activated ${T}`]);
  }
  sf.push([end + 90, `Channel(${ch.name}): ${T} transmission stopped`]);
  for (const s of ch.tx) sf.push([end + int(180, 220), `SimulcastSlave(${tcvr(s, ch.n)}): EventInd sessionId: ${session} slaveTime ${int(1, 9)} Session Closed`]);
}

/** A unit somewhere on the channel's patch, parked or driving. */
function newUnit(ctx: Ctx, ch: ChannelDef): Unit {
  const p = ch.area === 'city' ? near(ctx.city, 7) : near(ctx.pos.get(pick(ch.sites))!, 16);
  const speed = chance(0.35) ? 0 : uni(0.008, 0.03); // km/s
  const a = uni(0, 2 * Math.PI);
  return { p, v: { lat: (speed * Math.sin(a)) / KM_LAT, lon: (speed * Math.cos(a)) / KM_LON } };
}

const txLen = (mean: number) => Math.min(25, Math.max(0.8, mean * Math.exp(0.5 * gauss())));

/** A short back-and-forth between a unit and dispatch. Returns when it ends. */
function conversation(ctx: Ctx, ch: ChannelDef, start: number): number {
  const unit = newUnit(ctx, ch);
  let t = start;
  const turns = int(1, 5);
  let unitTalks = chance(0.65);
  for (let i = 0; i < turns; i++) {
    if (unitTalks) {
      const e = radioCall(ctx, ch, unit, t, txLen(3.8));
      if (e === null) break; // out of range: nobody heard it
      t = e;
    } else t = consoleCall(ctx, ch, t, txLen(3));
    t += Math.round(uni(0.6, 4) * 1000);
    unitTalks = !unitTalks;
  }
  return t;
}

const busyFactor = (h: number) => (h >= 6 && h <= 22 ? 0.25 + 0.75 * Math.sin((Math.PI * (h - 6)) / 16) : 0.18);

function dayStart(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}
function at(day: string, hms: string): number {
  const [h, m, s] = hms.split(':').map(Number);
  return dayStart(day) + Math.round(((h * 60 + m) * 60 + s) * 1000);
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
function stamp(t: number): string {
  const d = new Date(t);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${pad(d.getUTCMilliseconds(), 3)}`;
}
function render(lines: Line[]): string {
  lines.sort((a, b) => a[0] - b[0]);
  return lines.map(([t, s]) => `${stamp(t)} ${s}`).join('\r\n') + '\r\n';
}

export function makeDemo(seed = 20260612): Demo {
  rnd = mulberry32(seed);

  // Sites: spread out over the county, at least 9 km apart, plus a small fictional city.
  const pos = new Map<string, Pt>();
  for (const s of COUNTY_SITES) {
    for (let tries = 0; ; tries++) {
      const p = randomLand();
      if ([...pos.values()].every((q) => dist(p, q) >= (tries < 2000 ? 9 : 5))) {
        pos.set(s, p);
        break;
      }
    }
  }
  let city: Pt;
  do city = { lat: uni(43.02, 43.33), lon: uni(-124.3, -124.0) };
  while (!onLand(city) || [...pos.values()].some((q) => dist(city, q) < 8));
  for (const s of CITY_SITES) {
    for (;;) {
      const p = near(city, 3.5);
      if ([...pos.values()].every((q) => dist(p, q) >= 1.3)) {
        pos.set(s, p);
        break;
      }
    }
  }
  const bonus = new Map([...pos.keys()].map((s) => [s, CITY_SITES.includes(s) ? -1800 : Math.round(uni(-600, 1400))]));
  const byDistance = (c: Pt) => COUNTY_SITES.slice().sort((a, b) => dist(pos.get(a)!, c) - dist(pos.get(b)!, c));

  const county = shuffle(COUNTY_SITES);
  const nearCity = byDistance(city);
  const chans: ChannelDef[] = [
    { node: 1, name: 'Ch1-SHERIFF', n: 1, mode: 'CTCSS', code: 1567, sites: county.slice(0, 11), tx: [], busy: 9, area: 'county' },
    { node: 1, name: 'Ch2-FIRE', n: 2, mode: 'CDCSS', code: 244, sites: county.slice(3, 12), tx: [], busy: 4, area: 'county' },
    { node: 1, name: 'Ch3-ROADS', n: 3, mode: 'CTCSS', code: 1035, sites: shuffle(COUNTY_SITES).slice(0, 6), tx: [], busy: 3, area: 'county' },
    { node: 1, name: 'Ch4-EMS', n: 4, mode: 'Digital', sites: shuffle(COUNTY_SITES).slice(0, 8), tx: [], busy: 5, area: 'county' },
    { node: 2, name: 'HV-Ch5-PD', n: 5, mode: 'CTCSS', code: 1862, sites: [...CITY_SITES, ...nearCity.slice(0, 2)], tx: [], busy: 8, area: 'city' },
    { node: 2, name: 'HV-Ch6-FIRE', n: 6, mode: 'CDCSS', code: 116, sites: [...CITY_SITES, nearCity[0]], tx: [], busy: 2, area: 'city' },
    { node: 2, name: 'Ch7-INTEROP', n: 7, mode: 'CTCSS', code: 1273, sites: shuffle(COUNTY_SITES).slice(0, 7), tx: [], busy: 0.7, area: 'county' },
  ];
  for (const ch of chans) ch.tx = shuffle(ch.sites).slice(0, Math.max(2, Math.round(ch.sites.length * 0.65))).sort();
  for (const ch of chans) ch.sites.sort();

  const ctx: Ctx = { pos, bonus, city, bsc: [[], [], []], vf: [[], [], []], sf: [[], [], []], voiceId: new Map(), session: 0 };
  const busyUntil = new Map<string, number>();
  const ch = (name: string) => chans.find((c) => c.name === name)!;

  // ---- The featured few minutes: a pursuit, a fire and an ambulance at once ----
  const f0 = at(DEMO_FEATURE.day, '14:02:30');
  {
    // Pursuit on the sheriff's channel: a car driving past three Sites, so the
    // Selected Site moves from one to the next, sometimes in mid-sentence.
    const sh = ch('Ch1-SHERIFF');
    const secs = 540;
    let route: Pt[] = [];
    let best = Infinity;
    for (const a of sh.sites) for (const b of sh.sites) for (const c of sh.sites) {
      if (a === b || b === c || a === c) continue;
      const [pa, pb, pc] = [pos.get(a)!, pos.get(b)!, pos.get(c)!];
      const len = dist(pa, pb) + dist(pb, pc);
      const turn = dist(pa, pc) / len; // 1 = straight on
      const score = Math.abs(len - 24) + 20 * (1 - turn);
      if (score < best) {
        best = score;
        route = [pa, pb, pc];
      }
    }
    const legs = [dist(route[0], route[1]), dist(route[1], route[2])];
    const total = legs[0] + legs[1];
    const where = (t: number): Pt => {
      let d = (Math.min(Math.max(t - f0, 0), secs * 1000) / (secs * 1000)) * total;
      const i = d <= legs[0] ? 0 : 1;
      if (i === 1) d -= legs[0];
      const [p, q] = [route[i], route[i + 1]];
      const f = d / legs[i];
      return { lat: p.lat + (q.lat - p.lat) * f, lon: p.lon + (q.lon - p.lon) * f };
    };
    // When the strongest Site changes along the way (without noise).
    const handoffs: number[] = [];
    let lead = '';
    for (let k = 0; k <= secs; k += 2) {
      const p = where(f0 + k * 1000);
      let top = '';
      let topQ = -Infinity;
      for (const s of sh.sites) {
        const q = bonus.get(s)! - 420 * dist(pos.get(s)!, p);
        if (q > topQ) [top, topQ] = [s, q];
      }
      if (lead && top !== lead) handoffs.push(f0 + k * 1000);
      lead = top;
    }
    const unit: Unit = { p: route[0], v: { lat: 0, lon: 0 }, path: where };
    const starts: [number, number][] = handoffs.map((h) => [h - 8000, 17]);
    for (let t = f0; t < f0 + secs * 1000 - 20_000; t += int(22, 34) * 1000) {
      if (!handoffs.some((h) => t > h - 30_000 && t < h + 12_000)) starts.push([t, uni(6, 12)]);
    }
    starts.sort((x, y) => x[0] - y[0]);
    let t = f0;
    for (const [s0, d] of starts) {
      const e = radioCall(ctx, sh, unit, s0, d) ?? s0 + d * 1000;
      if (chance(0.7)) consoleCall(ctx, sh, e + int(700, 1800), uni(1.5, 3.5));
      t = e + 5000;
    }
    busyUntil.set(sh.name, t + 5000);

    // Working fire on Ch2-FIRE: fire ground units and dispatch, with a late
    // simulcast start, a sync loss and an alarm while it is busy.
    const fire = ch('Ch2-FIRE');
    const scene = near(pos.get(fire.sites[int(0, fire.sites.length - 1)])!, 8);
    let ft = f0 + 25_000;
    let n = 0;
    while (ft < f0 + 520_000) {
      const engine: Unit = { p: near(scene, 0.3), v: { lat: 0, lon: 0 } };
      const late = n === 3;
      const e = chance(0.55) ? radioCall(ctx, fire, engine, ft, uni(3, 9), { late }) : null;
      const e2 = consoleCall(ctx, fire, (e ?? ft) + int(800, 2000), uni(2, 5), { late: false });
      if (n === 5) ctx.sf[1].push([e2 + 1200, `SimulcastSlave(${tcvr(fire.tx[0], 2)}): EventInd sessionId: 0 slaveTime 1 Sync Lost`]);
      if (n === 7) {
        ctx.bsc[1].push([ft + 1500, `FMAN(1) RaiseAlarm: Transceiver Simulcast_${fire.name} configuration failed, sourceId=baseStationController, sev=3, alarmId=0x1`]);
        ctx.bsc[1].push([ft + 95_000, `FMAN(1) ClearAlarm: Transceiver Simulcast_${fire.name} configuration failed, sourceId=baseStationController, sev=3, alarmId=0x1`]);
      }
      ft = e2 + int(6, 30) * 1000;
      n++;
    }
    busyUntil.set(fire.name, ft + 5000);

    // Ambulance on the digital EMS channel, driving toward the city.
    const ems = ch('Ch4-EMS');
    const from = near(scene, 1);
    const secsE = 480;
    const amb: Unit = { p: from, v: { lat: (city.lat - from.lat) / secsE, lon: (city.lon - from.lon) / secsE } };
    let et = f0 + 60_000;
    while (et < f0 + 60_000 + secsE * 1000) {
      amb.p = { lat: from.lat + amb.v.lat * ((et - f0 - 60_000) / 1000), lon: from.lon + amb.v.lon * ((et - f0 - 60_000) / 1000) };
      const e = radioCall(ctx, ems, amb, et, uni(4, 10)) ?? et + 5000;
      consoleCall(ctx, ems, e + int(900, 2500), uni(1.5, 4));
      et += int(45, 80) * 1000;
    }
    busyUntil.set(ems.name, et + 5000);
  }
  const featureStart = f0 - 5000;

  // ---- Everyday traffic over both days ----
  for (const c of chans) {
    let t = dayStart(DEMO_DAYS[0]) + int(5, 400) * 1000;
    const stop = dayStart(DEMO_DAYS[1]) + 86_400_000 - 120_000;
    while (t < stop) {
      const h = new Date(t).getUTCHours();
      const end = busyUntil.get(c.name);
      if (end && t >= featureStart - 60_000 && t < end) {
        t = end + int(5, 40) * 1000;
        continue;
      }
      if (end && t < featureStart && t > featureStart - 120_000) {
        t = end + int(5, 40) * 1000; // keep clear of the featured minutes
        continue;
      }
      const e = conversation(ctx, c, t);
      const rate = c.busy * busyFactor(h); // conversations per hour
      t = Math.max(e, t) + Math.round(expo(3600 / rate) * 1000) + 2000;
    }
  }

  // ---- Background lines: receiver statistics, network stats, faults ----
  for (const day of DEMO_DAYS) {
    const d0 = dayStart(day);
    for (const c of chans) {
      const node = c.node;
      for (let t = d0 + int(1000, 60_000); t < d0 + 86_400_000; t += int(9, 11) * 60_000) {
        for (const s of c.sites) {
          ctx.bsc[node].push([t + int(0, 900), `TCVR(${node}) [Receiver_${tcvr(s, c.n)}_${c.name}] Advisory Id=ETHERNET_IO SubType=CS8900_STATS_UPDATE timestamp=${Math.floor(t / 1000)} data=0,${int(1, 40)},0,0`]);
        }
        if (c.tx.length) ctx.bsc[node].push([t + int(0, 900), `TCVR(${node}) [Simulcast_${c.name}] Advisory Id=ETHERNET_IO SubType=CS8900_STATS_UPDATE timestamp=${Math.floor(t / 1000)} data=0,${int(1, 40)},0,0`]);
      }
      if (c.tx.length) {
        ctx.sf[node].push([d0 + int(2000, 9000), `Channel(${c.name}): Slave(${tcvr(c.tx[0], c.n)}) now assigned`]);
        // A rare sync loss somewhere in the day.
        if (chance(0.6)) ctx.sf[node].push([d0 + int(1, 86_000) * 1000, `SimulcastSlave(${tcvr(pick(c.tx), c.n)}): EventInd sessionId: 0 slaveTime 1 Sync Lost`]);
      }
      if (chance(0.5)) ctx.vf[node].push([d0 + int(3600, 82_000) * 1000, `VF  (${node}) [${tcvr(pick(c.sites), c.n)}] Advisory Id=HOST SubType=BUFFER_OVERFLOW`]);
    }
    for (const node of [1, 2]) {
      for (let t = d0 + int(0, 30_000); t < d0 + 86_400_000; t += 60_000) {
        ctx.vf[node].push([t, `SOCK(${node}) Xudp(Listen:20072): TX Retry Stats : ${int(400, 700)},0,0,0,0,0,0,0,0,0`]);
        ctx.sf[node].push([t + 500, `Xudp(198.51.100.${node * 10}:3042): TX Retry Stats : ${int(5, 30)},0,0,0,0,0,0,0,0,0`]);
      }
    }
  }
  // One failed receiver link overnight on day two.
  const flaky = tcvr(ch('Ch3-ROADS').sites[0], 3);
  ctx.vf[1].push([at(DEMO_DAYS[1], '03:17:42.118'), `TCVR(1) Connection failed [192.0.2.250] to transceiver ${flaky}`]);

  // ---- Channel Map and Site positions ----
  let ip = 10;
  const channelMap: ChannelMapRow[] = [];
  for (const c of chans) {
    for (const s of c.sites) {
      channelMap.push({ channel: c.name, label: tcvr(s, c.n), ip: `${c.node === 1 ? '192.0.2' : '198.51.100'}.${ip++}`, txEnable: c.tx.includes(s) });
    }
  }
  const sites: SitePositions = {};
  for (const [s, p] of [...pos].sort(([a], [b]) => a.localeCompare(b))) sites[s] = { lat: +p.lat.toFixed(5), lon: +p.lon.toFixed(5) };

  return {
    system: DEMO_SYSTEM,
    channelMap,
    sites,
    nodes: [1, 2].map((n) => ({
      node: `Node ${n}`,
      files: [
        { name: 'BSC.log', text: render(ctx.bsc[n]) },
        { name: 'SF.log', text: render(ctx.sf[n]) },
        { name: 'VF.log', text: render(ctx.vf[n]) },
      ],
    })),
  };
}
