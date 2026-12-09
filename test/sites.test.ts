import { describe, expect, it } from 'vitest';
import { buildModel, type Call } from '../src/model.ts';
import { LineParser, type LogEvent, type LogType } from '../src/parse.ts';
import { BSC, SF, VF } from './fixtures.ts';
import { siteOf as siteOfTcvr } from '../src/channels.ts';
import { parseSitePositions, sitePositionsToCsv, siteStatesAt, siteStatesForCall, siteTotals } from '../src/sites.ts';

const call = (over: Partial<Call>): Call => ({
  id: 'c', channel: 'Ch1', start: 0, end: 10_000, open: false, origin: 'Radio', traffic: 'Analog',
  selected: [], heardBy: [], transmitted: [], lateStarts: [], alarms: [], ...over,
});

describe('site positions CSV', () => {
  it('reads Site, Latitude, Longitude with or without a header, commas or tabs', () => {
    const { positions, errors } = parseSitePositions('Site,Latitude,Longitude\nCB-Blossom,43.1,-124.2\nCB-Tribe\t43.25\t-124.3\n');
    expect(errors).toEqual([]);
    expect(positions).toEqual({ 'CB-Blossom': { lat: 43.1, lon: -124.2 }, 'CB-Tribe': { lat: 43.25, lon: -124.3 } });
    expect(parseSitePositions('A,1,2').positions).toEqual({ A: { lat: 1, lon: 2 } });
  });

  it('reports bad lines and keeps the good ones', () => {
    const { positions, errors } = parseSitePositions('A,1,2\nB,north,2\nC,95,0');
    expect(Object.keys(positions)).toEqual(['A']);
    expect(errors).toHaveLength(2);
  });

  it('round-trips through CSV', () => {
    const p = { 'X-Site': { lat: 44.123456, lon: -123.654321 }, 'A-Site': { lat: -1, lon: 2.5 } };
    expect(parseSitePositions(sitePositionsToCsv(p)).positions).toEqual(p);
  });
});

describe('site states', () => {
  it('counts each Site once per call in totals', () => {
    const t = siteTotals([
      call({ selected: [{ t: 0, tcvr: 'CB-Blossom-Ch1' }, { t: 5, tcvr: 'CB-Blossom-Ch1' }], heardBy: ['CB-Blossom-Ch1', 'CB-Tribe-Ch1'], transmitted: ['CB-Tribe-Ch1'] }),
      call({ id: 'd', heardBy: ['CB-Tribe-Ch1'] }),
    ]);
    expect(t.get('CB-Blossom')).toEqual({ selected: 1, heard: 1, transmitted: 0 });
    expect(t.get('CB-Tribe')).toEqual({ selected: 0, heard: 2, transmitted: 1 });
  });

  it('marks every Site of a call', () => {
    const s = siteStatesForCall(call({ selected: [{ t: 0, tcvr: 'CB-Blossom-Ch1' }], heardBy: ['CB-Tribe-Ch1'], transmitted: ['CB-Hill-Ch1'] }));
    expect(s.get('CB-Blossom')).toMatchObject({ selected: true, heard: true });
    expect(s.get('CB-Tribe')).toMatchObject({ selected: false, heard: true });
    expect(s.get('CB-Hill')).toMatchObject({ transmitting: true, heard: false });
  });

  it('agrees with the call at a moment inside it', () => {
    const parse = (text: string, type: LogType) => {
      const p = new LineParser(type, 'Sys::Node 1');
      return text.split('\n').map((l) => p.parse(l)).filter((e): e is LogEvent => !!e);
    };
    const model = buildModel([...parse(BSC, 'BSC'), ...parse(SF, 'SF'), ...parse(VF, 'VF')]);
    const c = model.calls.find((x) => x.origin === 'Radio' && x.selected.length)!;
    const first = c.selected[0];
    const states = siteStatesAt(model, first.t + 1, [c.channel]);
    const sel = [...states].filter(([, s]) => s.selected).map(([site]) => site);
    expect(sel).toContain(siteOfTcvr(first.tcvr));
    for (const [, s] of states) if (s.selected) expect(s.heard).toBe(true);
  });

  it('shows nothing for channels without transceivers', () => {
    expect(siteStatesAt(buildModel([]), 0, ['Ch1']).size).toBe(0);
  });
});
