import { rateCardSchema } from '../admin-settings/settings.schemas';
import { calculateQuote, currencyFor, formatMoney, QuoteError, QuoteInput, roundMoney } from './quote-math';

const tier = (basic: number, standard: number, premium: number) => ({ basic, standard, premium });
const card = rateCardSchema.parse({
  currencies: ['USD', 'PKR'],
  default_currency: 'USD',
  country_currency: { PK: 'PKR' },
  art_types: [{ key: 'portrait', label: 'Portrait', production_days: 5, prices: { USD: tier(40, 70, 120), PKR: tier(8000, 14000, 24000) } }],
  framing: { headshot: 1, half_body: 1.4, full_body: 1.8 },
  extra_character_percent: 70,
  background_percent: { none: 0, simple: 15, detailed: 40 },
  source_file_percent: 20,
  commercial_license_percent: { min: 50, max: 100 },
  rush_percent: { min: 30, max: 50 },
  partner_affiliate_percent: 30,
  quote_valid_hours: 48,
});

const plain: QuoteInput = {
  art_type: 'portrait', tier: 'standard', currency: 'USD', framing: 'headshot', extra_characters: 0, background: 'none',
  source_file: false, commercial_percent: 0, rush_percent: 0, partner_percent: 0, upfront_percent: 100,
};
const line = (result: ReturnType<typeof calculateQuote>, key: string) => result.lines.find((item) => item.key === key)?.amount;

describe('quote math (PDF 8.5)', () => {
  it('base price only for a headshot with nothing added', () => {
    const q = calculateQuote(card, plain);
    expect(q.lines).toEqual([{ key: 'base', label: 'Portrait, Standard', amount: 70 }]);
    expect(q.total).toBe(70);
    expect(q.upfront_amount).toBe(70);
    expect(q.production_days).toBe(5);
  });

  it('framing multiplies the base', () => {
    expect(line(calculateQuote(card, { ...plain, framing: 'half_body' }), 'framing')).toBe(28);
    expect(calculateQuote(card, { ...plain, framing: 'full_body' }).total).toBe(126);
  });

  it('each extra character adds 70% of base, not of the framed price', () => {
    const q = calculateQuote(card, { ...plain, framing: 'half_body', extra_characters: 2 });
    expect(line(q, 'extra_characters')).toBe(98);
    expect(q.total).toBe(70 + 28 + 98);
  });

  it('background is a percent of the core (framed price plus extra characters)', () => {
    const q = calculateQuote(card, { ...plain, framing: 'half_body', extra_characters: 1, background: 'detailed' });
    expect(line(q, 'background')).toBe(58.8);
    expect(q.total).toBe(205.8);
    expect(line(calculateQuote(card, { ...plain, background: 'simple' }), 'background')).toBe(10.5);
    expect(line(calculateQuote(card, plain), 'background')).toBeUndefined();
  });

  it('source file, commercial license and rush are each a percent of the art total', () => {
    const q = calculateQuote(card, { ...plain, background: 'detailed', source_file: true, commercial_percent: 50, rush_percent: 30 });
    expect(line(q, 'source_file')).toBe(19.6);
    expect(line(q, 'commercial')).toBe(49);
    expect(line(q, 'rush')).toBe(29.4);
    expect(q.total).toBe(98 + 19.6 + 49 + 29.4);
  });

  it('partner price takes the percent off everything', () => {
    const q = calculateQuote(card, { ...plain, partner_percent: 30 });
    expect(line(q, 'partner')).toBe(-21);
    expect(q.total).toBe(49);
  });

  it('upfront amount follows the percent', () => {
    expect(calculateQuote(card, { ...plain, upfront_percent: 50 }).upfront_amount).toBe(35);
  });

  it('PKR has no cents and the total equals the sum of shown lines', () => {
    const q = calculateQuote(card, { ...plain, currency: 'PKR', framing: 'half_body', extra_characters: 1, background: 'simple', rush_percent: 33 });
    q.lines.forEach((item) => expect(Number.isInteger(item.amount)).toBe(true));
    expect(q.total).toBe(q.lines.reduce((sum, item) => sum + item.amount, 0));
  });

  it('refuses add-ons outside the rate card range and unknown items', () => {
    expect(() => calculateQuote(card, { ...plain, commercial_percent: 20 })).toThrow(QuoteError);
    expect(() => calculateQuote(card, { ...plain, rush_percent: 60 })).toThrow(QuoteError);
    expect(() => calculateQuote(card, { ...plain, art_type: 'mural' })).toThrow('Choose an art type');
    expect(() => calculateQuote(card, { ...plain, currency: 'EUR' })).toThrow(QuoteError);
    expect(() => calculateQuote(card, { ...plain, extra_characters: 1.5 })).toThrow(QuoteError);
  });

  it('picks currency by country and formats money', () => {
    expect(currencyFor(card, 'pk')).toBe('PKR');
    expect(currencyFor(card, 'GB')).toBe('USD');
    expect(currencyFor(card, null)).toBe('USD');
    expect(formatMoney(14000, 'PKR')).toBe('PKR 14,000');
    expect(formatMoney(70, 'USD')).toBe('USD 70.00');
    expect(roundMoney(10.005, 'USD')).toBe(10.01);
  });

  it('referral discount is a percent of the subtotal, next to a partner price', () => {
    const q = calculateQuote(card, { ...plain, referral_percent: 10 });
    expect(line(q, 'referral')).toBe(-7);
    expect(q.total).toBe(63);
    const both = calculateQuote(card, { ...plain, partner_percent: 30, referral_percent: 10 });
    expect(line(both, 'partner')).toBe(-21);
    expect(line(both, 'referral')).toBe(-7);
    expect(both.total).toBe(42);
  });

  it('refuses a referral discount above 50%', () => {
    expect(() => calculateQuote(card, { ...plain, referral_percent: 60 })).toThrow(QuoteError);
  });
});
