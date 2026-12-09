// A System's Channel Map: its receiver configuration (Voted Channel, Label,
// IP Address, Tx Enable), as shown in the system's Receivers table. When
// present it decides which Voted Channel each Transceiver belongs to.

export interface ChannelMapRow {
  /** Voted Channel identifier, e.g. "CB-Ch1-PD1". */
  channel: string;
  /** Transceiver label, e.g. "CB-Blossom-Ch1". */
  label: string;
  ip?: string;
  txEnable?: boolean;
}

export interface ParsedChannelMap {
  rows: ChannelMapRow[];
  errors: string[];
}

const HEADER = /voted\s*channel|label|ip\s*address|tx\s*enable/i;

function splitLine(line: string): string[] {
  if (line.includes('\t')) return line.split('\t').map((c) => c.trim());
  // CSV with optional quotes.
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',' || ch === ';') {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/**
 * Reads a Channel Map from CSV or tab-separated text (e.g. copied from the
 * Receivers table). Columns are found from a header row if there is one;
 * otherwise the order is Voted Channel, Label, IP Address, Tx Enable.
 */
export function parseChannelMap(text: string): ParsedChannelMap {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const errors: string[] = [];
  let col = { channel: 0, label: 1, ip: 2, tx: 3 };
  let start = 0;
  if (lines.length && HEADER.test(lines[0])) {
    const h = splitLine(lines[0]).map((c) => c.toLowerCase().replace(/\s+/g, ' '));
    const find = (re: RegExp, dflt: number) => {
      const i = h.findIndex((c) => re.test(c));
      return i >= 0 ? i : dflt;
    };
    col = { channel: find(/voted ?channel|^channel/, -1), label: find(/label|transceiver|receiver/, -1), ip: find(/ip/, -1), tx: find(/tx/, -1) };
    if (col.channel < 0 || col.label < 0) errors.push('Header needs "Voted Channel" and "Label" columns.');
    start = 1;
  }
  const rows: ChannelMapRow[] = [];
  const seen = new Map<string, number>();
  for (let i = start; i < lines.length && !errors.length; i++) {
    // Pasted grids can carry a leading row-marker cell; drop empty leading cells.
    let cells = splitLine(lines[i]);
    if (start === 0) while (cells.length > 2 && cells[0] === '') cells = cells.slice(1);
    const channel = cells[col.channel] ?? '';
    const label = cells[col.label] ?? '';
    if (!channel || !label) {
      errors.push(`Line ${i + 1}: needs a Voted Channel and a Label.`);
      continue;
    }
    const tx = col.tx >= 0 ? (cells[col.tx] ?? '').toLowerCase() : '';
    const row: ChannelMapRow = { channel, label };
    const ip = col.ip >= 0 ? cells[col.ip] : undefined;
    if (ip) row.ip = ip;
    if (tx) row.txEnable = tx === 'true' || tx === 'yes' || tx === '1';
    if (seen.has(label)) {
      errors.push(`Line ${i + 1}: ${label} is listed twice (also line ${seen.get(label)}).`);
      continue;
    }
    seen.set(label, i + 1);
    rows.push(row);
  }
  return { rows, errors };
}

export function channelMapToCsv(rows: ChannelMapRow[]): string {
  const cell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const lines = rows.map((r) => [r.channel, r.label, r.ip ?? '', r.txEnable === undefined ? '' : String(r.txEnable)].map(cell).join(','));
  return ['Voted Channel,Label,IP Address,Tx Enable', ...lines].join('\r\n') + '\r\n';
}

/** Label -> Voted Channel. */
export function channelMapAssignments(rows: ChannelMapRow[]): Record<string, string> {
  return Object.fromEntries(rows.map((r) => [r.label, r.channel]));
}
