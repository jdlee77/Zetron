import { describe, expect, it } from 'vitest';
import { channelMapAssignments, channelMapToCsv, parseChannelMap } from '../src/channelmap.ts';
import { buildModel } from '../src/model.ts';
import { LineParser, type LogEvent } from '../src/parse.ts';
import { BSC, VF } from './fixtures.ts';

describe('Channel Map', () => {
  it('reads CSV with a header, in any column order', () => {
    const { rows, errors } = parseChannelMap('Label,Voted Channel,Tx Enable,IP Address\nAlpha-Ch2,Ch2-LAW2,true,10.0.0.1\n');
    expect(errors).toEqual([]);
    expect(rows).toEqual([{ channel: 'Ch2-LAW2', label: 'Alpha-Ch2', ip: '10.0.0.1', txEnable: true }]);
  });

  it('reads a table pasted from the Receivers grid (tabs, no header, leading marker cell)', () => {
    const { rows, errors } = parseChannelMap('\tCh2-LAW2\tAlpha-Ch2\t10.0.0.1\tfalse\n\tCB-Ch2-PD2\tLK-Alpha-Ch2\t10.0.0.2\ttrue');
    expect(errors).toEqual([]);
    expect(rows.map((r) => `${r.label}>${r.channel}:${r.txEnable}`)).toEqual(['Alpha-Ch2>Ch2-LAW2:false', 'LK-Alpha-Ch2>CB-Ch2-PD2:true']);
  });

  it('rejects duplicates and incomplete rows', () => {
    expect(parseChannelMap('Ch2-LAW2,Alpha-Ch2\nCh3-FIRE,Alpha-Ch2').errors[0]).toMatch(/listed twice/);
    expect(parseChannelMap('Ch2-LAW2').errors[0]).toMatch(/needs a Voted Channel and a Label/);
    expect(parseChannelMap('Foo,Bar\nx,y').errors).toEqual([]);
    expect(parseChannelMap('Label,IP Address\nx,y').errors[0]).toMatch(/Header needs/);
  });

  it('round-trips through CSV', () => {
    const rows = [{ channel: 'Ch2-LAW2', label: 'Alpha-Ch2', ip: '10.0.0.1', txEnable: false }];
    expect(parseChannelMap(channelMapToCsv(rows)).rows).toEqual(rows);
  });

  it('overrides what the logs state and what names suggest', () => {
    const events: LogEvent[] = [];
    for (const [text, type] of [[BSC, 'BSC'], [VF, 'VF']] as const) {
      const p = new LineParser(type, 'S::N');
      for (const l of text.split('\n')) {
        const e = p.parse(l);
        if (e) events.push(e);
      }
    }
    // The logs bind LK-Alpha-Ch1 to LK-Ch1-PD1, and LK-Bravo-Ch4 matches nothing.
    const map = channelMapAssignments([
      { channel: 'Ch2-LAW2', label: 'LK-Bravo-Ch4' },
      { channel: 'LK-Ch9-Spare', label: 'LK-Alpha-Ch1' },
    ]);
    const m = buildModel(events, [], {}, map);
    expect(m.tcvrsByChannel.get('Ch2-LAW2')).toContain('LK-Bravo-Ch4');
    expect(m.tcvrsByChannel.get('LK-Ch9-Spare')).toEqual(['LK-Alpha-Ch1']);
    expect(m.channels.some((c) => c.startsWith('Unassigned'))).toBe(false);
  });
});
