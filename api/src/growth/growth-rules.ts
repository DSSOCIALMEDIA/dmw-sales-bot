/**
 * Phase 9 (PDF Phase 2): pure rules for growth features. Unit tested, no database.
 */
const DAY = 86_400_000;

/** A referral code in a client message, such as "DMW-3F9A1C" or "dmw 3f9a1c". */
export function parseReferralCode(text: string | null | undefined): string | null {
  const match = /\bDMW[-\s]?([0-9A-F]{6})\b/i.exec(text ?? '');
  return match ? `DMW-${match[1].toUpperCase()}` : null;
}

/** The lead id prefix a code stands for (see referralCode in followup-plan). */
export function codePrefix(code: string) {
  return code.replace(/^DMW-/, '').toLowerCase();
}

function isLeap(year: number) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** The date in one year, with 29 February moved to the 28th in other years. Noon UTC, so no time zone moves the day. */
function dateIn(year: number, month: number, day: number) {
  const d = month === 2 && day === 29 && !isLeap(year) ? 28 : day;
  return new Date(Date.UTC(year, month - 1, d, 12));
}

/** The next time this day comes round, today included. */
export function nextOccurrence(month: number, day: number, from: Date) {
  const today = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), 12);
  const thisYear = dateIn(from.getUTCFullYear(), month, day);
  return thisYear.getTime() >= today ? thisYear : dateIn(from.getUTCFullYear() + 1, month, day);
}

export function validDay(month: number, day: number) {
  if (!Number.isInteger(month) || !Number.isInteger(day) || month < 1 || month > 12 || day < 1) return false;
  return day <= [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

/**
 * Due when we are inside the reminder window before the next date, and this year's
 * reminder has not been sent yet.
 */
export function occasionDue(occasion: { month: number; day: number; last_reminded_at: Date | null }, now: Date, daysBefore: number) {
  const next = nextOccurrence(occasion.month, occasion.day, now);
  const opens = next.getTime() - daysBefore * DAY;
  const sentForThisOne = Boolean(occasion.last_reminded_at && occasion.last_reminded_at.getTime() >= opens - 30 * DAY);
  return { due: now.getTime() >= opens && !sentForThisOne, date: next };
}

/** Only days that come back every year on the same date. Eid and other moon dates move, so they are left out. */
const YEARLY = /(birthday|b-?day|anniversary|wedding|valentine|mother'?s day|father'?s day|christmas|graduation|salgirah|saalgirah|janamdin|shaadi)/i;

export function occasionFromBrief(occasion: string | null | undefined, recipient: string | null | undefined, deadline: Date | null | undefined) {
  const text = occasion?.trim();
  if (!text || !deadline || !YEARLY.test(text)) return null;
  const label = recipient?.trim() ? `${text} (${recipient.trim()})` : text;
  return { label: label.slice(0, 120), month: deadline.getUTCMonth() + 1, day: deadline.getUTCDate() };
}

/** A Shopify product handle from a product link, an admin link or the handle itself. */
export function handleFromInput(input: string) {
  const text = input.trim();
  const fromUrl = /\/products\/([a-z0-9][a-z0-9-]*)/i.exec(text);
  if (fromUrl) return fromUrl[1].toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,254}$/i.test(text) ? text.toLowerCase() : null;
}

export function numericId(gid: string) {
  return /(\d+)$/.exec(gid)?.[1] ?? null;
}

/**
 * Shopify cart permalink: opens checkout with this product. The attributes travel to the order,
 * so the team knows which artwork to print and we can count the sale.
 */
export function cartPermalink(shopDomain: string, variantGid: string, attributes: Record<string, string>) {
  const id = numericId(variantGid);
  const domain = shopDomain.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!id || !domain) return null;
  const query = Object.entries(attributes)
    .map(([key, value]) => `attributes[${encodeURIComponent(key)}]=${encodeURIComponent(value)}`)
    .join('&');
  return `https://${domain}/cart/${id}:1${query ? `?${query}` : ''}`;
}

export function digits(phone: string | null | undefined) {
  return (phone ?? '').replace(/\D/g, '');
}

/** Same phone when the last 10 digits match (country codes are written in many ways). */
export function samePhone(a: string | null | undefined, b: string | null | undefined) {
  const x = digits(a);
  const y = digits(b);
  return x.length >= 7 && y.length >= 7 && x.slice(-10) === y.slice(-10);
}

export function itemsText(items: { title?: string; quantity?: number }[] | undefined) {
  return (items ?? [])
    .filter((item) => item.title)
    .slice(0, 3)
    .map((item) => (item.quantity && item.quantity > 1 ? `${item.quantity} x ${item.title}` : String(item.title)))
    .join(', ')
    .slice(0, 300);
}

export interface PrintArea {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function cleanArea(value: unknown): PrintArea {
  const raw = (value ?? {}) as Partial<Record<keyof PrintArea, unknown>>;
  const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : fallback);
  const area = { x: num(raw.x, 30), y: num(raw.y, 25), w: num(raw.w, 40), h: num(raw.h, 40) };
  area.w = Math.max(1, Math.min(area.w, 100 - area.x));
  area.h = Math.max(1, Math.min(area.h, 100 - area.y));
  return area;
}
