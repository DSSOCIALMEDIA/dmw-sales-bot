import { isAgreement, replyProblem } from '../bot/bot-rules';
import { localDate, paymentChecks } from './quotes.service';

const expected = { amount: 14000, currency: 'PKR' };
const ok = (checks: ReturnType<typeof paymentChecks>, key: string) => checks.find((check) => check.key === key)?.ok;

describe('payment checks (PDF section 10)', () => {
  it('all green for a matching new screenshot paid today', () => {
    const checks = paymentChecks({ amount: 14000, currency: 'PKR', paid_on: '2026-11-19', reference: 'TX123' }, expected, '2026-11-19', { screenshot: false, reference: false });
    expect(checks.every((check) => check.ok)).toBe(true);
  });

  it('flags wrong amount, old date, missing reference and duplicates', () => {
    const checks = paymentChecks({ amount: 1400, currency: 'PKR', paid_on: '2026-11-10', reference: '' }, expected, '2026-11-19', { screenshot: true, reference: true });
    expect(ok(checks, 'amount')).toBe(false);
    expect(ok(checks, 'date')).toBe(false);
    expect(ok(checks, 'reference')).toBe(false);
    expect(ok(checks, 'screenshot')).toBe(false);
    expect(ok(checks, 'duplicate_reference')).toBe(false);
  });

  it('accepts a tiny difference but not another currency', () => {
    expect(ok(paymentChecks({ amount: 14050, currency: 'PKR', paid_on: null, reference: null }, expected, 'x', { screenshot: false, reference: false }), 'amount')).toBe(true);
    expect(ok(paymentChecks({ amount: 14000, currency: 'USD', paid_on: null, reference: null }, expected, 'x', { screenshot: false, reference: false }), 'amount')).toBe(false);
    expect(ok(paymentChecks({ amount: null, currency: null, paid_on: null, reference: null }, expected, 'x', { screenshot: false, reference: false }), 'amount')).toBe(false);
  });

  it('adds the look-alike hint only when it is switched on, and flags a match', () => {
    const base = { amount: 14000, currency: 'PKR', paid_on: '2026-11-19', reference: 'TX123' };
    const off = paymentChecks(base, expected, '2026-11-19', { screenshot: false, reference: false });
    expect(off.some((check) => check.key === 'similar_screenshot')).toBe(false);
    expect(ok(paymentChecks(base, expected, '2026-11-19', { screenshot: false, reference: false, similar: false }), 'similar_screenshot')).toBe(true);
    expect(ok(paymentChecks(base, expected, '2026-11-19', { screenshot: false, reference: false, similar: true }), 'similar_screenshot')).toBe(false);
  });

  it('uses the client time zone for today', () => {
    const lateEvening = new Date('2026-11-19T20:30:00Z');
    expect(localDate('Asia/Karachi', lateEvening)).toBe('2026-11-20');
    expect(localDate('America/New_York', lateEvening)).toBe('2026-11-19');
    expect(localDate('Not/AZone', lateEvening)).toBe('2026-11-20');
  });
});

describe('reply guard after a quote', () => {
  it('blocks any price before a quote', () => {
    expect(replyProblem('It costs PKR 14,000')).toMatch(/price/);
  });

  it('allows only the exact quote amounts', () => {
    expect(replyProblem('Your total is PKR 14,000 and you pay PKR 7,000 now.', [14000, 7000])).toBeNull();
    expect(replyProblem('For you, PKR 12,000.', [14000, 7000])).toMatch(/exact amounts/);
    expect(replyProblem('Only 13k rupees', [14000])).toMatch(/exact amounts/);
    expect(replyProblem('Total USD 98.00', [98])).toBeNull();
  });

  it('never lets the AI say payment is confirmed', () => {
    expect(replyProblem('Your payment is confirmed', [14000])).toMatch(/confirmed/);
  });
});

describe('agreement in chat', () => {
  it('understands AGREE in English and Roman Urdu only as a clear answer', () => {
    ['AGREE', 'agree', 'I agree', 'Agreed.', 'main agree karta hoon', 'منظور'].forEach((text) => expect(isAgreement(text)).toBe(true));
    ['I do not agree', 'agree?', 'I agree with the price but not the date'].forEach((text) => expect(isAgreement(text)).toBe(false));
  });
});
