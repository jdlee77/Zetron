// Browser storage (IndexedDB). See docs/adr/0001-browser-only-storage.md.

import type { SitePositions } from './sites.ts';
import type { ChannelMapRow } from './channelmap.ts';
import type { LogEvent, LogType } from './parse.ts';

export interface ImportRecord {
  file: string;
  type: LogType;
  at: number;
  lines: number;
  kept: number;
  added: number;
}

export interface NodeRecord {
  /** `${system}::${node}` */
  id: string;
  system: string;
  node: string;
  /** Voted Channel identifiers seen in this Node's logs. */
  channels: string[];
  transceivers: string[];
  /** Transceiver -> Voted Channel, as stated in this Node's logs. */
  assignments?: Record<string, string>;
  minT: number | null;
  maxT: number | null;
  imports: ImportRecord[];
}

const DB_NAME = 'zetron-voting-log-analyzer';
const DB_VERSION = 2;

export interface SystemRecord {
  system: string;
  channelMap: ChannelMapRow[];
  /** Where each Site is, for the map. */
  sites?: SitePositions;
  updatedAt: number;
}

export const nodeId = (system: string, node: string) => `${system.trim()}::${node.trim()}`;

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'));
  });
}

export function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('nodes')) db.createObjectStore('nodes', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('systems')) db.createObjectStore('systems', { keyPath: 'system' });
      if (!db.objectStoreNames.contains('events')) {
        const s = db.createObjectStore('events', { keyPath: 'id' });
        s.createIndex('byNodeTime', ['node', 't']);
      }
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export async function listNodes(db: IDBDatabase): Promise<NodeRecord[]> {
  const tx = db.transaction('nodes', 'readonly');
  const all = await req(tx.objectStore('nodes').getAll() as IDBRequest<NodeRecord[]>);
  return all.sort((a, b) => a.system.localeCompare(b.system) || a.node.localeCompare(b.node));
}

export async function getNode(db: IDBDatabase, id: string): Promise<NodeRecord | undefined> {
  const tx = db.transaction('nodes', 'readonly');
  return req(tx.objectStore('nodes').get(id) as IDBRequest<NodeRecord | undefined>);
}

export async function putNode(db: IDBDatabase, rec: NodeRecord): Promise<void> {
  const tx = db.transaction('nodes', 'readwrite');
  tx.objectStore('nodes').put(rec);
  await done(tx);
}

/**
 * Writes events; ids already stored are left as they are, so re-importing
 * the same lines adds nothing. Returns how many were new.
 */
export async function putEvents(db: IDBDatabase, events: LogEvent[]): Promise<number> {
  if (!events.length) return 0;
  const tx = db.transaction('events', 'readwrite');
  const store = tx.objectStore('events');
  let added = 0;
  for (const e of events) {
    const r = store.add(e);
    r.onsuccess = () => added++;
    r.onerror = (ev) => {
      // Already imported: not an error for us.
      if (r.error?.name === 'ConstraintError') {
        ev.preventDefault();
        ev.stopPropagation();
      }
    };
  }
  await done(tx);
  return added;
}

export async function getEvents(db: IDBDatabase, node: string, from: number, to: number): Promise<LogEvent[]> {
  const tx = db.transaction('events', 'readonly');
  const idx = tx.objectStore('events').index('byNodeTime');
  return req(idx.getAll(IDBKeyRange.bound([node, from], [node, to])) as IDBRequest<LogEvent[]>);
}

/** First and last event time stored for a node. */
export async function nodeExtent(db: IDBDatabase, node: string): Promise<[number, number] | null> {
  const tx = db.transaction('events', 'readonly');
  const idx = tx.objectStore('events').index('byNodeTime');
  const range = IDBKeyRange.bound([node, -Infinity], [node, Infinity]);
  const first = await req(idx.openKeyCursor(range, 'next'));
  if (!first) return null;
  const t0 = (first.key as [string, number])[1];
  const last = await req(idx.openKeyCursor(range, 'prev'));
  const t1 = last ? (last.key as [string, number])[1] : t0;
  return [t0, t1];
}

/** Dates (YYYY-MM-DD, as logged) that have data for a node. */
export async function nodeDates(db: IDBDatabase, node: string): Promise<string[]> {
  const ext = await nodeExtent(db, node);
  if (!ext) return [];
  const out: string[] = [];
  const day = 86_400_000;
  for (let d = Math.floor(ext[0] / day) * day; d <= ext[1]; d += day) {
    const tx = db.transaction('events', 'readonly');
    const idx = tx.objectStore('events').index('byNodeTime');
    const n = await req(idx.count(IDBKeyRange.bound([node, d], [node, d + day - 1])));
    if (n > 0) out.push(new Date(d).toISOString().slice(0, 10));
  }
  return out;
}

/** Deletes a node's events in [from, to]; with no range, deletes the node entirely. */
export async function deleteEvents(db: IDBDatabase, node: string, from?: number, to?: number): Promise<number> {
  const whole = from === undefined && to === undefined;
  const tx = db.transaction(['events', 'nodes'], 'readwrite');
  const idx = tx.objectStore('events').index('byNodeTime');
  const range = IDBKeyRange.bound([node, from ?? -Infinity], [node, to ?? Infinity]);
  let n = 0;
  await new Promise<void>((resolve, reject) => {
    const c = idx.openCursor(range);
    c.onsuccess = () => {
      const cur = c.result;
      if (!cur) return resolve();
      cur.delete();
      n++;
      cur.continue();
    };
    c.onerror = () => reject(c.error);
  });
  if (whole) tx.objectStore('nodes').delete(node);
  await done(tx);
  if (!whole) {
    const rec = await getNode(db, node);
    if (rec) {
      const ext = await nodeExtent(db, node);
      rec.minT = ext?.[0] ?? null;
      rec.maxT = ext?.[1] ?? null;
      await putNode(db, rec);
    }
  }
  return n;
}

export async function getSystem(db: IDBDatabase, system: string): Promise<SystemRecord | undefined> {
  const tx = db.transaction('systems', 'readonly');
  return req(tx.objectStore('systems').get(system) as IDBRequest<SystemRecord | undefined>);
}

export async function putSystem(db: IDBDatabase, rec: SystemRecord): Promise<void> {
  const tx = db.transaction('systems', 'readwrite');
  tx.objectStore('systems').put(rec);
  await done(tx);
}

/** Changes part of a System's record, keeping the rest; drops the record once it holds nothing. */
export async function updateSystem(db: IDBDatabase, system: string, change: Partial<Omit<SystemRecord, 'system' | 'updatedAt'>>): Promise<void> {
  const tx = db.transaction('systems', 'readwrite');
  const store = tx.objectStore('systems');
  const cur = ((await req(store.get(system) as IDBRequest<SystemRecord | undefined>)) ?? { system, channelMap: [] }) as SystemRecord;
  const next: SystemRecord = { ...cur, ...change, system, updatedAt: Date.now() };
  if (!next.channelMap.length && !Object.keys(next.sites ?? {}).length) store.delete(system);
  else store.put(next);
  await done(tx);
}

export async function deleteSystem(db: IDBDatabase, system: string): Promise<void> {
  const tx = db.transaction('systems', 'readwrite');
  tx.objectStore('systems').delete(system);
  await done(tx);
}

export async function storageUsage(): Promise<{ usage: number; quota: number } | null> {
  if (!navigator.storage?.estimate) return null;
  const e = await navigator.storage.estimate();
  return { usage: e.usage ?? 0, quota: e.quota ?? 0 };
}
