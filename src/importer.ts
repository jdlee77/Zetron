// Reads log files line by line, keeps the lines the analyzer needs and
// stores them. Large files (100 MB+) are streamed.

import { getNode, nodeId, openDb, putEvents, putNode, type ImportRecord, type NodeRecord } from './db.ts';
import { assignmentsInEvents, channelsInEvents, transceiversInEvents } from './model.ts';
import { detectLogType, LineParser, type LogEvent, type LogType } from './parse.ts';

export type ImportRequest = { system: string; node: string; files: File[] };
export type ImportMessage =
  | { kind: 'progress'; file: string; type: LogType; done: number; total: number }
  | { kind: 'file-done'; record: ImportRecord }
  | { kind: 'skipped'; file: string; reason: string }
  | { kind: 'finished'; node: string }
  | { kind: 'error'; message: string };

const BATCH = 5000;

async function importFile(db: IDBDatabase, id: string, file: File, rec: NodeRecord, post: (m: ImportMessage) => void): Promise<void> {
  const head = await file.slice(0, 64 * 1024).text();
  const type = detectLogType(file.name, head);
  if (!type) {
    post({ kind: 'skipped', file: file.name, reason: 'Not recognised as a BSC, SF or VF log' });
    return;
  }
  const parser = new LineParser(type, id);
  const channels = new Set(rec.channels);
  const tcvrs = new Set(rec.transceivers);
  const assignments = new Map(Object.entries(rec.assignments ?? {}));
  let batch: LogEvent[] = [];
  let lines = 0;
  let kept = 0;
  let added = 0;
  let readBytes = 0;
  let lastReport = 0;

  const flush = async () => {
    if (!batch.length) return;
    for (const c of channelsInEvents(batch)) channels.add(c);
    for (const t of transceiversInEvents(batch)) tcvrs.add(t);
    for (const [t, c] of assignmentsInEvents(batch)) assignments.set(t, c);
    for (const e of batch) {
      if (rec.minT === null || e.t < rec.minT) rec.minT = e.t;
      if (rec.maxT === null || e.t > rec.maxT) rec.maxT = e.t;
    }
    added += await putEvents(db, batch);
    batch = [];
  };

  const reader = file.stream().getReader();
  const decoder = new TextDecoder();
  let carry = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (value) readBytes += value.byteLength;
    const text = carry + (value ? decoder.decode(value, { stream: true }) : decoder.decode());
    const parts = text.split('\n');
    carry = done ? '' : parts.pop()!;
    for (const line of parts) {
      if (!line) continue;
      lines++;
      const e = parser.parse(line);
      if (e) {
        kept++;
        batch.push(e);
        if (batch.length >= BATCH) await flush();
      }
    }
    if (readBytes - lastReport > 2_000_000 || done) {
      lastReport = readBytes;
      post({ kind: 'progress', file: file.name, type, done: readBytes, total: file.size });
    }
    if (done) break;
  }
  await flush();

  rec.channels = [...channels].sort();
  rec.transceivers = [...tcvrs].sort();
  rec.assignments = Object.fromEntries([...assignments].sort());
  const record: ImportRecord = { file: file.name, type, at: Date.now(), lines, kept, added };
  rec.imports.push(record);
  await putNode(db, rec);
  post({ kind: 'file-done', record });
}

/** Imports files into storage, reporting progress through `post`. Runs in a worker or on the page. */
export async function runImport(req: ImportRequest, post: (m: ImportMessage) => void): Promise<void> {
  try {
    const { system, node, files } = req;
    const db = await openDb();
    const id = nodeId(system, node);
    const rec: NodeRecord = (await getNode(db, id)) ?? {
      id,
      system: system.trim(),
      node: node.trim(),
      channels: [],
      transceivers: [],
      minT: null,
      maxT: null,
      imports: [],
    };
    // VF last so channel names from BSC/SF are known first (order does not
    // affect what is stored, only progress order).
    const order: Record<string, number> = { bsc: 0, sf: 1, vf: 2 };
    const sorted = [...files].sort((a, b) => (order[a.name.slice(0, 3).toLowerCase().replace(/\..*/, '')] ?? 3) - (order[b.name.slice(0, 3).toLowerCase().replace(/\..*/, '')] ?? 3));
    for (const f of sorted) await importFile(db, id, f, rec, post);
    db.close();
    post({ kind: 'finished', node: id });
  } catch (err) {
    post({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
  }
}
