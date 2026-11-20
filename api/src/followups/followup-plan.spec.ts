import { inWindow, intoWindow, planTouches, referralCode, safeZone, SEQUENCES, touchText } from './followup-plan';

const links = { portfolio: 'https://dmw.test/p', reviews: 'https://dmw.test/r', shop: 'https://dmw.test' };
const base = { timeZone: 'Asia/Karachi', start: '10:00', end: '21:00', maxTouches: 5, links };
// 2026-11-19 10:00 in Karachi.
const anchor = new Date('2026-11-19T05:00:00Z');

describe('follow-up plan (PDF section 11)', () => {
  it('greeting with no reply: 2 h, 24 h, 3 d, 7 d, then close at 14 d', () => {
    const plan = planTouches('NEW', anchor, base);
    expect(plan.map((t) => t.key)).toEqual(['start_button', 'best_pieces', 'review', 'slot_note', 'close']);
    expect(plan[0].scheduled_at.toISOString()).toBe('2026-11-19T07:00:00.000Z');
    expect(plan.at(-1)?.close).toBe(true);
    expect(plan.map((t) => t.touch_no)).toEqual([1, 2, 3, 4, 5]);
  });

  it('never more than the maximum touches, and the last kept one closes', () => {
    const plan = planTouches('QUALIFYING', anchor, { ...base, maxTouches: 3 });
    expect(plan.map((t) => t.key)).toEqual(['missing_question', 'need_to_price', 'close']);
    expect(plan[2].close).toBe(true);
    expect(planTouches('QUOTED', anchor, { ...base, maxTouches: 2, quoteValidUntil: null }).at(-1)?.key).toBe('close_offers');
  });

  it('price hold touch lands 4 hours before the quote expires', () => {
    const plan = planTouches('QUOTED', anchor, { ...base, quoteValidUntil: new Date(anchor.getTime() + 48 * 3600_000) });
    const hold = plan.find((t) => t.key === 'hold_ends');
    // Expires 2026-11-21 10:00 Karachi. 06:00 is at night, so it goes the evening before, still in the window.
    expect(hold && hold.scheduled_at.getTime() < anchor.getTime() + 48 * 3600_000).toBe(true);
    expect(hold && inWindow(hold.scheduled_at, 'Asia/Karachi')).toBe(true);
    const midday = planTouches('QUOTED', anchor, { ...base, quoteValidUntil: new Date('2026-11-21T11:00:00Z') }).find((t) => t.key === 'hold_ends');
    expect(midday?.scheduled_at.toISOString()).toBe('2026-11-21T07:00:00.000Z');
    expect(planTouches('QUOTED', anchor, { ...base, quoteValidUntil: null }).some((t) => t.key === 'hold_ends')).toBe(false);
  });

  it('only sends between 10:00 and 21:00 in the client time zone', () => {
    // 22:30 in Karachi moves to 10:00 next day.
    const late = new Date('2026-11-19T17:30:00Z');
    expect(intoWindow(late, 'Asia/Karachi').toISOString()).toBe('2026-11-20T05:00:00.000Z');
    // 08:00 in Karachi moves to 10:00 the same day.
    expect(intoWindow(new Date('2026-11-19T03:00:00Z'), 'Asia/Karachi').toISOString()).toBe('2026-11-19T05:00:00.000Z');
    expect(inWindow(new Date('2026-11-19T12:00:00Z'), 'Asia/Karachi')).toBe(true);
    expect(inWindow(new Date('2026-11-19T16:00:00Z'), 'America/New_York')).toBe(true);
    expect(inWindow(new Date('2026-11-19T04:00:00Z'), 'America/New_York')).toBe(false);
    for (const touch of planTouches('NEW', new Date('2026-11-19T18:00:00Z'), base)) {
      expect(inWindow(touch.scheduled_at, 'Asia/Karachi')).toBe(true);
    }
  });

  it('leaves out touches whose link is not set', () => {
    const plan = planTouches('NEW', anchor, { ...base, links: { shop: '' } });
    expect(plan.map((t) => t.key)).toEqual(['start_button', 'slot_note', 'close']);
    expect(planTouches('DELIVERED', anchor, { ...base, links: {} }).map((t) => t.key)).toEqual(['referral', 'repeat']);
  });

  it('every stage that closes has distinct touches, never the same one twice in a row', () => {
    for (const [stage, list] of Object.entries(SEQUENCES)) {
      list.forEach((touch, i) => expect(touch.key === list[i - 1]?.key).toBe(false));
      if (stage !== 'DELIVERED' && stage !== 'IN_PRODUCTION') expect(list.at(-1)?.close).toBe(true);
    }
  });

  it('fills texts, asks only the missing question and drops empty links', () => {
    expect(touchText('missing_question', 'ur-Latn', { missing_field: 'deadline' })).toBe('Aap ko yeh kis tareekh tak chahiye?');
    expect(touchText('need_to_price', 'en', { missing_field: 'style' })).toContain('Which style do you like');
    expect(touchText('close', 'en', { shop: '' })).toBe('I will close this chat for now so we do not disturb you. Whenever you want custom artwork, just message us here.');
    expect(touchText('pay_reminder', 'en', { upfront: 'PKR 14,000', link: 'https://x.test/pay/a' })).toContain('PKR 14,000');
    expect(touchText('start_button', 'ar', {})).toContain('Hi again');
  });

  it('time zone fallbacks and referral code', () => {
    expect(safeZone(null, 'GB')).toBe('Europe/London');
    expect(safeZone('Bad/Zone')).toBe('Asia/Karachi');
    expect(referralCode('a1b2c3d4-0000-0000-0000-000000000000')).toBe('DMW-A1B2C3');
  });
});
