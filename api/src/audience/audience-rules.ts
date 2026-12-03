import { createHash } from 'crypto';

/**
 * Phase 14: lists of interested people. Pure helpers, no database here.
 * Meta customer lists match people by email and phone. Meta asks for SHA-256 hashes of
 * normalised values, so the file can be uploaded without sending plain contact details.
 */

export const GROUPS = ['all', 'buyers', 'interested', 'not_bought', 'cold'] as const;
export type AudienceGroup = (typeof GROUPS)[number];
export const CONTACTS = ['any', 'phone', 'email', 'phone_or_email'] as const;
export type ContactNeed = (typeof CONTACTS)[number];

export interface AudienceFilters {
  brand_id: string | null;
  group: AudienceGroup;
  channels: string[];
  countries: string[];
  interest: string | null;
  campaign_id: string | null;
  /** Wrote to us in the last N days. Null: any time. */
  active_days: number | null;
  contact: ContactNeed;
}

export const EMPTY_FILTERS: AudienceFilters = {
  brand_id: null,
  group: 'all',
  channels: [],
  countries: [],
  interest: null,
  campaign_id: null,
  active_days: null,
  contact: 'any',
};

export const BUYER_STAGES = ['BOOKED', 'IN_PRODUCTION', 'QC', 'DELIVERED'];
export const INTERESTED_STAGES = ['QUALIFYING', 'ANALYSING', 'QUOTED', 'AWAITING_PAYMENT', 'HANDOVER', 'NURTURE'];
export const COD_BOUGHT = ['PLACED', 'CONFIRMED', 'SHIPPED', 'DELIVERED'];

const sha = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

export function normEmail(value: string | null | undefined): string | null {
  const email = (value ?? '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(email) ? email : null;
}

/** Digits with the country code, no plus and no leading zeros, as Meta asks. */
export function normPhone(value: string | null | undefined): string | null {
  const digits = (value ?? '').replace(/\D/g, '').replace(/^0+/, '');
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

/** Lower case letters only (Meta: first name, last name and city). Other scripts are kept. */
export function normName(value: string | null | undefined): string | null {
  const name = (value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}\d]+/gu, '');
  return name || null;
}

export function splitName(full: string | null | undefined): { fn: string | null; ln: string | null } {
  const words = (full ?? '').trim().split(/\s+/).filter(Boolean);
  if (!words.length || /^(website visitor|unknown)/i.test(full ?? '')) return { fn: null, ln: null };
  return { fn: normName(words[0]), ln: words.length > 1 ? normName(words.slice(1).join(' ')) : null };
}

export interface PersonRow {
  name: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  country: string | null;
}

export interface MetaRow {
  email: string;
  phone: string;
  fn: string;
  ln: string;
  ct: string;
  country: string;
}

/** One line of a Meta customer list. Null when the person has no email and no phone. */
export function metaRow(person: PersonRow, hashed: boolean): MetaRow | null {
  const email = normEmail(person.email);
  const phone = normPhone(person.phone);
  if (!email && !phone) return null;
  const { fn, ln } = splitName(person.name);
  const ct = normName(person.city);
  const country = /^[a-z]{2}$/i.test(person.country ?? '') ? (person.country as string).toLowerCase() : null;
  const out = (value: string | null) => (value ? (hashed ? sha(value) : value) : '');
  return { email: out(email), phone: out(phone), fn: out(fn), ln: out(ln), ct: out(ct), country: out(country) };
}

/** Removes repeats: the same email or phone is one person. */
export function uniqueRows(rows: MetaRow[]): MetaRow[] {
  const seen = new Set<string>();
  const out: MetaRow[] = [];
  for (const row of rows) {
    const keys = [row.email && `e:${row.email}`, row.phone && `p:${row.phone}`].filter(Boolean) as string[];
    if (keys.some((key) => seen.has(key))) continue;
    keys.forEach((key) => seen.add(key));
    out.push(row);
  }
  return out;
}

/** A safe CSV cell: quotes when needed, and no spreadsheet formulas. */
export function cell(value: unknown): string {
  const text = String(value ?? '').replace(/\r?\n/g, ' ');
  // A phone such as +923001234567 is a plain number. Anything else starting like a formula is made text.
  const safe = /^[=@\t\r]|^[+-](?![\d\s]+$)/.test(text) ? `'${text}` : text;
  return /[",]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function csv(head: string[], rows: unknown[][]): string {
  return `${[head.join(','), ...rows.map((row) => row.map(cell).join(','))].join('\r\n')}\r\n`;
}

/** Keeps only known values, so saved filters never carry anything else. */
export function cleanFilters(input: Partial<AudienceFilters> | null | undefined): AudienceFilters {
  const value = input ?? {};
  const uuid = (id: unknown) => (typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) ? id : null);
  return {
    brand_id: uuid(value.brand_id),
    group: (GROUPS as readonly string[]).includes(value.group as string) ? (value.group as AudienceGroup) : 'all',
    channels: Array.isArray(value.channels) ? [...new Set(value.channels.filter((c): c is string => typeof c === 'string' && /^[A-Z_]{2,20}$/.test(c)))].slice(0, 10) : [],
    countries: Array.isArray(value.countries) ? [...new Set(value.countries.filter((c): c is string => typeof c === 'string').map((c) => c.trim().toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c)))].slice(0, 30) : [],
    interest: typeof value.interest === 'string' && value.interest.trim() ? value.interest.trim().slice(0, 60) : null,
    campaign_id: uuid(value.campaign_id),
    active_days: Number.isInteger(value.active_days) && (value.active_days as number) > 0 ? Math.min(value.active_days as number, 3650) : null,
    contact: (CONTACTS as readonly string[]).includes(value.contact as string) ? (value.contact as ContactNeed) : 'any',
  };
}
