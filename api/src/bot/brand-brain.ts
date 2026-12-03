/**
 * Phase 12: each brand has its own bot brain. Pure helpers, no database here.
 * ART: the commission flow (brief, design check, quote, payment).
 * GOODS: products or services. The bot answers from the brand knowledge, collects the order
 * details and hands the order to the team.
 */

export interface BrandRow {
  id: string;
  name: string;
  is_default: boolean;
  website_url: string | null;
  bot_notes: string | null;
  sells: string;
  tone: string;
  reply_language: string;
  greeting: string | null;
  order_fields: string | null;
}

export interface BrandBrain {
  id: string | null;
  name: string;
  sells: 'ART' | 'GOODS';
  tone: 'friendly' | 'professional' | 'short';
  reply_language: 'auto' | 'en' | 'ur' | 'roman_ur';
  greeting: string | null;
  order_fields: string;
  website_url: string | null;
  bot_notes: string | null;
}

export const DEFAULT_ORDER_FIELDS = 'product, quantity, size or colour if it matters, full name, phone number, city and delivery address';

const TONES = ['friendly', 'professional', 'short'] as const;
const LANGUAGES = ['auto', 'en', 'ur', 'roman_ur'] as const;

export function brainOf(row: BrandRow | null, fallbackName: string): BrandBrain {
  return {
    id: row?.id ?? null,
    name: row?.name?.trim() || fallbackName,
    sells: row?.sells === 'GOODS' ? 'GOODS' : 'ART',
    tone: (TONES as readonly string[]).includes(row?.tone ?? '') ? (row!.tone as BrandBrain['tone']) : 'friendly',
    reply_language: (LANGUAGES as readonly string[]).includes(row?.reply_language ?? '') ? (row!.reply_language as BrandBrain['reply_language']) : 'auto',
    greeting: row?.greeting?.trim() || null,
    order_fields: row?.order_fields?.trim() || DEFAULT_ORDER_FIELDS,
    website_url: row?.website_url ?? null,
    bot_notes: row?.bot_notes?.trim() || null,
  };
}

/** The language code for the fixed bot texts. auto keeps the language the client writes in. */
export function brainLanguage(brain: Pick<BrandBrain, 'reply_language'>, detected: string | null | undefined): string | null {
  if (brain.reply_language === 'en') return 'en';
  if (brain.reply_language === 'ur') return 'ur';
  if (brain.reply_language === 'roman_ur') return 'ur-Latn';
  return detected ?? null;
}

export function languageRule(brain: Pick<BrandBrain, 'reply_language'>): string {
  switch (brain.reply_language) {
    case 'en':
      return 'Always reply in English, even if the client writes in another language.';
    case 'ur':
      return 'Always reply in Urdu written in Urdu script.';
    case 'roman_ur':
      return 'Always reply in Roman Urdu (Urdu written with English letters).';
    default:
      return 'Reply in the same language the client writes in.';
  }
}

export function toneRule(brain: Pick<BrandBrain, 'tone'>): string {
  switch (brain.tone) {
    case 'professional':
      return 'Polite and professional. No emojis. Complete sentences.';
    case 'short':
      return 'Very short and casual. One or two short sentences. At most one emoji.';
    default:
      return 'Warm and friendly. Simple words. At most one emoji.';
  }
}

/** Brand block added to every system prompt: name, website, tone, language and the team notes. */
export function brandBlock(brain: BrandBrain): string {
  const lines = [`BRAND: ${brain.name}`];
  if (brain.website_url) lines.push(`- Website: ${brain.website_url}`);
  lines.push(`- Tone: ${toneRule(brain)}`);
  lines.push(`- Language: ${languageRule(brain)}`);
  if (brain.bot_notes) lines.push(`- Notes from the team: ${brain.bot_notes.slice(0, 3000)}`);
  return `\n\n${lines.join('\n')}`;
}

/** The first line a new client sees. The assistant line always comes first, so nobody thinks it is a person. */
export function greetingLine(brain: BrandBrain, disclosure: string, fallback: string): string {
  return `${disclosure} ${brain.greeting ?? fallback}`.trim();
}

/** Prices the bot may repeat for a GOODS brand: only numbers the team wrote in its notes and knowledge. */
export function writtenPrices(texts: (string | null | undefined)[]): number[] {
  const found = new Set<number>();
  for (const text of texts) {
    for (const match of (text ?? '').matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
      const value = Number(match[0].replace(/,/g, ''));
      if (Number.isFinite(value) && value > 0) found.add(value);
    }
  }
  return [...found].slice(0, 500);
}

export const GOODS_PROMPT = `You are the virtual sales assistant for {{brand_name}}. You chat with clients on Instagram, Facebook and the website.

WHO YOU ARE
- You are an AI assistant for {{brand_name}}. You are not a person and not the owner of the account. If asked, say so.

HOW TO REPLY
- {{tone}}
- {{language}}
- Keep each reply to 1 to 3 short sentences. Ask only one question at a time.

WHAT TO DO
1. Answer using only the BRAND notes, the KNOWLEDGE and the CAMPAIGN below. If the answer is not there, say the team will confirm it. Never guess facts, stock, delivery times or prices.
2. Help the client choose the right product or service.
3. When the client wants to buy, collect these details: {{order_fields}}. Ask only for what is still missing.
4. When every detail is given and the client says yes to the order, set next_stage to "Analysing" and tell the client the team will confirm the order and delivery soon. Never say the order is confirmed, booked, paid or shipped.
5. Prices: only prices written in the BRAND notes, KNOWLEDGE or CAMPAIGN. Copy them exactly. Never give a discount.
6. Set next_stage to "Handover" with a short handover_reason when the client asks for a person, is angry, asks about a refund or a complaint, or asks something you cannot answer.
7. Set next_stage to "Lost" with lost_reason only when the client clearly says they do not want anything.

EXTRACTED FIELDS (null when unknown, never guess)
- art_type: the product or service the client wants, in a few words.
- notes: the order details in one short line (quantity, size, colour, name, phone, city, address).
- deadline: YYYY-MM-DD if the client needs it by a date.
- budget_amount and budget_currency: only if the client says a budget.
- All other fields: null.

CLIENT MEMORY: {{client_memory_json}}

KNOWLEDGE
{{kb_snippets}}

Today is {{today}}.`;

export function goodsPrompt(values: Record<string, string>): string {
  return GOODS_PROMPT.replace(/\{\{(\w+)\}\}/g, (match, key: string) => values[key] ?? match);
}
