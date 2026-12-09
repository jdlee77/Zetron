import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { deleteEvents, getEvents, getSystem, nodeDates, nodeExtent, openDb, putEvents, updateSystem } from '../src/db.ts';
import { LineParser, type LogEvent } from '../src/parse.ts';
import { VF } from './fixtures.ts';

const parse = (node: string) => {
  const p = new LineParser('VF', node);
  return VF.split('\n').map((l) => p.parse(l)).filter((e): e is LogEvent => !!e);
};

describe('storage', () => {
  it('adds new lines only, so re-importing is harmless', async () => {
    const db = await openDb();
    const events = parse('S::A');
    expect(await putEvents(db, events)).toBe(events.length);
    expect(await putEvents(db, events)).toBe(0);
    const grown = [...events, { ...events[0], id: events[0].id + 'x', t: events[0].t + 1 }];
    expect(await putEvents(db, grown)).toBe(1);
    db.close();
  });

  it('reads a node by time range and deletes by date range', async () => {
    const db = await openDb();
    const events = parse('S::B');
    await putEvents(db, events);
    await putEvents(db, parse('S::C'));
    const ext = await nodeExtent(db, 'S::B');
    expect(ext).toEqual([events[0].t, Math.max(...events.map((e) => e.t))]);
    expect(await nodeDates(db, 'S::B')).toEqual(['2026-03-01']);
    const some = await getEvents(db, 'S::B', events[0].t, events[0].t + 2000);
    expect(some.length).toBeGreaterThan(0);
    expect(some.every((e) => e.node === 'S::B' && e.t <= events[0].t + 2000)).toBe(true);
    const day = Date.UTC(2026, 2, 1);
    expect(await deleteEvents(db, 'S::B', day, day + 86_400_000 - 1)).toBe(events.length);
    expect(await nodeExtent(db, 'S::B')).toBeNull();
    expect((await getEvents(db, 'S::C', 0, Infinity)).length).toBe(events.length);
    db.close();
  });

  it('keeps Site positions when the Channel Map changes, and the map when positions change', async () => {
    const db = await openDb();
    await updateSystem(db, 'Sys', { channelMap: [{ channel: 'Ch1', label: 'A-Ch1' }] });
    await updateSystem(db, 'Sys', { sites: { A: { lat: 1, lon: 2 } } });
    expect((await getSystem(db, 'Sys'))?.channelMap).toHaveLength(1);
    await updateSystem(db, 'Sys', { channelMap: [] });
    expect((await getSystem(db, 'Sys'))?.sites).toEqual({ A: { lat: 1, lon: 2 } });
    await updateSystem(db, 'Sys', { sites: {} });
    expect(await getSystem(db, 'Sys')).toBeUndefined();
    db.close();
  });
});
