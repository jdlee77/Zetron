import { describe, expect, it } from 'vitest';
import { ChannelResolver, siteOf, unassignedRow } from '../src/channels.ts';
import { buildModel, callMatches, type Call } from '../src/model.ts';
import { detectLogType, LineParser, parseLine, parseTimestamp, type LogEvent, type LogType } from '../src/parse.ts';
import { callsToCsv, eventsForChannels, parseTimeOfDay } from '../src/view.ts';
import { BSC, SF, VF } from './fixtures.ts';

function parseAll(text: string, type: LogType, node = 'Sys::Node 1'): LogEvent[] {
  const p = new LineParser(type, node);
  return text.split('\n').map((l) => p.parse(l)).filter((e): e is LogEvent => !!e);
}

const allEvents = () => [...parseAll(BSC, 'BSC'), ...parseAll(SF, 'SF'), ...parseAll(VF, 'VF')];
const at = (hms: string) => parseTimestamp(`2026-03-01 ${hms} `)!;

describe('parsing', () => {
  it('reads timestamps exactly as logged, to the millisecond', () => {
    expect(parseTimestamp('2026-03-01 10:00:05.010 VF ...')).toBe(Date.UTC(2026, 2, 1, 10, 0, 5, 10));
    expect(parseTimestamp('garbage')).toBeNull();
  });

  it('drops network statistics', () => {
    expect(parseLine('VF', '2026-03-01 10:00:04.900 SOCK(2) Xudp(Listen:20072): TX Retry Stats : 550,0,0,0,0,0,0,0,0,0')).toBeNull();
    expect(parseLine('SF', '2026-03-01 10:00:04.000 Xudp(192.168.8.5:3042): TX Retry Stats : 10,0,0,0,0,0,0,0,0,0')).toBeNull();
  });

  it('keeps a statistics line only to learn a channel name, once per file', () => {
    const ev = parseAll(BSC, 'BSC').filter((e) => e.k === 'channel').map((e) => e.a);
    expect(ev).toContain('LK-Ch1-PD1');
    expect(ev).toContain('Ch4-ROADS');
    expect(new Set(ev).size).toBe(ev.length);
  });

  it('parses per-second vote samples', () => {
    const e = parseLine('VF', '2026-03-01 10:00:07.000 VF  (2) Active Receiver Output: Bravo-Ch2,0,0,34500,90,1,1,AC');
    expect(e).toMatchObject({ k: 'sample', a: 'Bravo-Ch2', b: 'AC', n: [0, 0, 34500, 90, 1, 1] });
  });

  it('fixes the truncated "andonFire" site name', () => {
    expect(parseAll(SF, 'SF').some((e) => e.a === 'BandonFire-Ch2')).toBe(true);
  });

  it('detects log type from file name, then content', () => {
    expect(detectLogType('Bsc.log', '')).toBe('BSC');
    expect(detectLogType('sf.log', '')).toBe('SF');
    expect(detectLogType('VF.LOG', '')).toBe('VF');
    expect(detectLogType('node2-today.txt', VF)).toBe('VF');
    expect(detectLogType('x.txt', SF)).toBe('SF');
    expect(detectLogType('x.txt', BSC)).toBe('BSC');
    expect(detectLogType('x.txt', 'hello')).toBeNull();
  });

  it('gives the same ids when the same file is imported again', () => {
    const a = parseAll(VF, 'VF').map((e) => e.id);
    const b = parseAll(VF, 'VF').map((e) => e.id);
    expect(b).toEqual(a);
    expect(new Set(a).size).toBe(a.length);
  });

  it('gives a grown log the same ids for its old lines', () => {
    const lines = VF.split('\n');
    const first = parseAll(lines.slice(0, 10).join('\n'), 'VF').map((e) => e.id);
    const grown = parseAll(VF, 'VF').map((e) => e.id);
    expect(grown.slice(0, first.length)).toEqual(first);
  });

  it('tells identical lines in one file apart', () => {
    const line = '2026-03-01 10:00:08.000 VF  (2) [Charlie-Ch2] analog voice stop';
    const ids = parseAll(`${line}\n${line}`, 'VF').map((e) => e.id);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('keeps imports for different nodes apart', () => {
    const a = parseAll(VF, 'VF', 'Sys::Node 1')[0].id;
    const b = parseAll(VF, 'VF', 'Sys::Node 2')[0].id;
    expect(a).not.toBe(b);
  });
});

describe('voted channels', () => {
  const r = new ChannelResolver(['LK-Ch1-PD1', 'Ch1-Interop', 'Ch2-LAW2', 'NB-Ch2-Fire', 'Ch3-FIRE']);
  it('maps transceivers to the channel identifiers in the logs, by prefix and number', () => {
    expect(r.forTransceiver('LK-Alpha-Ch1')).toBe('LK-Ch1-PD1');
    expect(r.forTransceiver('Edson-Ch1')).toBe('Ch1-Interop');
    expect(r.forTransceiver('Bennett-Ch2')).toBe('Ch2-LAW2');
    expect(r.forTransceiver('NB-DHS-Ch2')).toBe('NB-Ch2-Fire');
  });

  it('never invents a channel label', () => {
    expect(r.forTransceiver('LK-Tribe-Ch4')).toBe('Unassigned · LK-Tribe-Ch4');
    expect(r.forTransceiver('Hood-Ch7')).toBe(unassignedRow('Hood-Ch7'));
    const ambiguous = new ChannelResolver(['Ch3-FIRE', 'Ch3-EMS']);
    expect(ambiguous.forTransceiver('Hood-Ch3')).toBe(unassignedRow('Hood-Ch3'));
  });

  it('prefers what the logs state over naming', () => {
    const s = new ChannelResolver(['Ch3-FIRE', 'Ch3-EMS', 'XX-Ch9-Main'], { 'Golf-Ch3': 'Ch3-EMS', 'XX-Alpha-Ch9': 'Ch3-FIRE' });
    expect(s.forTransceiver('Golf-Ch3')).toBe('Ch3-EMS');
    // Another site in the same group and channel number follows the stated one.
    expect(s.forTransceiver('Hotel-Ch3')).toBe('Ch3-EMS');
    expect(s.forTransceiver('XX-Bravo-Ch9')).toBe('Ch3-FIRE');
  });
  it('maps console interfaces to their channel', () => {
    expect(r.forConsole('Ch2-LAW2')).toBe('Ch2-LAW2');
    expect(r.forConsole('Ch3-NC911')).toBe('Ch3-FIRE');
  });
  it('gets the site from a transceiver name', () => {
    expect(siteOf('CB-Blossom-Ch1')).toBe('CB-Blossom');
  });
});

describe('calls', () => {
  const model = buildModel(allEvents());
  const byStart = (hms: string) => model.calls.find((c) => c.start === at(hms))!;

  it('finds radio, console and voter-only calls', () => {
    expect(model.calls.map((c) => `${c.channel} ${c.origin}`)).toEqual([
      'Ch2-LAW2 Radio',
      'Ch2-LAW2 Console',
      'LK-Ch1-PD1 Radio',
      'Unassigned · LK-Bravo-Ch4 Radio',
    ]);
  });

  it('takes call boundaries, tone and traffic type from BSC', () => {
    const c = byStart('10:00:05.000');
    expect(c.end).toBe(at('10:00:09.500'));
    expect(c).toMatchObject({ traffic: 'Analog', squelch: 'CTCSS', code: 1799, open: false });
  });

  it('records each change of Selected Site during a call', () => {
    const c = byStart('10:00:05.000');
    expect(c.selected.map((s) => s.tcvr)).toEqual(['Alpha-Ch2', 'Bravo-Ch2']);
    expect(c.selected[1].t).toBe(at('10:00:06.100'));
  });

  it('lists every site that heard the call', () => {
    expect(byStart('10:00:05.000').heardBy).toEqual(['Alpha-Ch2', 'Bravo-Ch2', 'Charlie-Ch2']);
  });

  it('lists simulcast transmit sites and late starts', () => {
    const c = byStart('10:00:05.000');
    expect(c.transmitted).toEqual(['Alpha-Ch2', 'Delta-Ch2', 'Echo-Ch2']);
    expect(c.lateStarts).toEqual(['Echo-Ch2']);
  });

  it('types console calls even when the controller logs first', () => {
    const c = byStart('10:00:12.000');
    expect(c).toMatchObject({ origin: 'Console', traffic: 'Analog', nac: '0x000', end: at('10:00:13.400') });
    expect(c.heardBy).toEqual([]);
  });

  it('learns channel assignments the logs state', () => {
    expect(model.tcvrsByChannel.get('Ch3-FIRE')).toEqual(['Golf-Ch9']);
    expect(model.tcvrsByChannel.get('LK-Ch1-PD1')).toEqual(['LK-Alpha-Ch1']);
  });

  it('uses assignments learned from other imports in the same System', () => {
    const vfOnly = buildModel(parseAll(VF, 'VF'), ['Ch9-Other'], { 'LK-Bravo-Ch4': 'Ch9-Other' });
    expect(vfOnly.calls.map((c) => c.channel)).toContain('Ch9-Other');
  });

  it('records the console interface a console call came through', () => {
    expect(byStart('10:00:12.000').via).toBe('DFSI-Ch2-LAW2');
  });

  it('builds calls from the voter alone when there is no BSC log', () => {
    const c = byStart('10:00:30.050');
    expect(c).toMatchObject({ channel: 'LK-Ch1-PD1', traffic: 'Analog', squelch: 'CDCSS', code: 150, end: at('10:00:32.000') });
  });

  it('ends a call when nothing on the channel is heard, even without "voice STOP"', () => {
    const c = byStart('10:00:40.000');
    expect(c.end).toBe(at('10:00:42.000'));
    expect(c.open).toBe(false);
  });

  it('keeps per-second samples, heard and selected stretches for the timeline', () => {
    expect(model.samples.get('Bravo-Ch2')?.map((s) => s.pct)).toEqual([0, 90]);
    expect(model.heard.get('Charlie-Ch2')).toEqual([{ s: at('10:00:05.300'), e: at('10:00:08.000') }]);
    expect(model.selectedSegs.get('Bravo-Ch2')).toEqual([{ s: at('10:00:06.100'), e: at('10:00:09.450') }]);
    expect(model.qRange).toEqual([20000, 34500]);
  });

  it('marks calls still active when the log ends', () => {
    const m = buildModel(parseAll(VF.split('\n').slice(0, 8).join('\n'), 'VF'));
    expect(m.calls).toHaveLength(1);
    expect(m.calls[0].open).toBe(true);
  });

  it('keeps alarms, late starts and sync losses as markers', () => {
    expect(model.markers.map((m) => m.kind).sort()).toEqual(['alarm', 'late', 'synclost']);
    expect(model.markers.find((m) => m.kind === 'alarm')?.channel).toBe('Ch2-LAW2');
  });
});

describe('filters', () => {
  const { calls } = buildModel(allEvents());
  const all = { from: at('10:00:00.000'), to: at('10:01:00.000'), channels: null, sites: null };
  const ids = (f: Parameters<typeof callMatches>[1]) => calls.filter((c) => callMatches(c, f)).map((c) => c.start);

  it('filters by time to the millisecond', () => {
    expect(ids({ ...all, from: at('10:00:09.501') })).toHaveLength(3);
    expect(ids({ ...all, from: at('10:00:09.500') })).toHaveLength(4);
  });
  it('filters by channels', () => {
    expect(ids({ ...all, channels: new Set(['LK-Ch1-PD1']) })).toEqual([at('10:00:30.050')]);
  });
  it('filters by site: heard, selected or transmitted', () => {
    expect(ids({ ...all, sites: new Set(['Charlie']) })).toEqual([at('10:00:05.000')]);
    expect(ids({ ...all, sites: new Set(['Echo']) })).toEqual([at('10:00:05.000')]);
    expect(ids({ ...all, sites: new Set(['Nowhere']) })).toEqual([]);
  });
});

describe('exports and times', () => {
  it('parses hh:mm:ss.sss', () => {
    expect(parseTimeOfDay('07:26:36.631')).toBe(((7 * 60 + 26) * 60 + 36) * 1000 + 631);
    expect(parseTimeOfDay('07:26')).toBe((7 * 60 + 26) * 60_000);
    expect(parseTimeOfDay('07:26:36.6')).toBe(((7 * 60 + 26) * 60 + 36) * 1000 + 600);
    expect(parseTimeOfDay('25:00')).toBeNull();
    expect(parseTimeOfDay('noon')).toBeNull();
  });

  it('writes the call list as CSV with quoting', () => {
    const { calls } = buildModel(allEvents());
    const csv = callsToCsv(calls, 'My, System', 'Node 1').split('\r\n');
    expect(csv[0]).toMatch(/^System,Node,Date,Start,End/);
    expect(csv[1]).toMatch(/^"My, System",Node 1,2026-03-01,10:00:05.000,10:00:09.500,4.500,Ch2-LAW2,Radio,Analog,CTCSS,1799,,,Alpha → Bravo,/);
  });

  it('exports only the chosen channels, and the result rebuilds the same calls', () => {
    const events = allEvents();
    const known = buildModel(events).channels;
    const sub = eventsForChannels(events, known, ['Ch2-LAW2']);
    const calls: Call[] = buildModel(sub, known).calls;
    expect(calls.map((c) => c.channel)).toEqual(['Ch2-LAW2', 'Ch2-LAW2']);
    expect(calls[0].selected.map((s) => s.tcvr)).toEqual(['Alpha-Ch2', 'Bravo-Ch2']);
  });
});
