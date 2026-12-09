import './styles.css';
import { channelMapAssignments, channelMapToCsv, parseChannelMap, type ChannelMapRow } from './channelmap.ts';
import { isUnassigned, siteOf } from './channels.ts';
import { deleteEvents, getEvents, getSystem, listNodes, nodeDates, nodeId, openDb, storageUsage, updateSystem, type NodeRecord } from './db.ts';
import { DEMO_FEATURE, DEMO_SYSTEM, makeDemo } from './demo.ts';
import { runImport as runImportHere, type ImportMessage, type ImportRequest } from './importer.ts';
import ImportWorker from './import.worker.ts?worker&inline';
import { buildModel, callMatches, type Call, type Model } from './model.ts';
import type { LogEvent } from './parse.ts';
import { SiteMap } from './sitemap.ts';
import { parseSitePositions, sitePositionsToCsv, siteStatesAt, siteStatesForCall, siteTotals, type SitePositions } from './sites.ts';
import { callColor, esc, MAX_SPAN, Timeline } from './timeline.ts';
import {
  callsToCsv, callTypeLabel, download, eventsForChannels, fmtDate, fmtDateTime, fmtDuration, fmtTime, parseDate,
  parseTimeOfDay, parseViewFile, selectedSummary, siteList, VIEW_FORMAT, type ViewFile,
} from './view.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const PRE_ROLL = 5 * 60_000; // load a little before the range so calls already in progress are complete
const POST_ROLL = 60_000;
const DAY = 86_400_000;
const SPANS: [string, number][] = [['10 s', 10_000], ['30 s', 30_000], ['200 s', 200_000], ['10 min', 600_000], ['1 h', 3_600_000], ['6 h', 21_600_000], ['24 h', 86_400_000]];
const MAX_TABLE_ROWS = 2000;

interface State {
  db: IDBDatabase | null;
  nodes: NodeRecord[];
  source: 'db' | 'view';
  view: ViewFile | null;
  nodeId: string | null;
  system: string;
  nodeName: string;
  knownChannels: string[];
  assignments: Record<string, string>;
  channelMap: ChannelMapRow[];
  events: LogEvent[];
  model: Model | null;
  from: number;
  to: number;
  channels: Set<string> | null; // null = all
  sites: Set<string> | null; // null = all
  allChannels: string[];
  allSites: string[];
  calls: Call[];
  expanded: Set<string>;
  pinned: Set<string>;
  selectedCall: string | null;
  /** The System's Site positions. */
  positions: SitePositions;
  /** Time under the pointer on the timeline. */
  hoverT: number | null;
  /** Call the map shows until the window moves. */
  mapCall: string | null;
}

const state: State = {
  db: null, nodes: [], source: 'db', view: null, nodeId: null, system: '', nodeName: '', knownChannels: [], assignments: {}, channelMap: [], events: [], model: null,
  from: 0, to: 0, channels: null, sites: null, allChannels: [], allSites: [], calls: [], expanded: new Set(), pinned: new Set(), selectedCall: null,
  positions: {}, hoverT: null, mapCall: null,
};

const timeline = new Timeline($('timeline'), {
  onSelectCall: (c) => selectCall(c, false),
  onWindowChange: () => {
    syncWindowControls();
    state.mapCall = null;
    updateMap();
  },
  onHover: (t) => {
    state.hoverT = t;
    updateMap();
  },
  onToggleExpand: (ch) => {
    toggle(state.expanded, ch);
    saveUi();
    redrawTimeline();
  },
  onTogglePin: (ch) => {
    toggle(state.pinned, ch);
    saveUi();
    redrawTimeline();
  },
});

function toggle<T>(s: Set<T>, v: T) {
  if (s.has(v)) s.delete(v);
  else s.add(v);
}

// ---------- UI persistence (pins / expanded per node) ----------

function uiKey() {
  return `zva:ui:${state.source === 'view' ? 'view' : state.nodeId}`;
}
function saveUi() {
  if (state.source === 'view') return;
  localStorage.setItem(uiKey(), JSON.stringify({ expanded: [...state.expanded], pinned: [...state.pinned] }));
}
function loadUi() {
  try {
    const v = JSON.parse(localStorage.getItem(uiKey()) ?? '{}');
    state.expanded = new Set(v.expanded ?? []);
    state.pinned = new Set(v.pinned ?? []);
  } catch {
    state.expanded = new Set();
    state.pinned = new Set();
  }
}

// ---------- System / Node / Date selection ----------

function fillSelect(sel: HTMLSelectElement, options: [string, string][], value?: string) {
  sel.innerHTML = options.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
  if (value !== undefined && options.some(([v]) => v === value)) sel.value = value;
}

async function refreshNodes(preferId?: string) {
  state.nodes = await listNodes(state.db!);
  const systems = [...new Set(state.nodes.map((n) => n.system))];
  $('dl-systems').innerHTML = systems.map((s) => `<option value="${esc(s)}">`).join('');
  const want = preferId ?? state.nodeId ?? localStorage.getItem('zva:lastNode') ?? undefined;
  const wantNode = state.nodes.find((n) => n.id === want) ?? state.nodes[state.nodes.length - 1];
  fillSelect($('f-system'), systems.length ? systems.map((s) => [s, s]) : [['', '— no data yet —']], wantNode?.system);
  await onSystemChange(wantNode?.id);
}

async function onSystemChange(preferId?: string) {
  const system = $<HTMLSelectElement>('f-system').value;
  const nodes = state.nodes.filter((n) => n.system === system);
  $('dl-nodes').innerHTML = nodes.map((n) => `<option value="${esc(n.node)}">`).join('');
  fillSelect($('f-node'), nodes.length ? nodes.map((n) => [n.id, n.node]) : [['', '—']], preferId);
  await onNodeChange();
}

async function onNodeChange() {
  const id = $<HTMLSelectElement>('f-node').value;
  const rec = state.nodes.find((n) => n.id === id);
  state.nodeId = rec?.id ?? null;
  state.system = rec?.system ?? '';
  state.nodeName = rec?.node ?? '';
  // Channel identifiers and stated mappings are shared by every Node in the System.
  // The System's Channel Map, when set, overrides what the logs suggest.
  const sameSystem = state.nodes.filter((n) => rec && n.system === rec.system);
  const sysRec = rec ? await getSystem(state.db!, rec.system) : undefined;
  state.channelMap = sysRec?.channelMap ?? [];
  state.positions = sysRec?.sites ?? {};
  setSystemChannels(sameSystem.flatMap((n) => n.channels), Object.assign({}, ...sameSystem.map((n) => n.assignments ?? {})));
  state.channels = null;
  state.sites = null;
  if (rec) localStorage.setItem('zva:lastNode', rec.id);
  loadUi();
  const dates = rec ? await nodeDates(state.db!, rec.id) : [];
  fillSelect($('f-date'), dates.length ? [...dates].reverse().map((d) => [d, d]) : [['', '—']], $<HTMLSelectElement>('f-date').value);
  await apply(true);
}

// ---------- Loading and filtering ----------

function setSystemChannels(fromLogs: string[], logAssignments: Record<string, string>) {
  const mapChannels = state.channelMap.map((r) => r.channel);
  state.knownChannels = [...new Set([...fromLogs, ...mapChannels])];
  state.assignments = { ...logAssignments, ...channelMapAssignments(state.channelMap) };
}

/** Channel Map order first (as configured), then other log identifiers A–Z, Unassigned last. */
function sortChannels(set: Set<string>): string[] {
  const order = new Map<string, number>();
  for (const r of state.channelMap) if (!order.has(r.channel)) order.set(r.channel, order.size);
  const rank = (c: string) => (isUnassigned(c) ? 2e9 : order.get(c) ?? 1e9);
  return [...set].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** Site rows per channel: configured receivers in Channel Map order, then any others seen in the logs. */
function rowsByChannel(model: Model): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const r of state.channelMap) {
    const l = out.get(r.channel);
    if (l) l.push(r.label);
    else out.set(r.channel, [r.label]);
  }
  for (const [ch, list] of model.tcvrsByChannel) {
    const l = out.get(ch) ?? [];
    for (const t of list) if (!l.includes(t)) l.push(t);
    out.set(ch, l);
  }
  return out;
}

function readRange(): { from: number; to: number } | string {
  const day = parseDate($<HTMLSelectElement>('f-date').value);
  if (day === null) return 'Choose a date.';
  const f = parseTimeOfDay($<HTMLInputElement>('f-from').value);
  const t = parseTimeOfDay($<HTMLInputElement>('f-to').value);
  if (f === null || t === null) return 'Times must look like hh:mm:ss.sss';
  if (t <= f) return '"To" must be after "From".';
  return { from: day + f, to: day + t };
}

let loadSeq = 0;

async function apply(resetWindow = false) {
  const seq = ++loadSeq;
  const err = $('f-error');
  err.hidden = true;
  const r = readRange();
  if (typeof r === 'string') {
    if (state.nodeId || state.source === 'view') {
      err.textContent = r;
      err.hidden = false;
    }
    state.model = null;
    state.calls = [];
    render();
    return;
  }
  const rangeChanged = r.from !== state.from || r.to !== state.to || resetWindow;
  state.from = r.from;
  state.to = r.to;
  if (rangeChanged) {
    if (state.source === 'view') {
      state.events = state.view!.events.filter((e) => e.t >= r.from - PRE_ROLL && e.t <= r.to + POST_ROLL);
    } else if (state.nodeId) {
      $('call-count').textContent = '(loading…)';
      const events = await getEvents(state.db!, state.nodeId, r.from - PRE_ROLL, r.to + POST_ROLL);
      if (seq !== loadSeq) return; // a newer load has started
      state.events = events;
    } else state.events = [];
    state.model = buildModel(state.events, state.knownChannels, state.assignments, channelMapAssignments(state.channelMap));
    state.allChannels = sortChannels(new Set([...state.knownChannels, ...state.model.channels]));
    const tcvrs = [...state.model.tcvrsByChannel.values()].flat().concat(state.channelMap.map((r) => r.label));
    state.allSites = [...new Set(tcvrs.map(siteOf))].sort();
    renderChecklists();
  }
  if (resetWindow || rangeChanged) {
    // Open on the newest call in range (other lines, e.g. simulcast sync, can run on later).
    const inRange = state.model?.calls.filter((c) => c.start <= state.to && c.end >= state.from) ?? [];
    const lastCall = inRange.length ? Math.max(...inRange.map((c) => Math.min(c.end, state.to))) : null;
    const ext = state.model?.extent;
    const end = lastCall ?? (ext ? Math.min(state.to, ext[1]) : state.to);
    timeline.span = timeline.span || 200_000;
    timeline.setWindow(Math.max(end, state.from + Math.min(timeline.span, state.to - state.from)), timeline.span);
  }
  render();
}

function render() {
  const f = { from: state.from, to: state.to, channels: state.channels, sites: state.sites };
  state.calls = state.model ? state.model.calls.filter((c) => callMatches(c, f)) : [];
  redrawTimeline();
  renderCalls();
  const has = !!state.model && (state.source === 'view' || !!state.nodeId);
  $<HTMLButtonElement>('btn-export-view').disabled = !has;
  $<HTMLButtonElement>('btn-export-csv').disabled = !has || !state.calls.length;
  renderMapChannels();
  siteMap.setSites(state.allSites, state.positions);
  updateMap();
}

function visibleChannels(): string[] {
  return state.allChannels.filter((c) => !state.channels || state.channels.has(c));
}

function redrawTimeline() {
  if (!state.model) {
    timeline.setData(buildModel([]), { channels: [], pinned: state.pinned, expanded: state.expanded, sites: null, calls: [], from: 0, to: 0 });
    return;
  }
  timeline.setData(state.model, {
    rowsByChannel: rowsByChannel(state.model),
    info: new Map(state.channelMap.map((r) => [r.label, { ip: r.ip, txEnable: r.txEnable }])),
    channels: visibleChannels(), pinned: state.pinned, expanded: state.expanded, sites: state.sites, calls: state.calls, from: state.from, to: state.to,
  });
}

function renderChecklists() {
  const counts = new Map<string, number>();
  for (const c of state.model?.calls ?? []) if (c.end >= state.from && c.start <= state.to) counts.set(c.channel, (counts.get(c.channel) ?? 0) + 1);
  $('f-channels').innerHTML = state.allChannels.length
    ? state.allChannels.map((c) => `<label><input type="checkbox" value="${esc(c)}" ${!state.channels || state.channels.has(c) ? 'checked' : ''}/>${esc(c)}<span class="count">${counts.get(c) ?? 0}</span></label>`).join('')
    : '<span class="hint">No channels in range.</span>';
  renderSites();
}

function renderSites() {
  const q = $<HTMLInputElement>('f-site-search').value.trim().toLowerCase();
  $('f-sites').innerHTML = state.allSites.length
    ? state.allSites
        .filter((s) => !q || s.toLowerCase().includes(q))
        .map((s) => `<label><input type="checkbox" value="${esc(s)}" ${!state.sites || state.sites.has(s) ? 'checked' : ''}/>${esc(s)}</label>`)
        .join('')
    : '<span class="hint">No sites in range.</span>';
}

function readChecklist(id: string, all: string[]): Set<string> | null {
  const box = $(id);
  const checked = new Set<string>();
  const shown = new Set<string>();
  for (const i of box.querySelectorAll<HTMLInputElement>('input[type=checkbox]')) {
    shown.add(i.value);
    if (i.checked) checked.add(i.value);
  }
  // Items hidden by the site search keep their previous state.
  const prev = id === 'f-sites' ? state.sites : state.channels;
  for (const v of all) if (!shown.has(v) && (!prev || prev.has(v))) checked.add(v);
  return checked.size === all.length ? null : checked;
}

// ---------- Calls table ----------

function renderCalls() {
  const calls = [...state.calls].reverse(); // newest first, matching the timeline
  $('call-count').textContent = state.model ? `(${state.calls.length.toLocaleString()})` : '';
  const rows = calls.slice(0, MAX_TABLE_ROWS).map((c) => {
    const flags = [
      c.lateStarts.length ? `<span class="flag" title="Late start: ${esc(siteList(c.lateStarts).join(', '))}">▼ late</span>` : '',
      c.alarms.length ? `<span class="flag" title="${esc(c.alarms.join('\n'))}">◆ ${c.alarms.length}</span>` : '',
      c.open ? '<span class="muted" title="Log ended during this call">ongoing</span>' : '',
    ].filter(Boolean).join(' ');
    const heard = siteList(c.heardBy);
    return `<tr data-id="${esc(c.id)}" class="${c.id === state.selectedCall ? 'sel' : ''}">
      <td>${fmtTime(c.start)}</td><td>${fmtTime(c.end)}</td><td>${fmtDuration(c.end - c.start)}</td><td>${esc(c.channel)}</td>
      <td><span class="chip" style="background:${callColor(c)}">${esc(callTypeLabel(c))}</span></td>
      <td>${c.code !== undefined ? c.code : '<span class="muted">—</span>'}</td>
      <td>${esc(selectedSummary(c)) || '<span class="muted">—</span>'}</td>
      <td title="${esc(heard.join(', '))}">${heard.length ? `${heard.length}: ${esc(heard.slice(0, 4).join(', '))}${heard.length > 4 ? '…' : ''}` : '<span class="muted">—</span>'}</td>
      <td>${c.transmitted.length || '<span class="muted">—</span>'}</td><td>${flags}</td></tr>`;
  });
  if (calls.length > MAX_TABLE_ROWS) rows.push(`<tr><td colspan="10" class="more">Showing the newest ${MAX_TABLE_ROWS.toLocaleString()} of ${calls.length.toLocaleString()} calls. Narrow the time range or channels to see the rest; CSV export includes all.</td></tr>`);
  if (!calls.length) rows.push(`<tr><td colspan="10" class="more">${state.model ? 'No calls match the filters.' : 'Import logs to see calls.'}</td></tr>`);
  $('calls-body').innerHTML = rows.join('');
}

function selectCall(c: Call, moveTimeline: boolean) {
  state.selectedCall = c.id;
  timeline.selectedCallId = c.id;
  if (moveTimeline) {
    const dur = c.end - c.start;
    const span = Math.min(MAX_SPAN, Math.max(30_000, dur * 2.5));
    if (!state.expanded.has(c.channel)) {
      state.expanded.add(c.channel);
      saveUi();
    }
    redrawTimeline();
    timeline.setWindow(c.end + (span - dur) / 2, span);
    requestAnimationFrame(() => timeline.revealChannel(c.channel));
  } else timeline.render();
  for (const tr of $('calls-body').querySelectorAll('tr.sel')) tr.classList.remove('sel');
  const row = $('calls-body').querySelector<HTMLElement>(`tr[data-id="${CSS.escape(c.id)}"]`);
  if (row) {
    row.classList.add('sel');
    if (!moveTimeline) row.scrollIntoView({ block: 'nearest' });
  }
  state.mapCall = c.id;
  updateMap();
}

// ---------- Window controls ----------

function syncWindowControls() {
  for (const b of $('spans').querySelectorAll<HTMLButtonElement>('button')) b.classList.toggle('on', +b.dataset.span! === Math.round(timeline.span));
  const s = timeline.start;
  const e = timeline.end;
  $('window-label').textContent = state.model ? `${fmtDate(e)}  ${fmtTime(s)} – ${fmtTime(e)}  (${fmtDuration(e - s)})` : '';
  const slider = $<HTMLInputElement>('slider');
  const lo = state.from + timeline.span;
  const hi = state.to;
  slider.disabled = !state.model || hi <= lo;
  if (hi > lo) slider.value = String(Math.round(((e - lo) / (hi - lo)) * 1000));
}

function setupWindowControls() {
  $('spans').innerHTML = SPANS.map(([l, v]) => `<button data-span="${v}">${l}</button>`).join('');
  $('spans').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    const span = +b.dataset.span!;
    const center = timeline.end - timeline.span / 2;
    timeline.setWindow(Math.min(center + span / 2, Math.max(state.to, timeline.end)), span);
  });
  $('slider').addEventListener('input', () => {
    const v = +$<HTMLInputElement>('slider').value / 1000;
    const lo = state.from + timeline.span;
    timeline.setWindow(lo + v * (state.to - lo), timeline.span);
  });
  $('jump').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const tod = parseTimeOfDay($<HTMLInputElement>('jump').value);
    const day = parseDate($<HTMLSelectElement>('f-date').value);
    if (tod === null || day === null) {
      $('jump').style.borderColor = '#c92a2a';
      return;
    }
    $('jump').style.borderColor = '';
    timeline.setWindow(day + tod + timeline.span / 2, timeline.span);
  });
}

// ---------- Export / open View ----------

function safeName(s: string) {
  return s.replace(/[^A-Za-z0-9._-]+/g, '_');
}

function exportView() {
  if (!state.model) return;
  const events = eventsForChannels(state.events, state.allChannels, state.channels ? [...state.channels] : null, state.assignments);
  const v: ViewFile = {
    format: VIEW_FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    system: state.system,
    node: state.nodeName,
    filters: { from: state.from, to: state.to, channels: state.channels ? [...state.channels] : null, sites: state.sites ? [...state.sites] : null },
    window: { end: timeline.end, span: timeline.span },
    expanded: [...state.expanded],
    pinned: [...state.pinned],
    channels: state.allChannels.filter((c) => !isUnassigned(c)),
    assignments: state.assignments,
    channelMap: state.channelMap,
    sites: Object.keys(state.positions).length ? state.positions : undefined,
    events,
  };
  const name = `view_${safeName(state.system)}_${safeName(state.nodeName)}_${fmtDate(state.from)}_${fmtTime(timeline.start).replace(/[:.]/g, '')}.json`;
  download(name, JSON.stringify(v), 'application/json');
}

function exportCsv() {
  const name = `calls_${safeName(state.system)}_${safeName(state.nodeName)}_${fmtDate(state.from)}.csv`;
  download(name, callsToCsv(state.calls, state.system, state.nodeName), 'text/csv');
}

async function openView(file: File) {
  let v: ViewFile;
  try {
    v = parseViewFile(await file.text());
  } catch (e) {
    alert(`Could not open ${file.name}: ${(e as Error).message}`);
    return;
  }
  state.source = 'view';
  state.view = v;
  state.system = v.system;
  state.nodeName = v.node;
  state.channelMap = v.channelMap ?? [];
  state.positions = v.sites ?? {};
  setSystemChannels(v.channels, v.assignments ?? {});
  state.channels = v.filters.channels ? new Set(v.filters.channels) : null;
  state.sites = v.filters.sites ? new Set(v.filters.sites) : null;
  state.expanded = new Set(v.expanded ?? []);
  state.pinned = new Set(v.pinned ?? []);
  $('view-banner-text').textContent = `Viewing exported file "${file.name}" — ${v.system} / ${v.node}, exported ${fmtDateTime(Date.parse(v.exportedAt))} UTC. Nothing here is saved.`;
  $('view-banner').hidden = false;
  for (const id of ['f-system', 'f-node', 'btn-import', 'm-edit', 'm-import']) $<HTMLInputElement>(id).disabled = true;
  setPlacing(false);
  fillSelect($('f-date'), [[fmtDate(v.filters.from), fmtDate(v.filters.from)]]);
  $<HTMLInputElement>('f-from').value = fmtTime(v.filters.from);
  $<HTMLInputElement>('f-to').value = fmtTime(v.filters.to);
  const keepCh = state.channels;
  const keepSites = state.sites;
  state.from = state.to = 0;
  await apply(true);
  state.channels = keepCh;
  state.sites = keepSites;
  renderChecklists();
  render();
  timeline.setWindow(v.window.end, v.window.span);
}

async function closeView() {
  state.source = 'db';
  state.view = null;
  $('view-banner').hidden = true;
  for (const id of ['f-system', 'f-node', 'btn-import', 'm-edit', 'm-import']) $<HTMLInputElement>(id).disabled = false;
  $<HTMLInputElement>('f-from').value = '00:00:00.000';
  $<HTMLInputElement>('f-to').value = '23:59:59.999';
  await refreshNodes();
}

// ---------- Import ----------

function setupImport() {
  const dlg = $<HTMLDialogElement>('dlg-import');
  $('btn-import').addEventListener('click', () => {
    $<HTMLInputElement>('imp-system').value = state.system;
    $<HTMLInputElement>('imp-node').value = state.nodeName;
    $('imp-progress').innerHTML = '';
    $<HTMLButtonElement>('imp-go').disabled = false;
    dlg.showModal();
  });
  $('imp-demo').addEventListener('click', () => {
    if (state.db) void loadDemo();
  });
  $('btn-manage-demo').addEventListener('click', () => {
    if (!state.db) return;
    $<HTMLDialogElement>('dlg-manage').close();
    $('imp-progress').innerHTML = '';
    dlg.showModal();
    void loadDemo();
  });
  $('imp-system').addEventListener('input', () => {
    const sys = $<HTMLInputElement>('imp-system').value.trim();
    $('dl-nodes').innerHTML = state.nodes.filter((n) => n.system === sys).map((n) => `<option value="${esc(n.node)}">`).join('');
  });
  $('import-form').addEventListener('submit', (e) => {
    const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
    if (submitter?.id !== 'imp-go') return;
    e.preventDefault();
    const system = $<HTMLInputElement>('imp-system').value.trim();
    const node = $<HTMLInputElement>('imp-node').value.trim();
    const files = [...($<HTMLInputElement>('imp-files').files ?? [])];
    if (!system || !node || !files.length) return;
    runImport({ system, node, files });
  });
}

function runImport(req: ImportRequest, after?: () => Promise<void> | void) {
  const box = $('imp-progress');
  const go = $<HTMLButtonElement>('imp-go');
  const cancel = $<HTMLButtonElement>('imp-cancel');
  go.disabled = true;
  cancel.disabled = true;
  box.innerHTML = '';
  const bars = new Map<string, HTMLElement>();
  const line = (file: string) => {
    let el = bars.get(file);
    if (!el) {
      el = document.createElement('div');
      box.append(el);
      bars.set(file, el);
    }
    return el;
  };
  const onMessage = async (m: ImportMessage) => {
    if (m.kind === 'progress') {
      line(m.file).innerHTML = `${esc(m.file)} (${m.type}) <progress max="${m.total}" value="${m.done}"></progress>`;
    } else if (m.kind === 'file-done') {
      const r = m.record;
      line(r.file).innerHTML = `✔ ${esc(r.file)} (${r.type}): ${r.lines.toLocaleString()} lines read, ${r.kept.toLocaleString()} kept, <b>${r.added.toLocaleString()} new</b>${r.added < r.kept ? ` (${(r.kept - r.added).toLocaleString()} already imported)` : ''}`;
    } else if (m.kind === 'skipped') {
      line(m.file).innerHTML = `<span class="error">✖ ${esc(m.file)}: ${esc(m.reason)}</span>`;
    } else if (m.kind === 'error') {
      box.insertAdjacentHTML('beforeend', `<div class="error">Import failed: ${esc(m.message)}</div>`);
      worker?.terminate();
      go.disabled = false;
      cancel.disabled = false;
    } else if (m.kind === 'finished') {
      worker?.terminate();
      cancel.disabled = false;
      go.disabled = false;
      $<HTMLInputElement>('imp-files').value = '';
      box.insertAdjacentHTML('beforeend', '<div><b>Done.</b> Add more files or close this window.</div>');
      $<HTMLInputElement>('f-from').value = '00:00:00.000';
      $<HTMLInputElement>('f-to').value = '23:59:59.999';
      state.from = state.to = 0;
      await refreshNodes(m.node);
      await after?.();
    }
  };
  // A worker keeps the page responsive; some browsers refuse one when the
  // app is opened from a file on disk, so fall back to importing on the page.
  let worker: Worker | null = null;
  try {
    worker = new ImportWorker();
  } catch {
    worker = null;
  }
  if (!worker) {
    void runImportHere(req, onMessage);
    return;
  }
  let started = false;
  worker.onmessage = (ev: MessageEvent<ImportMessage>) => {
    started = true;
    void onMessage(ev.data);
  };
  worker.onerror = (ev) => {
    ev.preventDefault();
    worker?.terminate();
    worker = null;
    if (!started) void runImportHere(req, onMessage);
    else void onMessage({ kind: 'error', message: ev.message || 'import worker stopped' });
  };
  worker.postMessage(req);
}

/** Generates the fictional Coos County System and imports it like any other logs. */
async function loadDemo() {
  const btn = $<HTMLButtonElement>('imp-demo');
  btn.disabled = true;
  $('imp-progress').textContent = 'Making the demo logs…';
  await new Promise((r) => setTimeout(r, 20));
  const demo = makeDemo();
  // Channel Map and Site positions first, so the first look already uses them.
  await updateSystem(state.db!, demo.system, { channelMap: demo.channelMap, sites: demo.sites });
  const queue = [...demo.nodes];
  const next = async () => {
    const n = queue.shift();
    if (n) {
      $<HTMLInputElement>('imp-system').value = demo.system;
      $<HTMLInputElement>('imp-node').value = n.node;
      runImport({ system: demo.system, node: n.node, files: n.files.map((f) => new File([f.text], f.name, { type: 'text/plain' })) }, next);
      return;
    }
    btn.disabled = false;
    // Open on the busiest minutes: Node 1, a pursuit, a fire and an ambulance at once.
    fillSelect($('f-date'), [[DEMO_FEATURE.day, DEMO_FEATURE.day]]);
    await refreshNodes(nodeId(demo.system, demo.nodes[0].node));
    $<HTMLSelectElement>('f-date').value = DEMO_FEATURE.day;
    $<HTMLInputElement>('f-from').value = DEMO_FEATURE.from;
    $<HTMLInputElement>('f-to').value = DEMO_FEATURE.to;
    await apply(true);
    const day = parseDate(DEMO_FEATURE.day)!;
    if (!state.pinned.has('Ch1-SHERIFF')) {
      state.pinned.add('Ch1-SHERIFF');
      state.expanded.add('Ch1-SHERIFF');
      saveUi();
      redrawTimeline();
    }
    timeline.setWindow(day + parseTimeOfDay('14:06:10.000')!, 200_000);
    $<HTMLDialogElement>('dlg-import').close();
  };
  await next();
}

// ---------- Manage data ----------

async function renderManage() {
  const u = await storageUsage();
  $('storage-usage').textContent = u ? `Browser storage in use: ${(u.usage / 1e6).toFixed(1)} MB of ${(u.quota / 1e9).toFixed(1)} GB available to this site.` : '';
  const rows = state.nodes.map((n) => `<tr><td>${esc(n.system)}</td><td>${esc(n.node)}</td>
    <td>${n.minT !== null ? `${fmtDate(n.minT)} – ${fmtDate(n.maxT!)}` : '—'}</td><td>${n.imports.length}</td>
    <td><button type="button" class="danger" data-del-node="${esc(n.id)}">Delete node</button></td></tr>`);
  const systems = [...new Set(state.nodes.map((n) => n.system))];
  const demoLoaded = systems.includes(DEMO_SYSTEM);
  $('demo-status').textContent = demoLoaded ? `Already loaded as System "${DEMO_SYSTEM}"; loading it again adds nothing and opens it.` : '';
  $('btn-manage-demo').textContent = demoLoaded ? 'Open demo data' : 'Load demo data';
  const sysRows = systems.map((s) => `<button type="button" class="danger" data-del-system="${esc(s)}">Delete system "${esc(s)}"</button>`);
  $('manage-list').innerHTML = state.nodes.length
    ? `<table><tr><th>System</th><th>Node</th><th>Dates</th><th>Imports</th><th></th></tr>${rows.join('')}</table><div class="actions">${sysRows.join('')}</div>`
    : '<p class="hint">No data imported yet.</p>';
  fillSelect($('del-node'), state.nodes.map((n) => [n.id, `${n.system} / ${n.node}`]), state.nodeId ?? undefined);
}

// ---------- Channel Map ----------

async function renderMapEditor() {
  const systems = [...new Set(state.nodes.map((n) => n.system))];
  const sel = $<HTMLSelectElement>('map-system');
  if (!systems.includes(sel.value)) fillSelect(sel, systems.length ? systems.map((s) => [s, s]) : [['', '— import logs first —']], state.system);
  const system = sel.value;
  const rec = system ? await getSystem(state.db!, system) : undefined;
  const rows = rec?.channelMap ?? [];
  $<HTMLTextAreaElement>('map-text').value = rows.length ? channelMapToCsv(rows) : '';
  $('map-status').textContent = rows.length
    ? `${rows.length} receivers on ${new Set(rows.map((r) => r.channel)).size} Voted Channels, saved ${fmtDateTime(rec!.updatedAt)}.`
    : 'No Channel Map for this System yet; channels are worked out from the logs.';
  renderMapCheck(system, rows);
}

/** Compares a map with what the System's logs show. */
function renderMapCheck(system: string, rows: ChannelMapRow[]) {
  const box = $('map-check');
  if (!rows.length) {
    box.innerHTML = '';
    return;
  }
  const nodes = state.nodes.filter((n) => n.system === system);
  const inLogs = new Set(nodes.flatMap((n) => n.transceivers));
  const stated: Record<string, string> = Object.assign({}, ...nodes.map((n) => n.assignments ?? {}));
  const mapped = new Set(rows.map((r) => r.label));
  const missing = [...inLogs].filter((t) => !mapped.has(t)).sort();
  const differ = rows.filter((r) => stated[r.label] && stated[r.label] !== r.channel);
  const parts: string[] = [];
  parts.push(
    missing.length
      ? `<div class="error">Seen in the logs but not in the map (${missing.length}): ${esc(missing.join(', '))}. These are still worked out from the logs.</div>`
      : '<div class="ok">Every receiver seen in this System\'s logs is in the map.</div>',
  );
  if (differ.length) {
    parts.push(`<div>The logs place these differently; the map wins:</div><ul>${differ.map((r) => `<li>${esc(r.label)}: map ${esc(r.channel)}, logs ${esc(stated[r.label])}</li>`).join('')}</ul>`);
  }
  box.innerHTML = parts.join('');
}

function setupChannelMap() {
  const status = $('map-status');
  $('map-system').addEventListener('change', renderMapEditor);
  $('map-file-btn').addEventListener('click', () => $('map-file').click());
  $('map-file').addEventListener('change', async () => {
    const f = $<HTMLInputElement>('map-file').files?.[0];
    if (f) $<HTMLTextAreaElement>('map-text').value = await f.text();
    $<HTMLInputElement>('map-file').value = '';
    status.textContent = f ? `Loaded ${f.name}. Check it, then Save map.` : '';
  });
  $('map-save').addEventListener('click', async () => {
    const system = $<HTMLSelectElement>('map-system').value;
    if (!system) return;
    const { rows, errors } = parseChannelMap($<HTMLTextAreaElement>('map-text').value);
    if (errors.length) {
      status.innerHTML = `<span class="error">Not saved: ${esc(errors.slice(0, 5).join(' '))}</span>`;
      return;
    }
    if (!rows.length) {
      status.innerHTML = '<span class="error">Not saved: no rows. Use Remove map to clear it.</span>';
      return;
    }
    await updateSystem(state.db!, system, { channelMap: rows });
    await renderMapEditor();
    if (system === state.system) await reloadSystemChannels();
  });
  $('map-download').addEventListener('click', () => {
    const { rows } = parseChannelMap($<HTMLTextAreaElement>('map-text').value);
    if (rows.length) download(`channel-map_${safeName($<HTMLSelectElement>('map-system').value)}.csv`, channelMapToCsv(rows), 'text/csv');
  });
  $('map-remove').addEventListener('click', async () => {
    const system = $<HTMLSelectElement>('map-system').value;
    if (!system || !confirm(`Remove the Channel Map for "${system}"? Channels will be worked out from the logs again.`)) return;
    await updateSystem(state.db!, system, { channelMap: [] }); // Site positions stay
    await renderMapEditor();
    if (system === state.system) await reloadSystemChannels();
  });
}

/** Re-reads the current System's map and rebuilds the view with it. */
async function reloadSystemChannels() {
  state.from = state.to = 0;
  await onNodeChange();
}

function setupManage() {
  const dlg = $<HTMLDialogElement>('dlg-manage');
  const msg = $('manage-msg');
  $('btn-manage').addEventListener('click', async () => {
    msg.textContent = '';
    await renderManage();
    await renderMapEditor();
    dlg.showModal();
  });
  $('manage-list').addEventListener('click', async (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    const nodeIdToDelete = b.dataset.delNode;
    const system = b.dataset.delSystem;
    const targets = nodeIdToDelete ? [nodeIdToDelete] : state.nodes.filter((n) => n.system === system).map((n) => n.id);
    const what = nodeIdToDelete ? `node "${nodeIdToDelete.replace('::', ' / ')}"` : `system "${system}" (${targets.length} node(s))`;
    if (!targets.length || !confirm(`Delete all data for ${what}? This cannot be undone.`)) return;
    msg.textContent = 'Deleting…';
    let n = 0;
    for (const id of targets) n += await deleteEvents(state.db!, id);
    msg.textContent = `Deleted ${n.toLocaleString()} stored events.`;
    if (targets.includes(state.nodeId ?? '')) state.nodeId = null;
    await refreshNodes();
    await renderManage();
  });
  $('btn-del-range').addEventListener('click', async () => {
    const id = $<HTMLSelectElement>('del-node').value;
    const f = parseDate($<HTMLInputElement>('del-from').value);
    const t = parseDate($<HTMLInputElement>('del-to').value);
    if (!id || f === null || t === null || t < f) {
      msg.textContent = 'Choose a node and a valid date range.';
      return;
    }
    if (!confirm(`Delete ${id.replace('::', ' / ')} data from ${fmtDate(f)} to ${fmtDate(t)}? This cannot be undone.`)) return;
    msg.textContent = 'Deleting…';
    const n = await deleteEvents(state.db!, id, f, t + DAY - 1);
    msg.textContent = `Deleted ${n.toLocaleString()} stored events.`;
    state.from = state.to = 0;
    await refreshNodes();
    await renderManage();
  });
}

// ---------- Wiring ----------

function setupFilters() {
  $('f-system').addEventListener('change', () => onSystemChange());
  $('f-node').addEventListener('change', () => onNodeChange());
  $('f-date').addEventListener('change', () => apply(true));
  $('btn-apply').addEventListener('click', () => apply());
  for (const id of ['f-from', 'f-to']) $(id).addEventListener('keydown', (e) => (e as KeyboardEvent).key === 'Enter' && apply());
  $('f-channels').addEventListener('change', () => {
    state.channels = readChecklist('f-channels', state.allChannels);
    render();
  });
  $('f-sites').addEventListener('change', () => {
    state.sites = readChecklist('f-sites', state.allSites);
    render();
  });
  $('f-site-search').addEventListener('input', renderSites);
  document.querySelectorAll<HTMLAnchorElement>('[data-all],[data-none]').forEach((a) =>
    a.addEventListener('click', (e) => {
      e.preventDefault();
      const id = a.dataset.all ?? a.dataset.none!;
      const on = !!a.dataset.all;
      $(id).querySelectorAll<HTMLInputElement>('input').forEach((i) => (i.checked = on));
      if (id === 'f-channels') state.channels = on ? null : new Set();
      else state.sites = on ? null : new Set();
      render();
    }),
  );
  $('calls-body').addEventListener('click', (e) => {
    const tr = (e.target as HTMLElement).closest<HTMLElement>('tr[data-id]');
    const c = tr && state.calls.find((x) => x.id === tr.dataset.id);
    if (c) selectCall(c, true);
  });
  $('btn-export-view').addEventListener('click', exportView);
  $('btn-export-csv').addEventListener('click', exportCsv);
  $('btn-open-view').addEventListener('click', () => $('view-file').click());
  $('view-file').addEventListener('change', () => {
    const f = $<HTMLInputElement>('view-file').files?.[0];
    if (f) openView(f);
    $<HTMLInputElement>('view-file').value = '';
  });
  $('btn-close-view').addEventListener('click', closeView);
}

// ---------- Site map ----------

const siteMap = new SiteMap($('sitemap'), $('m-edit-box'), $('m-hint'), { onPositionsChange: savePositions });
let mapFrame = 0;
let lastSystemOnMap: string | null = null;

function mapShown() {
  return !$('tl-row').classList.contains('no-map');
}

/** Voted Channels the map shows: the one picked, or every channel shown on the timeline. */
function mapChannels(): string[] {
  const v = $<HTMLSelectElement>('m-channel').value;
  return v ? [v] : visibleChannels();
}

function renderMapChannels() {
  const sel = $<HTMLSelectElement>('m-channel');
  const cur = sel.value;
  fillSelect(sel, [['', 'All shown channels'], ...visibleChannels().map((c): [string, string] => [c, c])], cur);
  // A new System starts zoomed to its own Sites.
  const key = `${state.source}:${state.system}`;
  if (key !== lastSystemOnMap) {
    lastSystemOnMap = key;
    siteMap.setSites(state.allSites, state.positions);
    siteMap.fit();
  }
}

function updateMap() {
  cancelAnimationFrame(mapFrame);
  mapFrame = requestAnimationFrame(drawMap);
}

function setCursor(t: number | null) {
  if (timeline.cursor === t) return;
  timeline.cursor = t;
  timeline.render();
}

function drawMap() {
  const label = $('m-time');
  const m = state.model;
  if (!mapShown() || !m) {
    if (!m) {
      siteMap.showStates(new Map(), [0, 1]);
      label.textContent = '';
    }
    setCursor(null);
    return;
  }
  const chans = mapChannels();
  if ($<HTMLSelectElement>('m-mode').value === 'totals') {
    const set = new Set(chans);
    const calls = state.calls.filter((c) => set.has(c.channel) && c.end >= timeline.start && c.start <= timeline.end);
    siteMap.showTotals(siteTotals(calls));
    label.textContent = `Totals over ${calls.length.toLocaleString()} call(s) in view, ${fmtTime(timeline.start)} – ${fmtTime(timeline.end)}`;
    setCursor(null);
    return;
  }
  const call = state.hoverT === null && state.mapCall ? state.calls.find((c) => c.id === state.mapCall) : undefined;
  if (call) {
    siteMap.showStates(siteStatesForCall(call), m.qRange);
    label.textContent = `Call on ${call.channel}, ${fmtTime(call.start)} – ${fmtTime(call.end)}: every Site that was selected, heard or transmitting`;
    setCursor(null);
    return;
  }
  const t = state.hoverT ?? timeline.end;
  const states = siteStatesAt(m, t, chans);
  siteMap.showStates(states, m.qRange);
  let sel = 0;
  let heard = 0;
  for (const s of states.values()) {
    if (s.selected) sel++;
    if (s.heard) heard++;
  }
  label.textContent = `${fmtDate(t)} ${fmtTime(t)} ${state.hoverT === null ? '(right edge)' : '(pointer)'} · ${sel} selected · ${heard} hearing`;
  setCursor(t);
}

async function savePositions(p: SitePositions) {
  state.positions = p;
  updateMap();
  if (state.source !== 'db' || !state.system || !state.db) return;
  await updateSystem(state.db, state.system, { sites: p });
  $('m-status').textContent = `Saved for ${state.system}.`;
}

function setPlacing(on: boolean) {
  $('m-edit').classList.toggle('on', on);
  siteMap.setEditing(on);
  if (on) stopPlay();
}

let playing = 0;
let playLast = 0;

function stopPlay() {
  cancelAnimationFrame(playing);
  playing = 0;
  $('m-play').textContent = '▶';
}

function startPlay() {
  if (!state.model) return;
  if (timeline.end >= state.to) timeline.setWindow(state.from + timeline.span, timeline.span);
  $('m-play').textContent = '⏸';
  playLast = performance.now();
  const step = (now: number) => {
    const speed = +$<HTMLSelectElement>('m-speed').value;
    const end = Math.min(state.to, timeline.end + (now - playLast) * speed);
    playLast = now;
    timeline.setWindow(end, timeline.span);
    if (end >= state.to) return stopPlay();
    playing = requestAnimationFrame(step);
  };
  playing = requestAnimationFrame(step);
}

function setupMap() {
  const row = $('tl-row');
  const hidden = localStorage.getItem('zva:map') === 'off';
  row.classList.toggle('no-map', hidden);
  $('btn-map').classList.toggle('on', !hidden);
  $('btn-map').addEventListener('click', () => {
    const nowHidden = row.classList.toggle('no-map');
    $('btn-map').classList.toggle('on', !nowHidden);
    localStorage.setItem('zva:map', nowHidden ? 'off' : 'on');
    if (nowHidden) stopPlay();
    requestAnimationFrame(() => {
      siteMap.invalidate();
      timeline.render();
      updateMap();
    });
  });
  $('m-mode').addEventListener('change', updateMap);
  $('m-channel').addEventListener('change', updateMap);
  $<HTMLInputElement>('m-labels').addEventListener('change', () => siteMap.setLabels($<HTMLInputElement>('m-labels').checked));
  $('m-edit').addEventListener('click', () => setPlacing(!$('m-edit').classList.contains('on')));
  $('m-play').addEventListener('click', () => (playing ? stopPlay() : startPlay()));
  $('m-fit').addEventListener('click', () => siteMap.fit());
  $('m-import').addEventListener('click', () => $('m-file').click());
  $('m-file').addEventListener('change', async () => {
    const f = $<HTMLInputElement>('m-file').files?.[0];
    $<HTMLInputElement>('m-file').value = '';
    if (!f) return;
    const { positions, errors } = parseSitePositions(await f.text());
    const n = Object.keys(positions).length;
    if (!n) {
      $('m-status').innerHTML = `<span class="error">Nothing imported from ${esc(f.name)}. ${esc(errors.slice(0, 3).join(' '))}</span>`;
      return;
    }
    const next = { ...state.positions, ...positions };
    siteMap.setSites(state.allSites, next);
    siteMap.fit();
    await savePositions(next);
    $('m-status').innerHTML = `Imported ${n} Site position(s) from ${esc(f.name)}${errors.length ? `; <span class="error">${errors.length} line(s) skipped</span>` : ''}.`;
  });
  $('m-export').addEventListener('click', () => {
    if (!Object.keys(state.positions).length) {
      $('m-status').textContent = 'No Sites placed yet.';
      return;
    }
    download(`site-positions_${safeName(state.system || 'system')}.csv`, sitePositionsToCsv(state.positions), 'text/csv');
  });
}

async function main() {
  setupWindowControls();
  setupFilters();
  setupImport();
  setupManage();
  setupChannelMap();
  setupMap();
  timeline.span = 200_000;
  syncWindowControls();
  try {
    state.db = await openDb();
    navigator.storage?.persist?.().catch(() => undefined);
    await refreshNodes();
  } catch (e) {
    $('f-error').textContent = `This browser does not allow local storage here (${(e as Error).message}). You can still open exported Views.`;
    $('f-error').hidden = false;
  }
}

main();
