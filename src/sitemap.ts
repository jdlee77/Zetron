// Map panel: Sites drawn at their positions, styled by what they are doing
// at the timeline's focus time (or totals over the visible window).
// Base map: OpenStreetMap tiles when online; a plain grid otherwise.

import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { SitePositions, SiteState, SiteTotals } from './sites.ts';

export interface SiteMapCallbacks {
  /** Positions changed by placing, dragging, typing or removing. */
  onPositionsChange(positions: SitePositions): void;
}

const DEFAULT_VIEW: [L.LatLngExpression, number] = [[39.5, -98.35], 4];

export class SiteMap {
  private map: L.Map;
  private layer = L.layerGroup();
  private positions: SitePositions = {};
  private sites: string[] = [];
  private editing = false;
  private armed: string | null = null;
  private labels = true;
  private fitted = false;
  private cb: SiteMapCallbacks;
  private hint: HTMLElement;
  private editBox: HTMLElement;
  private lastDraw: (() => void) | null = null;

  constructor(el: HTMLElement, editBox: HTMLElement, hint: HTMLElement, cb: SiteMapCallbacks) {
    this.cb = cb;
    this.editBox = editBox;
    this.hint = hint;
    this.map = L.map(el, { zoomControl: true, attributionControl: true, preferCanvas: false }).setView(...DEFAULT_VIEW);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(this.map);
    this.layer.addTo(this.map);
    this.map.on('click', (e: L.LeafletMouseEvent) => this.onMapClick(e));
    new ResizeObserver(() => this.map.invalidateSize()).observe(el);
    this.editBox.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-arm]');
      if (!b) return;
      this.armed = this.armed === b.dataset.arm ? null : b.dataset.arm!;
      this.renderEditBox();
    });
  }

  setSites(sites: string[], positions: SitePositions): void {
    const firstPositions = !Object.keys(this.positions).length && Object.keys(positions).length > 0;
    this.sites = [...new Set([...sites, ...Object.keys(positions)])].sort();
    this.positions = { ...positions };
    if (firstPositions || !this.fitted) this.fit();
    this.renderEditBox();
    this.updateHint();
  }

  setLabels(on: boolean): void {
    this.labels = on;
    this.lastDraw?.();
  }

  setEditing(on: boolean): void {
    this.editing = on;
    this.armed = null;
    this.editBox.hidden = !on;
    this.map.getContainer().classList.toggle('placing', on);
    this.renderEditBox();
    this.updateHint();
    this.lastDraw?.();
  }

  fit(): void {
    const pts = Object.values(this.positions).map((p) => L.latLng(p.lat, p.lon));
    if (!pts.length) return;
    this.fitted = true;
    if (pts.length === 1) this.map.setView(pts[0], 11);
    else this.map.fitBounds(L.latLngBounds(pts), { padding: [30, 30], maxZoom: 13 });
  }

  invalidate(): void {
    this.map.invalidateSize();
  }

  /** Live view: what each Site is doing at one moment. */
  showStates(states: Map<string, SiteState>, qRange: [number, number]): void {
    this.lastDraw = () => this.drawStates(states, qRange);
    this.lastDraw();
  }

  /** Totals view: how often each Site was selected, heard, and transmitting. */
  showTotals(totals: Map<string, SiteTotals>): void {
    this.lastDraw = () => this.drawTotals(totals);
    this.lastDraw();
  }

  // ---- drawing ----

  private drawStates(states: Map<string, SiteState>, [qMin, qMax]: [number, number]): void {
    this.layer.clearLayers();
    for (const site of this.sites) {
      const pos = this.positions[site];
      if (!pos) continue;
      if (this.editing) {
        this.editMarker(site, pos);
        continue;
      }
      const st = states.get(site);
      let style: L.CircleMarkerOptions;
      let what: string;
      if (st?.selected) {
        style = { radius: 11, color: '#16181d', weight: 2, fillColor: '#16181d', fillOpacity: 0.4 + 0.6 * ((st.pct ?? 100) / 100) };
        what = '<b>Selected</b>';
      } else if (st?.heard) {
        const q = st.quality !== undefined ? (st.quality - qMin) / Math.max(1, qMax - qMin) : 0.5;
        style = { radius: 5 + 6 * q, color: '#6b7280', weight: 1, fillColor: '#9aa1ab', fillOpacity: 0.85 };
        what = 'Heard';
      } else {
        style = { radius: 4, color: '#9aa1ab', weight: 1.5, fillColor: '#ffffff', fillOpacity: 1 };
        what = st ? 'Not hearing' : 'Not on the shown channels';
      }
      if (st?.transmitting) {
        style.color = '#2f7de1';
        style.weight = 3;
      }
      const details = [
        `<b>${esc(site)}</b>`,
        what + (st?.transmitting ? ' · <span style="color:#2f7de1">Simulcast transmitting</span>' : ''),
        st?.quality !== undefined ? `Quality ${st.quality} · Voted ${st.pct}%` : '',
        st?.channels.length ? esc(st.channels.join(', ')) : '',
      ].filter(Boolean);
      this.circle(site, pos, style, details.join('<br>'), !!st?.selected);
    }
  }

  private drawTotals(totals: Map<string, SiteTotals>): void {
    this.layer.clearLayers();
    let maxHeard = 1;
    for (const t of totals.values()) maxHeard = Math.max(maxHeard, t.heard, t.selected);
    for (const site of this.sites) {
      const pos = this.positions[site];
      if (!pos) continue;
      if (this.editing) {
        this.editMarker(site, pos);
        continue;
      }
      const t = totals.get(site) ?? { selected: 0, heard: 0, transmitted: 0 };
      const share = t.heard ? t.selected / t.heard : 0;
      const style: L.CircleMarkerOptions = t.heard
        ? { radius: 4 + 14 * Math.sqrt(Math.max(t.heard, t.selected) / maxHeard), color: '#16181d', weight: 1, fillColor: '#16181d', fillOpacity: 0.15 + 0.75 * share }
        : { radius: 4, color: '#9aa1ab', weight: 1.5, fillColor: '#fff', fillOpacity: 1 };
      if (t.transmitted) {
        style.color = '#2f7de1';
        style.weight = 2.5;
      }
      const details = `<b>${esc(site)}</b><br>Selected in ${t.selected} call(s)<br>Heard ${t.heard}${t.transmitted ? `<br>Transmitted ${t.transmitted}` : ''}`;
      this.circle(site, pos, style, details, false);
    }
  }

  private circle(site: string, pos: { lat: number; lon: number }, style: L.CircleMarkerOptions, html: string, front: boolean): void {
    const m = L.circleMarker([pos.lat, pos.lon], style).bindTooltip(html, { direction: 'top', offset: [0, -8] });
    m.addTo(this.layer);
    if (front) m.bringToFront();
    if (this.labels) {
      L.marker([pos.lat, pos.lon], { icon: L.divIcon({ className: 'site-label', html: esc(site), iconSize: undefined, iconAnchor: [-10, 8] }), interactive: false }).addTo(this.layer);
    }
  }

  // ---- placing ----

  private editMarker(site: string, pos: { lat: number; lon: number }): void {
    const m = L.marker([pos.lat, pos.lon], {
      draggable: true,
      icon: L.divIcon({ className: 'site-pin', html: `<span></span><b>${esc(site)}</b>`, iconSize: [14, 14], iconAnchor: [7, 7] }),
    });
    m.on('dragend', () => {
      const ll = m.getLatLng();
      this.setPosition(site, ll.lat, ll.lng);
    });
    const form = document.createElement('div');
    form.className = 'pin-form';
    form.innerHTML = `<b>${esc(site)}</b>
      <label>Latitude <input data-f="lat" value="${pos.lat.toFixed(6)}"></label>
      <label>Longitude <input data-f="lon" value="${pos.lon.toFixed(6)}"></label>
      <div><button data-f="save" class="primary">Set</button> <button data-f="remove" class="danger">Remove</button></div>`;
    form.addEventListener('click', (e) => {
      const f = (e.target as HTMLElement).dataset.f;
      if (f === 'save') {
        const lat = parseFloat((form.querySelector('[data-f=lat]') as HTMLInputElement).value);
        const lon = parseFloat((form.querySelector('[data-f=lon]') as HTMLInputElement).value);
        if (isFinite(lat) && isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
          this.map.closePopup();
          this.setPosition(site, lat, lon);
        }
      } else if (f === 'remove') {
        this.map.closePopup();
        const next = { ...this.positions };
        delete next[site];
        this.commit(next);
      }
    });
    m.bindPopup(form);
    m.addTo(this.layer);
  }

  private onMapClick(e: L.LeafletMouseEvent): void {
    if (!this.editing || !this.armed) return;
    const site = this.armed;
    this.armed = this.nextUnplaced(site);
    this.setPosition(site, e.latlng.lat, e.latlng.lng);
  }

  private nextUnplaced(after: string): string | null {
    const un = this.sites.filter((s) => !this.positions[s] && s !== after);
    return un.find((s) => s > after) ?? un[0] ?? null;
  }

  private setPosition(site: string, lat: number, lon: number): void {
    this.commit({ ...this.positions, [site]: { lat: +lat.toFixed(6), lon: +lon.toFixed(6) } });
  }

  private commit(next: SitePositions): void {
    this.positions = next;
    this.renderEditBox();
    this.updateHint();
    this.lastDraw?.();
    this.cb.onPositionsChange(next);
  }

  private renderEditBox(): void {
    if (!this.editing) return;
    const un = this.sites.filter((s) => !this.positions[s]);
    const placed = this.sites.length - un.length;
    this.editBox.innerHTML =
      `<div class="hint">${placed} of ${this.sites.length} Sites placed. ${
        this.armed ? `Click the map to place <b>${esc(this.armed)}</b>.` : un.length ? 'Pick a Site, then click the map where it is.' : 'All Sites placed.'
      } Drag a pin to move it; click it to type coordinates or remove it.</div>` +
      (un.length ? `<div class="unplaced">${un.map((s) => `<button type="button" data-arm="${esc(s)}" class="${s === this.armed ? 'on' : ''}">${esc(s)}</button>`).join('')}</div>` : '');
  }

  private updateHint(): void {
    const none = !Object.keys(this.positions).length;
    this.hint.hidden = !none || this.editing;
  }
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
