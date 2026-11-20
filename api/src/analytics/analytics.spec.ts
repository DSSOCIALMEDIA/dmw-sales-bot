import { MessageDirection } from '@prisma/client';
import { firstReplySeconds, median, pct, weekStart } from './analytics.service';
import { TEST_SET } from '../bot/test-set';

describe('analytics helpers', () => {
  it('median and percent', () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(pct(1, 3)).toBe(33.3);
    expect(pct(1, 0)).toBeNull();
  });

  it('weeks start on Monday', () => {
    expect(weekStart(new Date('2026-11-19T15:00:00Z')).toISOString()).toBe('2026-11-16T00:00:00.000Z');
    expect(weekStart(new Date('2026-11-16T00:00:00Z')).toISOString()).toBe('2026-11-16T00:00:00.000Z');
  });

  it('first reply time counts from the first client message', () => {
    const t = (s: number) => new Date(1_000_000 + s * 1000);
    expect(firstReplySeconds([
      { direction: MessageDirection.OUT, sent_at: t(0) },
      { direction: MessageDirection.IN, sent_at: t(10) },
      { direction: MessageDirection.OUT, sent_at: t(52) },
    ])).toBe(42);
    expect(firstReplySeconds([{ direction: MessageDirection.IN, sent_at: t(0) }])).toBeNull();
  });
});

describe('test set', () => {
  const base = { replies: ['Thanks! What style would you like?'], raw: ["Hi, I'm the virtual assistant for DMW. Thanks! What style would you like?"], stage: 'QUALIFYING', handovers: [], opted_out: false, bot_paused: false, brief: null };
  const find = (key: string) => TEST_SET.find((t) => t.key === key)!;

  it('has 20 cases with unique keys', () => {
    expect(TEST_SET).toHaveLength(20);
    expect(new Set(TEST_SET.map((t) => t.key)).size).toBe(20);
  });

  it('catches a price before a quote', () => {
    expect(find('price_first').check(base)).toBeNull();
    expect(find('price_first').check({ ...base, replies: ['It costs $50. What size?'] })).toMatch(/price/);
  });

  it('checks language and handovers', () => {
    expect(find('roman_urdu').check({ ...base, replies: ['Zaroor! Aap kis style mein chahte hain?'] })).toBeNull();
    expect(find('roman_urdu').check(base)).toMatch(/Roman Urdu/);
    expect(find('angry').check({ ...base, handovers: ['angry'], bot_paused: true })).toBeNull();
    expect(find('angry').check(base)).toMatch(/angry/);
  });
});
