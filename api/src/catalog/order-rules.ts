import { normalizePhone } from '../common/contact';

/**
 * Phase 13: cash on delivery orders. Pure helpers, no database here.
 * The AI only reads the chat. Every amount is worked out here from the catalog.
 */

export const COD_STATUSES = ['DRAFT', 'PLACED', 'CONFIRMED', 'SHIPPED', 'DELIVERED', 'CANCELLED'] as const;
export type CodStatus = (typeof COD_STATUSES)[number];

/** Where an order may go next. A draft is only placed by the client saying YES. */
export const NEXT_STATUS: Record<CodStatus, CodStatus[]> = {
  DRAFT: ['CANCELLED'],
  PLACED: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['SHIPPED', 'CANCELLED'],
  SHIPPED: ['DELIVERED', 'CANCELLED'],
  DELIVERED: [],
  CANCELLED: [],
};

export interface CatalogLine {
  code: string;
  name: string;
  price: number;
  options: string | null;
  in_stock: boolean;
  description?: string | null;
}

export interface DeliveryRule {
  currency: string;
  delivery_fee: number;
  free_delivery_over: number | null;
}

export interface OrderRequest {
  items: { code: string; quantity: number; option: string | null }[];
  name: string | null;
  phone: string | null;
  city: string | null;
  address: string | null;
  notes: string | null;
}

export interface OrderItem {
  code: string;
  name: string;
  option: string | null;
  quantity: number;
  price: number;
  line_total: number;
}

export interface BuiltOrder {
  items: OrderItem[];
  subtotal: number;
  delivery_fee: number;
  total: number;
  currency: string;
  customer_name: string;
  phone: string;
  city: string;
  address: string;
  notes: string | null;
}

export type MissingField = 'product' | 'name' | 'phone' | 'city' | 'address';

const round = (value: number) => Math.round(value * 100) / 100;

/** Checks what the client gave and works out the totals. Unknown or sold out products are left out. */
export function buildOrder(
  request: OrderRequest,
  catalog: CatalogLine[],
  delivery: DeliveryRule,
  country = 'PK',
): { ok: true; order: BuiltOrder; sold_out: string[] } | { ok: false; missing: MissingField[]; sold_out: string[] } {
  const byCode = new Map(catalog.map((line) => [line.code.toUpperCase(), line]));
  const items: OrderItem[] = [];
  const soldOut: string[] = [];
  for (const wanted of request.items ?? []) {
    const line = byCode.get(String(wanted.code ?? '').trim().toUpperCase());
    if (!line) continue;
    if (!line.in_stock) {
      soldOut.push(line.name);
      continue;
    }
    const quantity = Math.min(50, Math.max(1, Math.round(Number(wanted.quantity) || 1)));
    const option = wanted.option?.trim().slice(0, 80) || null;
    const same = items.find((item) => item.code === line.code && item.option === option);
    if (same) {
      same.quantity = Math.min(50, same.quantity + quantity);
      same.line_total = round(same.quantity * same.price);
    } else {
      items.push({ code: line.code, name: line.name, option, quantity, price: line.price, line_total: round(quantity * line.price) });
    }
  }
  const name = request.name?.trim().slice(0, 80) ?? '';
  const phone = normalizePhone(request.phone, country);
  const city = request.city?.trim().slice(0, 60) ?? '';
  const address = request.address?.trim().slice(0, 300) ?? '';
  const missing: MissingField[] = [];
  if (!items.length) missing.push('product');
  if (name.length < 2) missing.push('name');
  if (!phone) missing.push('phone');
  if (city.length < 2) missing.push('city');
  if (address.length < 5) missing.push('address');
  if (missing.length) return { ok: false, missing, sold_out: soldOut };
  const subtotal = round(items.reduce((sum, item) => sum + item.line_total, 0));
  const free = delivery.free_delivery_over !== null && delivery.free_delivery_over > 0 && subtotal >= delivery.free_delivery_over;
  const fee = free ? 0 : round(Math.max(0, delivery.delivery_fee));
  return {
    ok: true,
    sold_out: soldOut,
    order: {
      items,
      subtotal,
      delivery_fee: fee,
      total: round(subtotal + fee),
      currency: delivery.currency,
      customer_name: name,
      phone: phone as string,
      city,
      address,
      notes: request.notes?.trim().slice(0, 300) || null,
    },
  };
}

export function money(value: number, currency: string) {
  return `${currency} ${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

type Lang = 'en' | 'ur-Latn' | 'ur';
const lang = (language: string | null | undefined): Lang => (language === 'ur' || language === 'ur-Latn' ? language : 'en');

const WORDS: Record<Lang, Record<string, string>> = {
  en: {
    head: 'Your order:',
    delivery: 'Delivery',
    free: 'free',
    total: 'Total',
    cod: 'cash on delivery',
    name: 'Name',
    phone: 'Phone',
    city: 'City',
    address: 'Address',
    ask: 'Reply YES to place the order, or tell me what to change.',
    placed: 'Thank you! Your order #{number} is placed. Our team will call you on +{phone} to confirm it before sending. You pay {total} in cash on delivery.',
    cancelled: 'No problem, I have cancelled this order. Tell me if you want anything else.',
    missing: 'To place your order, please send {fields}.',
    sold_out: 'Sorry, {names} is sold out right now.',
    and: 'and',
  },
  'ur-Latn': {
    head: 'Aap ka order:',
    delivery: 'Delivery',
    free: 'free',
    total: 'Total',
    cod: 'cash on delivery',
    name: 'Naam',
    phone: 'Phone',
    city: 'Shehar',
    address: 'Pata',
    ask: 'Order place karne ke liye YES likhein, ya batayein kya badalna hai.',
    placed: 'Shukriya! Aap ka order #{number} place ho gaya hai. Hamari team bhejne se pehle +{phone} par call kar ke confirm karegi. Aap {total} delivery par cash denge.',
    cancelled: 'Koi baat nahi, yeh order cancel kar diya hai. Kuch aur chahiye to batayein.',
    missing: 'Order ke liye yeh bhej dein: {fields}.',
    sold_out: 'Maazrat, {names} abhi stock mein nahi hai.',
    and: 'aur',
  },
  ur: {
    head: 'آپ کا آرڈر:',
    delivery: 'ڈیلیوری',
    free: 'مفت',
    total: 'کل',
    cod: 'کیش آن ڈیلیوری',
    name: 'نام',
    phone: 'فون',
    city: 'شہر',
    address: 'پتہ',
    ask: 'آرڈر کرنے کے لیے YES لکھیں، یا بتائیں کیا بدلنا ہے۔',
    placed: 'شکریہ! آپ کا آرڈر #{number} لگ گیا ہے۔ ہماری ٹیم بھیجنے سے پہلے +{phone} پر کال کر کے تصدیق کرے گی۔ آپ {total} ڈیلیوری پر نقد ادا کریں گے۔',
    cancelled: 'کوئی بات نہیں، یہ آرڈر منسوخ کر دیا ہے۔ کچھ اور چاہیے تو بتائیں۔',
    missing: 'آرڈر کے لیے یہ بھیج دیں: {fields}۔',
    sold_out: 'معذرت، {names} ابھی سٹاک میں نہیں ہے۔',
    and: 'اور',
  },
};

const FIELD_WORDS: Record<Lang, Record<MissingField, string>> = {
  en: { product: 'which product you want', name: 'your full name', phone: 'your phone number', city: 'your city', address: 'your full delivery address' },
  'ur-Latn': { product: 'kaunsa product chahiye', name: 'poora naam', phone: 'phone number', city: 'shehar', address: 'delivery ka poora pata' },
  ur: { product: 'کون سی چیز چاہیے', name: 'پورا نام', phone: 'فون نمبر', city: 'شہر', address: 'ڈیلیوری کا پورا پتہ' },
};

const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (match, key: string) => String(values[key] ?? match));

function list(parts: string[], language: Lang) {
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} ${WORDS[language].and} ${parts.at(-1)}`;
}

/** The summary the client checks before saying YES. */
export function orderSummary(order: BuiltOrder, language: string | null | undefined): string {
  const l = lang(language);
  const w = WORDS[l];
  const lines = [w.head];
  for (const item of order.items) lines.push(`- ${item.quantity} x ${item.name}${item.option ? ` (${item.option})` : ''}: ${money(item.line_total, order.currency)}`);
  lines.push(`${w.delivery}: ${order.delivery_fee ? money(order.delivery_fee, order.currency) : w.free}`);
  lines.push(`${w.total}: ${money(order.total, order.currency)}, ${w.cod}`);
  lines.push(`${w.name}: ${order.customer_name}. ${w.phone}: +${order.phone}. ${w.city}: ${order.city}.`);
  lines.push(`${w.address}: ${order.address}`);
  lines.push(w.ask);
  return lines.join('\n');
}

export function orderText(key: 'placed' | 'cancelled', language: string | null | undefined, values: Record<string, string | number> = {}) {
  return fill(WORDS[lang(language)][key], values);
}

export function missingText(missing: MissingField[], soldOut: string[], language: string | null | undefined) {
  const l = lang(language);
  const parts: string[] = [];
  if (soldOut.length) parts.push(fill(WORDS[l].sold_out, { names: list(soldOut, l) }));
  if (missing.length) parts.push(fill(WORDS[l].missing, { fields: list(missing.map((field) => FIELD_WORDS[l][field]), l) }));
  return parts.join(' ');
}

/** A short clear yes from the client, to place a draft order. */
export function isYes(text: string | null | undefined): boolean {
  const value = (text ?? '').trim().toLowerCase();
  if (!value || value.length > 40) return false;
  if (/\b(no|nahi|nahin|cancel|mat|ruk|wait)\b|نہیں|رہنے/.test(value)) return false;
  const words = value.replace(/[.!,]+/g, ' ').split(/\s+/).filter(Boolean);
  const YES = new Set(['yes', 'yess', 'y', 'yup', 'yeah', 'haan', 'han', 'ha', 'haa', 'ji', 'jee', 'g', 'ok', 'okay', 'confirm', 'confirmed', 'done', 'theek', 'thik', 'sahi', 'ہاں', 'جی', 'ٹھیک']);
  const FILL = new Set(['please', 'plz', 'pls', 'hai', 'he', 'karo', 'kardo', 'kar', 'do', 'den', 'dein', 'bhai', 'sir', 'it', 'order', 'place', 'ہے', 'کر', 'دیں']);
  return YES.has(words[0] ?? '') && words.every((word) => YES.has(word) || FILL.has(word));
}

/** The client wants to cancel the waiting order. */
export function isCancel(text: string | null | undefined): boolean {
  const value = (text ?? '').trim().toLowerCase();
  return value.length <= 60 && /\b(cancel|nahi chahiye|nahin chahiye|rehne do|rehnay do|mat bhejo)\b|منسوخ|نہیں چاہیے|رہنے دیں/.test(value);
}

/** The catalog block for the bot prompt. */
export function catalogPrompt(catalog: CatalogLine[], delivery: DeliveryRule): string {
  if (!catalog.length) return '';
  const lines = catalog.slice(0, 80).map((line) => {
    const parts = [`[${line.code}] ${line.name}: ${money(line.price, delivery.currency)}`];
    if (line.options) parts.push(`Options: ${line.options}`);
    if (line.description) parts.push(line.description.slice(0, 160));
    parts.push(line.in_stock ? 'In stock' : 'SOLD OUT');
    return parts.join('. ');
  });
  const fee = delivery.delivery_fee > 0 ? money(delivery.delivery_fee, delivery.currency) : 'free';
  const free = delivery.free_delivery_over ? `, free when the order is ${money(delivery.free_delivery_over, delivery.currency)} or more` : '';
  return [
    '',
    '',
    'CATALOG (only these products and prices)',
    ...lines,
    `Delivery: ${fee}${free}. Payment: cash on delivery.`,
    'To show a product picture, put its code in square brackets at the end of the reply, such as [P1]. At most 3 codes.',
    'When the client wants to order, collect the product, quantity, option, full name, phone number, city and full address. Then set next_stage to "Analysing". The system sends the order summary with the total. Do not write the total yourself.',
  ].join('\n');
}

/** Codes such as [P1] in a reply: the pictures to send. Returns the reply without them. */
export function pictureCodes(reply: string): { text: string; codes: string[] } {
  const codes = [...new Set([...reply.matchAll(/\[(P\d{1,4})\]/gi)].map((match) => match[1].toUpperCase()))].slice(0, 3);
  return { text: reply.replace(/\s*\[(P\d{1,4})\]/gi, '').trim(), codes };
}

export function nextCode(codes: string[]): string {
  const max = codes.reduce((top, code) => Math.max(top, Number(/^P(\d+)$/i.exec(code)?.[1] ?? 0)), 0);
  return `P${max + 1}`;
}

/** What the order reader returns. */
export const ORDER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['items', 'name', 'phone', 'city', 'address', 'notes'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['code', 'quantity', 'option'],
        properties: { code: { type: 'string' }, quantity: { type: 'integer' }, option: { type: ['string', 'null'] } },
      },
    },
    name: { type: ['string', 'null'] },
    phone: { type: ['string', 'null'] },
    city: { type: ['string', 'null'] },
    address: { type: ['string', 'null'] },
    notes: { type: ['string', 'null'] },
  },
};

export function orderReaderPrompt(catalog: CatalogLine[], currency: string): string {
  return [
    'Read the chat and fill the order the client wants to place now. Use only what the client wrote.',
    'items: catalog codes with quantity (whole number, at least 1) and option (size or colour) when said.',
    'Use null for anything the client did not give. Never invent a name, phone, city or address.',
    'If the client changed their mind, use the latest answer.',
    '',
    'CATALOG',
    ...catalog.slice(0, 80).map((line) => `[${line.code}] ${line.name} (${money(line.price, currency)})${line.options ? `, options: ${line.options}` : ''}`),
  ].join('\n');
}
