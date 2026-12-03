import type { RateCardData } from '../admin-settings/settings.schemas';

export type Tier = 'basic' | 'standard' | 'premium';
export type Framing = 'headshot' | 'half_body' | 'full_body';
export type Background = 'none' | 'simple' | 'detailed';

export interface QuoteInput {
  art_type: string;
  tier: Tier;
  currency: string;
  framing: Framing;
  extra_characters: number;
  background: Background;
  source_file: boolean;
  /** 0, or a percent inside the rate card range. */
  commercial_percent: number;
  /** 0, or a percent inside the rate card range. */
  rush_percent: number;
  /** Partner clients get this percent off. 0 for everyone else. */
  partner_percent: number;
  /** Phase 9: referral discount for a referred friend, or the referrer's reward. 0 when none. */
  referral_percent?: number;
  upfront_percent: number;
}

export interface QuoteLine {
  key: string;
  label: string;
  amount: number;
}

export interface QuoteResult {
  currency: string;
  lines: QuoteLine[];
  total: number;
  upfront_percent: number;
  upfront_amount: number;
  production_days: number;
  art_label: string;
}

export class QuoteError extends Error {}

/** Currencies that are not shown with cents. */
const WHOLE_UNITS = new Set(['PKR', 'JPY', 'KRW', 'IDR', 'VND', 'CLP']);

export function roundMoney(amount: number, currency: string) {
  const factor = WHOLE_UNITS.has(currency) ? 1 : 100;
  return Math.round((amount + Number.EPSILON) * factor) / factor;
}

const FRAMING_LABEL: Record<Framing, string> = { headshot: 'Headshot', half_body: 'Half body', full_body: 'Full body' };
const TIER_LABEL: Record<Tier, string> = { basic: 'Basic', standard: 'Standard', premium: 'Premium' };

function inRange(value: number, range: { min: number; max: number }, name: string) {
  if (value === 0) return;
  if (value < range.min || value > range.max) {
    throw new QuoteError(`${name} must be 0, or between ${range.min}% and ${range.max}%.`);
  }
}

/**
 * PDF section 8.5. core = base x framing, plus extra characters at a percent of base each,
 * plus background on core. Add-ons (source file, commercial license, rush) are a percent of that total.
 * Every line is rounded, and the total is the sum of the shown lines, so the client can add them up.
 */
export function calculateQuote(card: RateCardData, input: QuoteInput): QuoteResult {
  const type = card.art_types.find((item) => item.key === input.art_type);
  if (!type) throw new QuoteError('Choose an art type from the rate card.');
  if (!card.currencies.includes(input.currency)) throw new QuoteError(`${input.currency} is not in the rate card.`);
  const prices = type.prices[input.currency];
  if (!prices) throw new QuoteError(`${type.label} has no ${input.currency} prices.`);
  if (!Number.isInteger(input.extra_characters) || input.extra_characters < 0 || input.extra_characters > 20) {
    throw new QuoteError('Extra characters must be a whole number from 0 to 20.');
  }
  inRange(input.commercial_percent, card.commercial_license_percent, 'Commercial license');
  inRange(input.rush_percent, card.rush_percent, 'Rush fee');
  if (input.partner_percent < 0 || input.partner_percent > 100) throw new QuoteError('Partner percent must be 0 to 100.');
  const referral = input.referral_percent ?? 0;
  if (referral < 0 || referral > 50) throw new QuoteError('Referral discount must be 0 to 50%.');
  if (input.upfront_percent < 1 || input.upfront_percent > 100) throw new QuoteError('Upfront must be 1% to 100%.');

  const c = input.currency;
  const r = (amount: number) => roundMoney(amount, c);
  const lines: QuoteLine[] = [];
  const base = prices[input.tier];
  lines.push({ key: 'base', label: `${type.label}, ${TIER_LABEL[input.tier]}`, amount: r(base) });

  const multiplier = card.framing[input.framing];
  const framed = base * multiplier;
  if (multiplier !== 1) {
    lines.push({ key: 'framing', label: `${FRAMING_LABEL[input.framing]} (x${multiplier})`, amount: r(framed - base) });
  }

  const extras = base * (card.extra_character_percent / 100) * input.extra_characters;
  if (input.extra_characters > 0) {
    lines.push({
      key: 'extra_characters',
      label: `${input.extra_characters} extra character${input.extra_characters > 1 ? 's' : ''} (+${card.extra_character_percent}% each)`,
      amount: r(extras),
    });
  }

  const core = framed + extras;
  const backgroundPercent = card.background_percent[input.background];
  if (backgroundPercent > 0) {
    lines.push({ key: 'background', label: `${input.background === 'simple' ? 'Simple' : 'Detailed'} background (+${backgroundPercent}%)`, amount: r(core * (backgroundPercent / 100)) });
  }
  const artTotal = core * (1 + backgroundPercent / 100);

  if (input.source_file) {
    lines.push({ key: 'source_file', label: `Source file (+${card.source_file_percent}%)`, amount: r(artTotal * (card.source_file_percent / 100)) });
  }
  if (input.commercial_percent > 0) {
    lines.push({ key: 'commercial', label: `Commercial license (+${input.commercial_percent}%)`, amount: r(artTotal * (input.commercial_percent / 100)) });
  }
  if (input.rush_percent > 0) {
    lines.push({ key: 'rush', label: `Rush delivery (+${input.rush_percent}%)`, amount: r(artTotal * (input.rush_percent / 100)) });
  }

  const subtotal = lines.reduce((sum, line) => sum + line.amount, 0);
  if (input.partner_percent > 0) {
    lines.push({ key: 'partner', label: `Partner price (-${input.partner_percent}%)`, amount: -r(subtotal * (input.partner_percent / 100)) });
  }
  // Both discounts are a percent of the same subtotal, so they never stack on each other.
  if (referral > 0) {
    lines.push({ key: 'referral', label: `Referral discount (-${referral}%)`, amount: -r(subtotal * (referral / 100)) });
  }

  const total = r(lines.reduce((sum, line) => sum + line.amount, 0));
  return {
    currency: c,
    lines,
    total,
    upfront_percent: input.upfront_percent,
    upfront_amount: r(total * (input.upfront_percent / 100)),
    production_days: type.production_days,
    art_label: type.label,
  };
}

/** Which currency a client pays in, from their country code. */
export function currencyFor(card: RateCardData, country: string | null | undefined) {
  return (country && card.country_currency[country.toUpperCase()]) || card.default_currency;
}

export function formatMoney(amount: number, currency: string) {
  const whole = WHOLE_UNITS.has(currency);
  return `${currency} ${amount.toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 })}`;
}
