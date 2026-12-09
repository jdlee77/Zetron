// Maps Transceivers ("CB-Blossom-Ch1") and console interfaces to the Voted
// Channel they belong to ("CB-Ch1-PD1"). The logs never state this directly
// for VF.log, so it is worked out from naming:
//   Voted Channel  = [<prefix>-]Ch<n>-<name>     e.g. CB-Ch1-PD1, Ch2-LAW2
//   Transceiver    = <site>-Ch<n>                e.g. CB-Blossom-Ch1, Bennett-Ch2
// A transceiver whose site starts with "<prefix>-" goes to the channel with
// that prefix and number; otherwise to the channel with no prefix and that number.

const CHANNEL = /^(?:([A-Za-z0-9]+)-)?Ch(\d+)-([A-Za-z0-9]+)$/;
const TRANSCEIVER = /^(.+)-Ch(\d+)$/;

export interface ChannelName {
  prefix: string;
  n: number;
}

export function parseChannelName(name: string): ChannelName | null {
  const m = CHANNEL.exec(name);
  return m ? { prefix: m[1] ?? '', n: +m[2] } : null;
}

export function isChannelName(name: string): boolean {
  return CHANNEL.test(name);
}

/** "CB-Blossom-Ch1" -> "CB-Blossom" */
export function siteOf(transceiver: string): string {
  const m = TRANSCEIVER.exec(transceiver);
  return m ? m[1] : transceiver;
}

export class ChannelResolver {
  private byKey = new Map<string, string>();
  private cache = new Map<string, string>();

  constructor(knownChannels: Iterable<string>) {
    for (const c of [...knownChannels].sort()) {
      const p = parseChannelName(c);
      if (!p) continue;
      const key = `${p.prefix}|${p.n}`;
      if (!this.byKey.has(key)) this.byKey.set(key, c);
    }
  }

  /** Voted Channel for a transceiver name such as "Bennett-Ch2". */
  forTransceiver(tcvr: string): string {
    const hit = this.cache.get(tcvr);
    if (hit) return hit;
    const m = TRANSCEIVER.exec(tcvr);
    let result: string;
    if (!m) {
      result = tcvr;
    } else {
      const site = m[1];
      const n = +m[2];
      const dash = site.indexOf('-');
      const prefix = dash > 0 ? site.slice(0, dash) : '';
      result =
        (prefix && this.byKey.get(`${prefix}|${n}`)) ||
        (prefix && this.hasPrefix(prefix) ? `${prefix}-Ch${n}` : '') ||
        this.byKey.get(`|${n}`) ||
        `Ch${n}`;
    }
    this.cache.set(tcvr, result);
    return result;
  }

  /** Voted Channel for a console interface "Ch3-NC911" (from "DFSI-Ch3-NC911"). */
  forConsole(iface: string): string {
    const p = parseChannelName(iface);
    if (!p) return iface;
    for (const c of this.byKey.values()) if (c === iface) return c;
    return this.byKey.get(`${p.prefix}|${p.n}`) ?? iface;
  }

  private hasPrefix(prefix: string): boolean {
    for (const k of this.byKey.keys()) if (k.startsWith(prefix + '|')) return true;
    return false;
  }
}
