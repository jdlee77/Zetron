import { describe, expect, it } from 'vitest';
import { channelMapAssignments } from '../src/channelmap.ts';
import { siteOf } from '../src/channels.ts';
import { DEMO_FEATURE, makeDemo } from '../src/demo.ts';
import { buildModel } from '../src/model.ts';
import { LineParser, type LogEvent, type LogType } from '../src/parse.ts';
import { parseDate, parseTimeOfDay } from '../src/view.ts';

const demo = makeDemo();

function model(nodeIndex: number, withMap = true) {
  const n = demo.nodes[nodeIndex];
  const events: LogEvent[] = [];
  for (const f of n.files) {
    const p = new LineParser(f.name.slice(0, -4) as LogType, `${demo.system}::${n.node}`);
    for (const line of f.text.split('\n')) {
      const e = p.parse(line);
      if (e) events.push(e);
    }
  }
  events.sort((a, b) => a.t - b.t);
  return buildModel(events, [], {}, withMap ? channelMapAssignments(demo.channelMap) : {});
}

describe('demo dataset', () => {
  const m1 = model(0);
  const m2 = model(1);
  const calls = [...m1.calls, ...m2.calls];

  it('is the same every time', () => {
    expect(makeDemo().nodes[0].files[2].text).toBe(demo.nodes[0].files[2].text);
  });

  it('puts every Site on land in Coos County, spread out', () => {
    const pts = Object.values(demo.sites);
    expect(pts.length).toBe(18);
    for (const p of pts) {
      expect(p.lat).toBeGreaterThan(42.8);
      expect(p.lat).toBeLessThan(43.62);
      expect(p.lon).toBeGreaterThan(-124.5);
      expect(p.lon).toBeLessThan(-123.8);
    }
  });

  it('shows off every kind of traffic', () => {
    const kinds = new Set(calls.map((c) => `${c.origin} ${c.traffic} ${c.squelch ?? ''}`.trim()));
    for (const k of ['Radio Analog CTCSS', 'Radio Analog CDCSS', 'Radio Digital', 'Console Analog', 'Console Digital']) expect(kinds).toContain(k);
    expect(calls.some((c) => new Set(c.selected.map((s) => s.tcvr)).size > 1)).toBe(true); // Selected Site changes mid-call
    expect(calls.some((c) => c.lateStarts.length)).toBe(true);
    expect(calls.some((c) => c.alarms.length)).toBe(true);
    expect(m1.markers.some((x) => x.kind === 'synclost')).toBe(true);
    expect(calls.every((c) => c.origin === 'Console' || c.heardBy.length > 0)).toBe(true);
  });

  it('labels every receiver the same way with or without the Channel Map', () => {
    for (const m of [model(0, false), model(1, false)]) {
      for (const [ch, tcvrs] of m.tcvrsByChannel) {
        for (const t of tcvrs) expect(demo.channelMap.find((r) => r.label === t)?.channel).toBe(ch);
      }
    }
    for (const c of calls) for (const t of c.heardBy) expect(demo.sites[siteOf(t)]).toBeDefined();
  });

  it('has a pursuit, a fire and an ambulance in the featured minutes', () => {
    const day = parseDate(DEMO_FEATURE.day)!;
    const from = day + parseTimeOfDay(DEMO_FEATURE.from)!;
    const to = day + parseTimeOfDay(DEMO_FEATURE.to)!;
    const inFeature = m1.calls.filter((c) => c.start >= from && c.end <= to);
    for (const ch of ['Ch1-SHERIFF', 'Ch2-FIRE', 'Ch4-EMS']) expect(inFeature.filter((c) => c.channel === ch).length).toBeGreaterThan(5);
    expect(inFeature.some((c) => c.channel === 'Ch1-SHERIFF' && c.selected.length > 1)).toBe(true);
  });
});
