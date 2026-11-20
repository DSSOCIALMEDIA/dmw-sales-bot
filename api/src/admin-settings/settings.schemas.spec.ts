import { botSettingsSchema, policiesSchema, rateCardSchema } from './settings.schemas';

const tier = { basic: 10, standard: 20, premium: 30 };
const card = () => ({
  currencies: ['USD', 'PKR'],
  default_currency: 'USD',
  country_currency: { PK: 'PKR' },
  art_types: [{ key: 'portrait', label: 'Portrait', production_days: 5, prices: { USD: { ...tier }, PKR: { ...tier } } }],
  framing: { headshot: 1, half_body: 1.4, full_body: 1.8 },
  extra_character_percent: 70,
  background_percent: { none: 0, simple: 15, detailed: 40 },
  source_file_percent: 20,
  commercial_license_percent: { min: 50, max: 100 },
  rush_percent: { min: 30, max: 50 },
  partner_affiliate_percent: 30,
  quote_valid_hours: 48,
});
const limits = () => ({
  max_bot_total: { USD: 500 },
  upfront_default_percent: 100,
  split_payment_percent: 50,
  split_payment_above: { USD: 300 },
  send_window_start: '10:00',
  send_window_end: '21:00',
  max_touches_per_stage: 5,
  qualified_min_score: 60,
  handover_reply_hours: 2,
});

describe('rate card rules', () => {
  it('accepts a complete card', () => {
    expect(rateCardSchema.safeParse(card()).success).toBe(true);
  });
  it('rejects an art type with a missing currency', () => {
    const value = card();
    delete (value.art_types[0].prices as Partial<typeof value.art_types[0]['prices']>).PKR;
    expect(rateCardSchema.safeParse(value).success).toBe(false);
  });
  it('rejects tier prices that go down', () => {
    const value = card();
    value.art_types[0].prices.USD.premium = 5;
    expect(rateCardSchema.safeParse(value).success).toBe(false);
  });
  it('rejects a range with min above max', () => {
    const value = card();
    value.rush_percent = { min: 60, max: 50 };
    expect(rateCardSchema.safeParse(value).success).toBe(false);
  });
  it('rejects a default currency outside the list', () => {
    expect(rateCardSchema.safeParse({ ...card(), default_currency: 'EUR' }).success).toBe(false);
  });
});

describe('policy rules', () => {
  it('rejects two policies with one key', () => {
    const item = { key: 'refunds', title: 'Refunds', body: 'Text' };
    expect(policiesSchema.safeParse({ items: [item, item] }).success).toBe(false);
  });
});

describe('bot limit rules', () => {
  it('accepts valid limits', () => {
    expect(botSettingsSchema.safeParse(limits()).success).toBe(true);
  });
  it('rejects a send window that ends before it starts', () => {
    expect(botSettingsSchema.safeParse({ ...limits(), send_window_end: '09:00' }).success).toBe(false);
  });
});
