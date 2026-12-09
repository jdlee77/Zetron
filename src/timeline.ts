// Canvas timeline. Newest time is at the right edge, like the Voting
// Function Monitor. One overview row per Voted Channel; an expanded channel
// adds one monitor-style row per Transceiver.

import { siteOf } from './channels.ts';
import { lowerBound, overlaps, trafficLabel, type Call, type Marker, type Model, type Seg } from './model.ts';
import { fmtDuration, fmtTime, selectedSummary, siteList } from './view.ts';

export const MIN_SPAN = 10_000;
export const MAX_SPAN = 86_400_000;

const LABEL_W = 200;
const AXIS_H = 28;
const CH_ROW_H = 30;
const TC_ROW_H = 38;

export const COLORS = {
  'Analog CTCSS': '#14907c',
  'Analog CDCSS': '#2f62c9',
  Analog: '#14907c',
  Digital: '#d97706',
  Console: '#7c4dbd',
  Unknown: '#868c96',
  heard: '#b7bcc4',
  voted: '#16181d',
  tx: '#2f7de1',
  late: '#e8590c',
  alarm: '#d6336c',
  sync: '#c92a2a',
  grid: '#e3e6ea',
  text: '#1c1f24',
  muted: '#6b7280',
  rowAlt: '#f6f7f9',
  selected: '#f59f00',
  cursor: '#e8590c',
};

export function callColor(c: Call): string {
  if (c.origin === 'Console') return COLORS.Console;
  return COLORS[trafficLabel(c) as keyof typeof COLORS] ?? COLORS[c.traffic] ?? COLORS.Unknown;
}

interface Row {
  y: number;
  h: number;
  kind: 'channel' | 'tcvr';
  channel: string;
  tcvr?: string;
}

export interface TimelineOptions {
  channels: string[];
  pinned: Set<string>;
  /** Site rows per channel, in configured order (from the Channel Map). */
  rowsByChannel?: Map<string, string[]>;
  /** Configured details per transceiver. */
  info?: Map<string, { ip?: string; txEnable?: boolean }>;
  expanded: Set<string>;
  sites: Set<string> | null;
  calls: Call[];
  from: number;
  to: number;
}

export interface TimelineCallbacks {
  onSelectCall(call: Call): void;
  onWindowChange(): void;
  onToggleExpand(channel: string): void;
  onTogglePin(channel: string): void;
  /** Time under the pointer, or null when the pointer leaves the bars. */
  onHover?(t: number | null): void;
}

const TICKS = [100, 200, 500, 1000, 2000, 5000, 10_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000, 3_600_000, 7_200_000, 10_800_000, 21_600_000];

export class Timeline {
  end = 0;
  span = 200_000;
  selectedCallId: string | null = null;
  /** Time shown on the map, drawn as a dashed line; null for none. */
  cursor: number | null = null;

  private model: Model | null = null;
  private opts: TimelineOptions | null = null;
  private rows: Row[] = [];
  private callsByChannel = new Map<string, Call[]>();
  private markersByChannel = new Map<string, Marker[]>();
  private markersByTcvr = new Map<string, Marker[]>();
  private axis: HTMLCanvasElement;
  private body: HTMLCanvasElement;
  private tip: HTMLDivElement;
  private scroller: HTMLElement;
  private cb: TimelineCallbacks;
  private width = 800;
  private drag: { x: number; end: number; moved: boolean } | null = null;
  private frame = 0;

  constructor(root: HTMLElement, cb: TimelineCallbacks) {
    this.cb = cb;
    root.classList.add('timeline');
    this.axis = document.createElement('canvas');
    this.axis.className = 'tl-axis';
    this.scroller = document.createElement('div');
    this.scroller.className = 'tl-scroll';
    this.body = document.createElement('canvas');
    this.body.className = 'tl-body';
    this.tip = document.createElement('div');
    this.tip.className = 'tl-tip';
    this.tip.hidden = true;
    this.scroller.append(this.body);
    root.append(this.axis, this.scroller, this.tip);

    new ResizeObserver(() => this.render()).observe(root);
    this.body.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.axis.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.body.addEventListener('pointerdown', (e) => this.onDown(e));
    window.addEventListener('pointermove', (e) => this.onMove(e));
    window.addEventListener('pointerup', (e) => this.onUp(e));
    this.body.addEventListener('pointerleave', () => {
      this.tip.hidden = true;
      this.hover(null);
    });
  }

  setData(model: Model, opts: TimelineOptions): void {
    this.model = model;
    this.opts = opts;
    this.callsByChannel.clear();
    for (const c of opts.calls) {
      const l = this.callsByChannel.get(c.channel);
      if (l) l.push(c);
      else this.callsByChannel.set(c.channel, [c]);
    }
    this.markersByChannel.clear();
    this.markersByTcvr.clear();
    for (const m of model.markers) {
      if (m.kind === 'alarm' && m.channel && !m.tcvr) push(this.markersByChannel, m.channel, m);
      if (m.tcvr) push(this.markersByTcvr, m.tcvr, m);
      else if (m.kind !== 'alarm' && m.channel) push(this.markersByChannel, m.channel, m);
    }
    this.render();
  }

  get start(): number {
    return this.end - this.span;
  }

  setWindow(end: number, span: number): void {
    this.span = Math.min(MAX_SPAN, Math.max(MIN_SPAN, span));
    this.end = end;
    this.render();
    this.cb.onWindowChange();
  }

  /** Scroll so a call's rows are visible. */
  revealChannel(channel: string): void {
    const r = this.rows.find((x) => x.kind === 'channel' && x.channel === channel);
    if (r && (r.y < this.scroller.scrollTop || r.y > this.scroller.scrollTop + this.scroller.clientHeight - 60)) {
      this.scroller.scrollTop = Math.max(0, r.y - 8);
    }
  }

  render(): void {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.draw());
  }

  private x(t: number): number {
    return LABEL_W + ((t - this.start) / this.span) * (this.width - LABEL_W);
  }

  private t(x: number): number {
    return this.start + ((x - LABEL_W) / (this.width - LABEL_W)) * this.span;
  }

  private layout(): void {
    this.rows = [];
    if (!this.opts || !this.model) return;
    let y = 0;
    const ordered = [...this.opts.channels].sort((a, b) => Number(this.opts!.pinned.has(b)) - Number(this.opts!.pinned.has(a)));
    for (const ch of ordered) {
      this.rows.push({ y, h: CH_ROW_H, kind: 'channel', channel: ch });
      y += CH_ROW_H;
      if (this.opts.expanded.has(ch)) {
        for (const tc of this.opts.rowsByChannel?.get(ch) ?? this.model.tcvrsByChannel.get(ch) ?? []) {
          if (this.opts.sites && !this.opts.sites.has(siteOf(tc))) continue;
          this.rows.push({ y, h: TC_ROW_H, kind: 'tcvr', channel: ch, tcvr: tc });
          y += TC_ROW_H;
        }
      }
    }
  }

  private sizeCanvas(c: HTMLCanvasElement, w: number, h: number): CanvasRenderingContext2D {
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
      c.style.width = `${w}px`;
      c.style.height = `${h}px`;
    }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return ctx;
  }

  private draw(): void {
    this.width = Math.max(400, this.scroller.clientWidth || this.axis.parentElement!.clientWidth);
    this.layout();
    const bodyH = Math.max(60, this.rows.length ? this.rows[this.rows.length - 1].y + this.rows[this.rows.length - 1].h : 60);
    this.drawAxis();
    const ctx = this.sizeCanvas(this.body, this.width, bodyH);
    ctx.font = '12px system-ui, sans-serif';
    ctx.textBaseline = 'middle';

    if (!this.model || !this.rows.length) {
      ctx.fillStyle = COLORS.muted;
      const empty = !this.model || (!this.model.channels.length && !this.opts?.channels.length);
      ctx.fillText(empty ? 'No data yet: use "Import logs…" to load BSC, SF and VF logs (or the demo data), or "Open View…" for an exported View.' : 'No channels selected.', 16, 30);
      return;
    }

    // Grid lines.
    const step = this.tickStep();
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let t = Math.ceil(this.start / step) * step; t <= this.end; t += step) {
      const x = Math.round(this.x(t)) + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, bodyH);
    }
    ctx.stroke();

    // Shade outside the filtered range.
    const { from, to } = this.opts!;
    ctx.fillStyle = 'rgba(120,125,135,0.10)';
    if (from > this.start) ctx.fillRect(LABEL_W, 0, Math.min(this.x(from), this.width) - LABEL_W, bodyH);
    if (to < this.end) ctx.fillRect(Math.max(this.x(to), LABEL_W), 0, this.width - Math.max(this.x(to), LABEL_W), bodyH);

    for (const r of this.rows) {
      if (r.kind === 'channel') this.drawChannelRow(ctx, r);
      else this.drawTcvrRow(ctx, r);
    }

    // The moment the map shows.
    if (this.cursor !== null && this.cursor >= this.start && this.cursor <= this.end) {
      const x = Math.round(this.x(this.cursor)) + 0.5;
      ctx.strokeStyle = COLORS.cursor;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, bodyH);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  private tickStep(): number {
    const target = this.span / Math.max(2, (this.width - LABEL_W) / 110);
    return TICKS.find((s) => s >= target) ?? TICKS[TICKS.length - 1];
  }

  private drawAxis(): void {
    const ctx = this.sizeCanvas(this.axis, this.width, AXIS_H);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, this.width, AXIS_H);
    ctx.font = '11px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = COLORS.muted;
    ctx.fillText('newest at right →', 10, AXIS_H / 2);
    const step = this.tickStep();
    ctx.strokeStyle = '#c5cad1';
    ctx.beginPath();
    ctx.moveTo(LABEL_W, AXIS_H - 0.5);
    ctx.lineTo(this.width, AXIS_H - 0.5);
    ctx.stroke();
    ctx.fillStyle = COLORS.text;
    ctx.textAlign = 'center';
    for (let t = Math.ceil(this.start / step) * step; t <= this.end; t += step) {
      const x = this.x(t);
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, AXIS_H - 6);
      ctx.lineTo(Math.round(x) + 0.5, AXIS_H);
      ctx.stroke();
      let label = fmtTime(t);
      label = step >= 60_000 ? label.slice(0, 5) : step >= 1000 ? label.slice(0, 8) : label.slice(0, 10);
      if (x > LABEL_W + 20 && x < this.width - 20) ctx.fillText(label, x, AXIS_H / 2 - 2);
    }
    ctx.textAlign = 'left';
  }

  private label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxW: number): void {
    if (ctx.measureText(text).width <= maxW) {
      ctx.fillText(text, x, y);
      return;
    }
    let s = text;
    while (s.length > 1 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1);
    ctx.fillText(s + '…', x, y);
  }

  private drawChannelRow(ctx: CanvasRenderingContext2D, r: Row): void {
    const { y, h } = r;
    ctx.fillStyle = COLORS.rowAlt;
    ctx.fillRect(0, y, this.width, h);
    ctx.strokeStyle = '#d5d9df';
    ctx.beginPath();
    ctx.moveTo(0, y + h - 0.5);
    ctx.lineTo(this.width, y + h - 0.5);
    ctx.stroke();

    const pinned = this.opts!.pinned.has(r.channel);
    const expanded = this.opts!.expanded.has(r.channel);
    ctx.fillStyle = pinned ? COLORS.selected : '#b0b6bf';
    ctx.font = '14px system-ui, sans-serif';
    ctx.fillText(pinned ? '★' : '☆', 8, y + h / 2);
    ctx.fillStyle = COLORS.text;
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.fillText(`${expanded ? '▾' : '▸'} ${r.channel}`, 26, y + h / 2);
    ctx.font = '11px system-ui, sans-serif';

    const calls = this.callsByChannel.get(r.channel) ?? [];
    for (const c of calls) {
      if (c.end < this.start || c.start > this.end) continue;
      const x0 = Math.max(LABEL_W, this.x(c.start));
      const x1 = Math.min(this.width, Math.max(this.x(c.end), this.x(c.start) + 2));
      const w = Math.max(2, x1 - x0);
      ctx.fillStyle = callColor(c);
      ctx.fillRect(x0, y + 5, w, h - 10);
      if (c.id === this.selectedCallId) {
        ctx.strokeStyle = COLORS.selected;
        ctx.lineWidth = 3;
        ctx.strokeRect(x0 - 1.5, y + 3.5, w + 3, h - 7);
        ctx.lineWidth = 1;
      }
      if (w > 30) {
        ctx.fillStyle = '#fff';
        const text = c.origin === 'Console' ? 'Console' : `${selectedSummary(c) || '—'}`;
        this.label(ctx, text, x0 + 4, y + h / 2, w - 8);
      }
      if (c.lateStarts.length) this.triangle(ctx, Math.max(LABEL_W, this.x(c.start)) + 1, y + 2, COLORS.late);
    }
    for (const m of this.markersByChannel.get(r.channel) ?? []) {
      if (m.kind !== 'alarm' || m.t < this.start || m.t > this.end) continue;
      this.diamond(ctx, this.x(m.t), y + h - 5, COLORS.alarm);
    }
  }

  private drawTcvrRow(ctx: CanvasRenderingContext2D, r: Row): void {
    const m = this.model!;
    const tc = r.tcvr!;
    const { y, h } = r;
    ctx.strokeStyle = COLORS.grid;
    ctx.beginPath();
    ctx.moveTo(0, y + h - 0.5);
    ctx.lineTo(this.width, y + h - 0.5);
    ctx.stroke();
    ctx.fillStyle = COLORS.text;
    ctx.font = '12px system-ui, sans-serif';
    this.label(ctx, siteOf(tc), 40, y + h / 2 - 4, LABEL_W - 48);
    ctx.fillStyle = COLORS.muted;
    ctx.font = '10px system-ui, sans-serif';
    const inf = this.opts!.info?.get(tc);
    this.label(ctx, [tc, inf?.ip, inf?.txEnable ? 'Tx' : ''].filter(Boolean).join(' · '), 40, y + h / 2 + 9, LABEL_W - 44);

    const base = y + h - 9; // bars stand on this line; tx strip below it
    const barMax = h - 14;
    ctx.strokeStyle = '#9aa1ab';
    ctx.beginPath();
    ctx.moveTo(LABEL_W, base + 0.5);
    ctx.lineTo(this.width, base + 0.5);
    ctx.stroke();

    const heard = m.heard.get(tc);
    // Heard: thin grey strip (catches short receptions with no sample).
    this.segs(ctx, heard, base - 2, 2, COLORS.heard);
    // Selected: dark strip.
    this.segs(ctx, m.selectedSegs.get(tc), base - 2, 2, COLORS.voted);

    // Per-second samples: height = usable quality, darkness = % voted.
    const samples = m.samples.get(tc) ?? [];
    const [qMin, qMax] = m.qRange;
    const pxPerSec = ((this.width - LABEL_W) / this.span) * 1000;
    const bw = Math.max(1, pxPerSec - (pxPerSec > 4 ? 1 : 0));
    for (let i = lowerBound(samples, this.start); i < samples.length && samples[i].t - 1000 <= this.end; i++) {
      const s = samples[i];
      const voted = s.pct > 0;
      if (!voted && !overlaps(heard, s.t - 1000, s.t)) continue;
      const hh = Math.max(2, ((s.q - qMin) / Math.max(1, qMax - qMin)) * barMax);
      ctx.fillStyle = voted ? `rgba(22,24,29,${0.35 + 0.65 * (s.pct / 100)})` : COLORS.heard;
      ctx.fillRect(this.x(s.t - 1000), base - hh, bw, hh);
    }

    // Simulcast transmit strip.
    this.segs(ctx, m.tx.get(tc), base + 3, 4, COLORS.tx);
    for (const mk of this.markersByTcvr.get(tc) ?? []) {
      if (mk.t < this.start || mk.t > this.end) continue;
      const x = this.x(mk.t);
      if (mk.kind === 'late') this.triangle(ctx, x, base + 1, COLORS.late);
      else if (mk.kind === 'synclost') {
        ctx.fillStyle = COLORS.sync;
        ctx.fillRect(x, base + 2, 1.5, 6);
      } else this.diamond(ctx, x, y + 6, COLORS.alarm);
    }
  }

  private segs(ctx: CanvasRenderingContext2D, segs: Seg[] | undefined, y: number, h: number, color: string): void {
    if (!segs) return;
    ctx.fillStyle = color;
    for (const s of segs) {
      if (s.e < this.start || s.s > this.end) continue;
      const x0 = Math.max(LABEL_W, this.x(s.s));
      ctx.fillRect(x0, y, Math.max(1, Math.min(this.width, this.x(s.e)) - x0), h);
    }
  }

  private triangle(ctx: CanvasRenderingContext2D, x: number, y: number, color: string): void {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x - 4, y);
    ctx.lineTo(x + 4, y);
    ctx.lineTo(x, y + 6);
    ctx.closePath();
    ctx.fill();
  }

  private diamond(ctx: CanvasRenderingContext2D, x: number, y: number, color: string): void {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, y - 4);
    ctx.lineTo(x + 4, y);
    ctx.lineTo(x, y + 4);
    ctx.lineTo(x - 4, y);
    ctx.closePath();
    ctx.fill();
  }

  // ---- interaction ----

  private onWheel(e: WheelEvent): void {
    if (!this.model) return;
    e.preventDefault();
    const rect = this.body.getBoundingClientRect();
    const x = e.clientX - rect.left;
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      const d = (e.shiftKey ? e.deltaY : e.deltaX) / (this.width - LABEL_W);
      this.setWindow(this.end + d * this.span, this.span);
      return;
    }
    const anchor = x > LABEL_W ? this.t(x) : this.end;
    const frac = x > LABEL_W ? (this.end - anchor) / this.span : 0;
    const span = Math.min(MAX_SPAN, Math.max(MIN_SPAN, this.span * Math.pow(1.0015, e.deltaY)));
    this.setWindow(anchor + frac * span, span);
  }

  private hit(e: PointerEvent | MouseEvent): { row: Row; x: number } | null {
    const rect = this.body.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const row = this.rows.find((r) => y >= r.y && y < r.y + r.h);
    return row ? { row, x } : null;
  }

  private callAt(channel: string, x: number): Call | undefined {
    const t = this.t(x);
    const slop = (4 / (this.width - LABEL_W)) * this.span;
    return (this.callsByChannel.get(channel) ?? []).find((c) => c.start - slop <= t && t <= c.end + slop);
  }

  private onDown(e: PointerEvent): void {
    const h = this.hit(e);
    if (h && h.x < LABEL_W && h.row.kind === 'channel') {
      if (h.x < 22) this.cb.onTogglePin(h.row.channel);
      else this.cb.onToggleExpand(h.row.channel);
      return;
    }
    this.drag = { x: e.clientX, end: this.end, moved: false };
  }

  private hoverT: number | null = null;

  private hover(t: number | null): void {
    if (t === this.hoverT) return;
    this.hoverT = t;
    this.cb.onHover?.(t);
  }

  private onMove(e: PointerEvent): void {
    if (e.target === this.body && !this.drag?.moved) {
      const x = e.clientX - this.body.getBoundingClientRect().left;
      this.hover(x >= LABEL_W ? this.t(x) : null);
    } else if (this.drag?.moved) this.hover(null);
    if (this.drag) {
      const dx = e.clientX - this.drag.x;
      if (Math.abs(dx) > 3) this.drag.moved = true;
      if (this.drag.moved) {
        this.tip.hidden = true;
        this.setWindow(this.drag.end - (dx / (this.width - LABEL_W)) * this.span, this.span);
      }
      return;
    }
    if (e.target !== this.body) return;
    const h = this.hit(e);
    if (!h || h.x < LABEL_W) {
      this.tip.hidden = true;
      this.body.style.cursor = h && h.row.kind === 'channel' ? 'pointer' : 'default';
      return;
    }
    this.body.style.cursor = 'grab';
    const html = h.row.kind === 'channel' ? this.channelTip(h.row.channel, h.x) : this.tcvrTip(h.row.tcvr!, h.x);
    if (!html) {
      this.tip.hidden = true;
      return;
    }
    this.tip.innerHTML = html;
    this.tip.hidden = false;
    const host = this.tip.parentElement!.getBoundingClientRect();
    let left = e.clientX - host.left + 14;
    if (left + 300 > host.width) left = e.clientX - host.left - 300;
    this.tip.style.left = `${left}px`;
    this.tip.style.top = `${e.clientY - host.top + 14}px`;
  }

  private onUp(e: PointerEvent): void {
    const d = this.drag;
    this.drag = null;
    if (!d || d.moved) return;
    const h = this.hit(e);
    if (h && h.row && h.x >= LABEL_W) {
      const call = this.callAt(h.row.channel, h.x);
      if (call) this.cb.onSelectCall(call);
    }
  }

  private channelTip(channel: string, x: number): string | null {
    const c = this.callAt(channel, x);
    if (!c) return null;
    const rows = [
      `<b>${esc(channel)}</b> · ${esc(c.origin === 'Console' ? 'Console' : trafficLabel(c))}${c.code !== undefined ? ` (${c.squelch === 'CDCSS' ? 'code' : 'tone'} ${c.code})` : ''}`,
      `${fmtTime(c.start)} – ${fmtTime(c.end)} (${fmtDuration(c.end - c.start)})${c.open ? ' · still active at end of log' : ''}`,
    ];
    if (c.via) rows.push(`Console interface: ${esc(c.via)}`);
    if (c.selected.length) rows.push(`Selected: ${esc(selectedSummary(c))}`);
    if (c.heardBy.length) rows.push(`Heard by: ${esc(siteList(c.heardBy).join(', '))}`);
    if (c.transmitted.length) rows.push(`Transmitted by ${c.transmitted.length} site(s)`);
    if (c.lateStarts.length) rows.push(`<span class="warn">Late start: ${esc(siteList(c.lateStarts).join(', '))}</span>`);
    if (c.alarms.length) rows.push(`<span class="warn">${esc(c.alarms.slice(0, 3).join('; '))}</span>`);
    return rows.join('<br>');
  }

  private tcvrTip(tc: string, x: number): string | null {
    const m = this.model!;
    const t = this.t(x);
    const samples = m.samples.get(tc) ?? [];
    const i = lowerBound(samples, t);
    const s = samples[i] && samples[i].t - 1000 <= t ? samples[i] : undefined;
    const heard = overlaps(m.heard.get(tc), t, t);
    const sel = overlaps(m.selectedSegs.get(tc), t, t);
    const tx = overlaps(m.tx.get(tc), t, t);
    const mk = (this.markersByTcvr.get(tc) ?? []).filter((k) => Math.abs(this.x(k.t) - x) < 5);
    if (!s && !heard && !tx && !mk.length) return null;
    const inf = this.opts!.info?.get(tc);
    const rows = [`<b>${esc(tc)}</b> · ${fmtTime(t)}${inf?.ip ? ` · ${esc(inf.ip)}` : ''}${inf?.txEnable ? ' · Tx enabled' : ''}`];
    if (s) rows.push(`Quality ${s.q} · Voted ${s.pct}% · ${esc(s.tag)}`);
    if (heard) rows.push(sel ? 'Heard · <b>Selected</b>' : 'Heard');
    if (tx) rows.push('Simulcast transmitting');
    for (const k of mk) rows.push(`<span class="warn">${esc(k.text)}</span>`);
    return rows.join('<br>');
  }
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const a = m.get(k);
  if (a) a.push(v);
  else m.set(k, [v]);
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
