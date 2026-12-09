// Writes the fictional Coos County demo dataset to sample/: logs per Node,
// the Channel Map, Site positions and a ready-made View of the featured minutes.
// Run: npm run sample

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { channelMapToCsv } from '../src/channelmap.ts';
import { DEMO_DAYS, DEMO_FEATURE, makeDemo } from '../src/demo.ts';
import { buildModel } from '../src/model.ts';
import { LineParser, type LogEvent, type LogType } from '../src/parse.ts';
import { sitePositionsToCsv } from '../src/sites.ts';
import { eventsForChannels, parseDate, parseTimeOfDay, VIEW_FORMAT, type ViewFile } from '../src/view.ts';

const out = join(import.meta.dirname, '..', 'sample');
const demo = makeDemo();
mkdirSync(out, { recursive: true });
for (const n of demo.nodes) {
  const dir = join(out, n.node.replace(/\s+/g, '-'));
  mkdirSync(dir, { recursive: true });
  for (const f of n.files) writeFileSync(join(dir, f.name), f.text);
  console.log(n.node, n.files.map((f) => `${f.name} ${(f.text.length / 1e6).toFixed(1)} MB`).join(', '));
}
writeFileSync(join(out, 'channel-map.csv'), channelMapToCsv(demo.channelMap));
writeFileSync(join(out, 'site-positions.csv'), sitePositionsToCsv(demo.sites));

// A View of the featured minutes on Node 1, openable without importing anything.
const node = demo.nodes[0];
const events: LogEvent[] = [];
for (const f of node.files) {
  const p = new LineParser(f.name.slice(0, -4).toUpperCase() as LogType, `${demo.system}::${node.node}`);
  for (const line of f.text.split('\n')) {
    const e = p.parse(line);
    if (e) events.push(e);
  }
}
events.sort((a, b) => a.t - b.t);
const day = parseDate(DEMO_FEATURE.day)!;
const from = day + parseTimeOfDay(DEMO_FEATURE.from)!;
const to = day + parseTimeOfDay(DEMO_FEATURE.to)!;
const inRange = events.filter((e) => e.t >= from - 300_000 && e.t <= to + 60_000);
const channels = [...new Set(demo.channelMap.filter((r) => r.label.match(/-Ch[1-4]$/)).map((r) => r.channel))];
const model = buildModel(inRange, channels);
const view: ViewFile = {
  format: VIEW_FORMAT,
  version: 1,
  exportedAt: `${DEMO_DAYS[1]}T23:59:59.000Z`,
  system: demo.system,
  node: node.node,
  filters: { from, to, channels: null, sites: null },
  window: { end: day + parseTimeOfDay('14:06:10.000')!, span: 200_000 },
  expanded: ['Ch1-SHERIFF'],
  pinned: ['Ch1-SHERIFF'],
  channels,
  channelMap: demo.channelMap,
  sites: demo.sites,
  events: eventsForChannels(inRange, channels, null, {}),
};
writeFileSync(join(out, 'featured-incident.view.json'), JSON.stringify(view));
const calls = model.calls.filter((c) => c.end >= from && c.start <= to);
console.log(`featured view: ${calls.length} calls, ${view.events.length} events`);
