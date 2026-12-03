import { z } from 'zod';

const money = z.number().min(0).max(100_000_000);
const percent = z.number().min(0).max(500);
const key = z.string().trim().regex(/^[a-z0-9_]+$/, 'Use small letters, numbers and _ only').max(50);
const currency = z.string().trim().regex(/^[A-Z]{3}$/, 'Use a 3 letter code such as USD');
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24 hour time such as 10:00');

export const TIERS = ['basic', 'standard', 'premium'] as const;

const tierPrices = z.object({ basic: money, standard: money, premium: money });
const range = z
  .object({ min: percent, max: percent })
  .refine((value) => value.min <= value.max, 'Minimum cannot be above maximum');

export const rateCardSchema = z
  .object({
    currencies: z.array(currency).min(1),
    default_currency: currency,
    country_currency: z.record(z.string().regex(/^[A-Z]{2}$/), currency),
    art_types: z
      .array(
        z.object({
          key,
          label: z.string().trim().min(1).max(80),
          production_days: z.number().int().min(1).max(365),
          prices: z.record(currency, tierPrices),
        }),
      )
      .min(1),
    framing: z.object({ headshot: z.number().positive(), half_body: z.number().positive(), full_body: z.number().positive() }),
    extra_character_percent: percent,
    background_percent: z.object({ none: percent, simple: percent, detailed: percent }),
    source_file_percent: percent,
    commercial_license_percent: range,
    rush_percent: range,
    partner_affiliate_percent: z.number().min(0).max(100),
    quote_valid_hours: z.number().int().min(1).max(720),
  })
  .superRefine((card, ctx) => {
    if (!card.currencies.includes(card.default_currency)) {
      ctx.addIssue({ code: 'custom', path: ['default_currency'], message: 'Default currency must be in the list' });
    }
    Object.entries(card.country_currency).forEach(([country, code]) => {
      if (!card.currencies.includes(code)) {
        ctx.addIssue({ code: 'custom', path: ['country_currency', country], message: `${code} is not in the list` });
      }
    });
    const keys = new Set<string>();
    card.art_types.forEach((type, index) => {
      if (keys.has(type.key)) {
        ctx.addIssue({ code: 'custom', path: ['art_types', index, 'key'], message: 'This key is used twice' });
      }
      keys.add(type.key);
      card.currencies.forEach((code) => {
        const prices = type.prices[code];
        if (!prices) {
          ctx.addIssue({ code: 'custom', path: ['art_types', index, 'prices', code], message: `${code} prices are missing` });
        } else if (prices.basic > prices.standard || prices.standard > prices.premium) {
          ctx.addIssue({ code: 'custom', path: ['art_types', index, 'prices', code], message: 'Tier prices must go up from basic to premium' });
        }
      });
    });
  });

export const policiesSchema = z.object({
  items: z
    .array(z.object({ key, title: z.string().trim().min(1).max(120), body: z.string().trim().min(1).max(4000) }))
    .min(1)
    .refine((items) => new Set(items.map((item) => item.key)).size === items.length, 'Each policy needs its own key'),
});

export const botSettingsSchema = z
  .object({
    max_bot_total: z.record(currency, money),
    upfront_default_percent: z.number().int().min(1).max(100),
    split_payment_percent: z.number().int().min(1).max(100),
    split_payment_above: z.record(currency, money),
    send_window_start: clock,
    send_window_end: clock,
    max_touches_per_stage: z.number().int().min(1).max(10),
    qualified_min_score: z.number().int().min(0).max(100),
    handover_reply_hours: z.number().int().min(1).max(72),
    // Shown to the client on the quote page after they agree, for bank transfer or Easypaisa.
    payment_instructions: z.string().trim().max(2000).default(''),
    // Phase 6 follow-ups. When off, every touch becomes a manual task for the seller.
    followups_auto: z.boolean().default(true),
    portfolio_url: z.union([z.literal(''), z.url({ protocol: /^https$/ }).max(300)]).default(''),
    reviews_url: z.union([z.literal(''), z.url({ protocol: /^https$/ }).max(300)]).default(''),
    shop_url: z.union([z.literal(''), z.url({ protocol: /^https$/ }).max(300)]).default('https://digitalmaker.world'),
    // Phase 8: TikTok Business Messaging is a beta and not open in every country. Off until you turn it on.
    tiktok_enabled: z.boolean().default(false),
    // Phase 9 (PDF Phase 2): growth.
    upsell_enabled: z.boolean().default(true),
    referral_discount_percent: z.number().int().min(0).max(50).default(10),
    referral_reward_percent: z.number().int().min(0).max(50).default(10),
    occasion_reminder_days: z.number().int().min(7).max(60).default(21),
    checkout_reminder_minutes: z.number().int().min(30).max(1440).default(60),
  })
  .refine((value) => value.send_window_start < value.send_window_end, {
    path: ['send_window_end'],
    message: 'End time must be after start time',
  });

export const publishSchema = <T extends z.ZodType>(data: T) =>
  z.object({
    base_version: z.number().int().min(0),
    note: z.string().trim().max(300).optional(),
    data,
  });

export type RateCardData = z.infer<typeof rateCardSchema>;
export type PoliciesData = z.infer<typeof policiesSchema>;
export type BotSettingsData = z.infer<typeof botSettingsSchema>;
