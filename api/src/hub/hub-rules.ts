// Phase 18 and 19: Platform Hub, Listings and Client requests. Pure rules: no database, no network.
import { randomBytes } from 'crypto';
import { budgetOf, countriesIn, hasWord, unique } from '../prospects/prospect-rules';

export const ABILITIES = ['INBOX', 'REPLY', 'WATCH', 'PUBLISH', 'COMMENTS'] as const;
export type Ability = (typeof ABILITIES)[number];
export const MODES = ['AUTO', 'APPROVE', 'ASSIST', 'WATCH', 'OFF'] as const;
export type Mode = (typeof MODES)[number];
export const KINDS = ['TELEGRAM', 'EMAIL', 'FEED', 'MANUAL'] as const;
export type Kind = (typeof KINDS)[number];

/** How a platform can be attached here. "ready" ones can be added; the rest explain what is missing. */
export interface CatalogEntry {
  slug: string;
  title: string;
  icon: string;
  /** TELEGRAM, EMAIL, FEED or MANUAL. BUILTIN means it is set up on another page. */
  kind: Kind | 'BUILTIN' | 'WEBHOOK' | 'WATCHLIST' | 'UNAVAILABLE';
  abilities: Ability[];
  modes: Mode[];
  default_mode: Mode;
  /** One line shown on the card. */
  note: string;
  /** Where the person replies or posts by hand. */
  open_url?: string;
  /** For email presets: messages from these senders are read. */
  sender_filter?: string;
  /** Another page where this is set up. */
  page?: string;
  max_length: number;
}

const HAND: Mode[] = ['ASSIST', 'OFF'];

export const PLATFORM_CATALOG: CatalogEntry[] = [
  { slug: 'instagram', title: 'Instagram', icon: 'photo_camera', kind: 'BUILTIN', abilities: ['INBOX', 'REPLY', 'COMMENTS'], modes: ['AUTO'], default_mode: 'AUTO', note: 'Connected in Brands with the Connect with Instagram button.', page: '/brands', max_length: 1000 },
  { slug: 'facebook', title: 'Facebook Messenger', icon: 'forum', kind: 'BUILTIN', abilities: ['INBOX', 'REPLY', 'COMMENTS'], modes: ['AUTO'], default_mode: 'AUTO', note: 'Connected in Brands (Facebook Pages).', page: '/brands', max_length: 2000 },
  { slug: 'whatsapp', title: 'WhatsApp', icon: 'chat', kind: 'BUILTIN', abilities: ['INBOX', 'REPLY'], modes: ['AUTO'], default_mode: 'AUTO', note: 'Connected in Settings, Channels.', page: '/settings', max_length: 4096 },
  { slug: 'website', title: 'Website chat', icon: 'language', kind: 'BUILTIN', abilities: ['INBOX', 'REPLY'], modes: ['AUTO'], default_mode: 'AUTO', note: 'Every brand has its own chat link (Brands page).', page: '/brands', max_length: 4000 },
  { slug: 'telegram', title: 'Telegram', icon: 'send', kind: 'TELEGRAM', abilities: ['INBOX', 'REPLY', 'PUBLISH'], modes: ['AUTO', 'APPROVE', 'ASSIST', 'OFF'], default_mode: 'AUTO', note: 'Make a bot with @BotFather and paste its token. Bots may answer people who write first.', open_url: 'https://web.telegram.org/', max_length: 4096 },
  { slug: 'email', title: 'Email inbox', icon: 'mail', kind: 'EMAIL', abilities: ['INBOX'], modes: ['APPROVE', 'ASSIST', 'OFF'], default_mode: 'ASSIST', note: 'Any mailbox (Gmail with an app password, Outlook, Hostinger). The bot reads new mails and drafts the answer.', max_length: 5000 },
  { slug: 'fiverr', title: 'Fiverr', icon: 'work', kind: 'EMAIL', abilities: ['INBOX'], modes: HAND, default_mode: 'ASSIST', note: 'No open API. Fiverr emails you each new message: the bot reads it and drafts, you reply in Fiverr.', open_url: 'https://www.fiverr.com/inbox', sender_filter: 'fiverr.com', max_length: 2500 },
  { slug: 'behance', title: 'Behance', icon: 'palette', kind: 'EMAIL', abilities: ['INBOX'], modes: HAND, default_mode: 'ASSIST', note: 'No open messages API. The bot reads Behance message emails; you reply in Behance.', open_url: 'https://www.behance.net/messages', sender_filter: 'behance.net', max_length: 2000 },
  { slug: 'dribbble', title: 'Dribbble', icon: 'sports_basketball', kind: 'EMAIL', abilities: ['INBOX'], modes: HAND, default_mode: 'ASSIST', note: 'The bot reads Dribbble message emails; you reply in Dribbble.', open_url: 'https://dribbble.com/messages', sender_filter: 'dribbble.com', max_length: 2000 },
  { slug: 'etsy', title: 'Etsy', icon: 'storefront', kind: 'EMAIL', abilities: ['INBOX'], modes: HAND, default_mode: 'ASSIST', note: 'Etsy convo emails are read; you reply in Etsy. Listing upload needs an approved Etsy app (later).', open_url: 'https://www.etsy.com/messages', sender_filter: 'etsy.com', max_length: 2000 },
  { slug: 'upwork', title: 'Upwork messages', icon: 'handshake', kind: 'EMAIL', abilities: ['INBOX'], modes: HAND, default_mode: 'ASSIST', note: 'Upwork message emails are read; you reply in Upwork. Job feeds: use "RSS or job feed".', open_url: 'https://www.upwork.com/ab/messages/', sender_filter: 'upwork.com', max_length: 2000 },
  { slug: 'linkedin', title: 'LinkedIn (personal and DMs)', icon: 'badge', kind: 'MANUAL', abilities: ['INBOX'], modes: HAND, default_mode: 'ASSIST', note: 'LinkedIn forbids automation of personal messages and posts. Paste a message, the bot drafts, you send it in LinkedIn.', open_url: 'https://www.linkedin.com/messaging/', max_length: 3000 },
  { slug: 'linkedin-page', title: 'LinkedIn Company Page', icon: 'apartment', kind: 'UNAVAILABLE', abilities: ['PUBLISH', 'COMMENTS'], modes: ['APPROVE'], default_mode: 'APPROVE', note: 'Needs LinkedIn Community Management API approval for your app. Until then, listings are copied by hand.', open_url: 'https://www.linkedin.com/company/', max_length: 3000 },
  { slug: 'feed', title: 'RSS or job feed', icon: 'rss_feed', kind: 'FEED', abilities: ['WATCH'], modes: ['WATCH', 'OFF'], default_mode: 'WATCH', note: 'Any RSS or Atom feed (job boards, forums). Matching posts go to Client requests.', max_length: 0 },
  { slug: 'radar', title: 'Reddit, Bluesky, Tumblr', icon: 'person_search', kind: 'WATCHLIST', abilities: ['WATCH'], modes: ['WATCH'], default_mode: 'WATCH', note: 'Already watched by the request radar (phase 15).', page: '/interested-people', max_length: 0 },
  { slug: 'webhook', title: 'Other app by webhook', icon: 'webhook', kind: 'WEBHOOK', abilities: ['INBOX', 'REPLY'], modes: ['AUTO', 'ASSIST'], default_mode: 'AUTO', note: 'Zapier, Make, n8n, ManyChat or your own code (phase 16). Set up in Settings, Channels.', page: '/settings', max_length: 4000 },
  { slug: 'manual', title: 'Any other site (paste)', icon: 'content_paste', kind: 'MANUAL', abilities: ['INBOX'], modes: HAND, default_mode: 'ASSIST', note: 'Paste what a client wrote anywhere; the bot drafts the answer for you to send there.', max_length: 3000 },
  { slug: 'discord', title: 'Discord', icon: 'headset_mic', kind: 'UNAVAILABLE', abilities: ['INBOX', 'REPLY'], modes: ['AUTO'], default_mode: 'AUTO', note: 'Needs a bot that stays online (gateway). Planned; meanwhile use a webhook bridge.', max_length: 2000 },
  { slug: 'pinterest', title: 'Pinterest', icon: 'push_pin', kind: 'UNAVAILABLE', abilities: ['PUBLISH'], modes: ['APPROVE'], default_mode: 'APPROVE', note: 'Pin upload needs an approved Pinterest app. Listings show a ready pin to copy.', open_url: 'https://www.pinterest.com/pin-creation-tool/', max_length: 500 },
  { slug: 'x', title: 'X (Twitter)', icon: 'tag', kind: 'UNAVAILABLE', abilities: ['INBOX', 'REPLY', 'PUBLISH'], modes: ['APPROVE'], default_mode: 'APPROVE', note: 'Needs a paid X API plan. Listings show a ready post to copy.', open_url: 'https://x.com/compose/post', max_length: 280 },
];

export function catalogEntry(slug: string): CatalogEntry | undefined {
  return PLATFORM_CATALOG.find((entry) => entry.slug === slug);
}

export function newKey() {
  return randomBytes(24).toString('base64url');
}

/** Short safe name for chat handles: "Telegram DS" gives "telegram-ds". */
export function slugify(value: string) {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);
}

// ---------- Telegram ----------

export interface TelegramIn {
  chat_id: string;
  user_name: string;
  handle: string | null;
  text: string;
  message_id: string;
  sent_at: Date;
  photo_file_id: string | null;
}

/** A private message from a Telegram update. Groups, channels, edits and bots are ignored. */
export function readTelegramUpdate(update: unknown): TelegramIn | null {
  const message = (update as { message?: Record<string, unknown> } | null)?.message;
  if (!message || typeof message !== 'object') return null;
  const chat = message.chat as { id?: number | string; type?: string } | undefined;
  const from = message.from as { is_bot?: boolean; first_name?: string; last_name?: string; username?: string } | undefined;
  if (!chat || chat.type !== 'private' || chat.id === undefined || from?.is_bot) return null;
  let text = typeof message.text === 'string' ? message.text : typeof message.caption === 'string' ? message.caption : '';
  if (/^\/start\b/.test(text)) text = text.replace(/^\/start\s*/, '') || 'Hi';
  const photos = Array.isArray(message.photo) ? (message.photo as { file_id?: string }[]) : [];
  const photo = photos.length ? (photos[photos.length - 1].file_id ?? null) : null;
  if (!text.trim() && !photo) return null;
  const name = [from?.first_name, from?.last_name].filter(Boolean).join(' ').trim();
  return {
    chat_id: String(chat.id),
    user_name: (name || from?.username || String(chat.id)).slice(0, 120),
    handle: from?.username ?? null,
    text: text.slice(0, 4000),
    message_id: String(message.message_id ?? ''),
    sent_at: typeof message.date === 'number' ? new Date(message.date * 1000) : new Date(),
    photo_file_id: photo,
  };
}

/** Splits a long reply at paragraph or sentence ends so each part fits the platform. */
export function splitText(text: string, max: number): string[] {
  const clean = text.trim();
  if (!max || clean.length <= max) return clean ? [clean] : [];
  const parts: string[] = [];
  let rest = clean;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('\n'));
    if (cut < max * 0.5) cut = Math.max(window.lastIndexOf('. '), window.lastIndexOf('! '), window.lastIndexOf('? ')) + 1;
    if (cut < max * 0.5) cut = window.lastIndexOf(' ');
    if (cut <= 0) cut = max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

// ---------- Email ----------

export interface MailIn {
  from_address: string;
  from_name: string | null;
  subject: string;
  text: string;
  message_id: string | null;
  date: Date;
}

export interface MailRead {
  /** The client's name on the platform, when the mail says it. */
  client: string;
  /** What the client wrote (the notification snippet or the whole mail). */
  text: string;
  /** The button in the mail that opens the chat on the platform. */
  open_url: string | null;
  platform: string | null;
}

const PLATFORM_HOSTS: [string, RegExp][] = [
  ['fiverr', /fiverr\.com/i],
  ['behance', /behance\.net/i],
  ['dribbble', /dribbble\.com/i],
  ['etsy', /etsy\.com/i],
  ['upwork', /upwork\.com/i],
  ['linkedin', /linkedin\.com/i],
];

/** True when the sender matches one of the filters ("fiverr.com, @behance.net"). An empty filter takes every mail. */
export function senderAllowed(address: string, filter: string | null | undefined): boolean {
  const parts = (filter ?? '')
    .split(/[,\s]+/)
    .map((part) => part.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);
  if (!parts.length) return true;
  const lower = address.toLowerCase();
  return parts.some((part) => (part.includes('@') ? lower === part : lower.endsWith(`@${part}`) || lower.endsWith(`.${part}`)));
}

/** Mails that are never a client: no-reply security codes, newsletters, our own replies. */
export function isNoise(mail: MailIn): boolean {
  return /verification code|security code|password reset|sign[- ]in attempt|newsletter|unsubscribe from all|your (weekly|monthly) (report|summary)|order (receipt|confirmation)|payment (received|sent)/i.test(`${mail.subject}\n${mail.text.slice(0, 400)}`);
}

/** Reads a platform notification ("You have a new message from sara_k") or a normal mail into the client's words. */
export function readMail(mail: MailIn): MailRead {
  const platform = PLATFORM_HOSTS.find(([, host]) => host.test(mail.from_address))?.[0] ?? null;
  const subjectName = mail.subject.match(/(?:new message from|message from|sent you a message|replied to you|new inquiry from)\s*:?\s*@?([\p{L}\p{N}_.\- ]{2,40})/iu)?.[1]?.trim();
  const bodyName = mail.text.match(/(?:new message from|message from)\s*:?\s*@?([\p{L}\p{N}_.\-]{2,40})/iu)?.[1]?.trim();
  const reverseName = mail.subject.match(/^@?([\p{L}\p{N}_.\-]{2,40}) (?:sent you a message|messaged you|replied)/iu)?.[1]?.trim();
  const client = (subjectName || bodyName || reverseName || (platform ? null : mail.from_name) || mail.from_address).slice(0, 120);
  const links = [...mail.text.matchAll(/https?:\/\/[^\s<>"')\]]+/g)].map((m) => m[0].replace(/[.,]+$/, ''));
  const openUrl = links.find((link) => /inbox|messages?|conversation|convo|chat|reply/i.test(link) && (!platform || PLATFORM_HOSTS.some(([name, host]) => name === platform && host.test(link)))) ?? null;
  const lines = mail.text.replace(/\r/g, '').split('\n');
  const kept: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    // A quoted older mail or the footer ends the client's part.
    if (/^(on .+ wrote:|-{2,}\s*original message|from: .+@|sent from my|this (e-?mail|message) was sent|you (are )?receiv(ed|ing) this|unsubscribe|manage (your )?notifications|privacy policy|©)/i.test(line)) break;
    if (/^>/.test(line)) continue;
    if (/^(view|reply|see|open|respond)( to)?( the)?( full)? (message|conversation|reply|inbox)\b/i.test(line)) continue;
    if (/^https?:\/\//.test(line)) continue;
    if (/^(hi|hello|dear) .{0,40},?$/i.test(line) && kept.length === 0 && platform) continue;
    if (/^(you have|you've got) (a )?new message/i.test(line)) continue;
    kept.push(line);
  }
  const text = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 3000) || mail.subject.slice(0, 300);
  return { client, text, open_url: openUrl, platform };
}

// ---------- Feeds ----------

export interface FeedItem {
  id: string;
  title: string;
  text: string;
  url: string;
  author: string | null;
  posted_at: Date;
}

function decode(text: string) {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/\s+/g, ' ')
    .trim();
}

function tag(block: string, names: string[]): string | null {
  for (const name of names) {
    const found = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
    if (found) return found[1];
  }
  return null;
}

/** RSS 2.0 and Atom. Items without a link are skipped. */
export function parseFeed(xml: string): FeedItem[] {
  const items: FeedItem[] = [];
  const blocks = [...xml.matchAll(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi)].map((m) => m[0]);
  for (const block of blocks.slice(0, 200)) {
    const atomLink = block.match(/<link[^>]+href=["']([^"']+)["'][^>]*\/?>/i)?.[1];
    const url = decode(tag(block, ['link']) ?? '') || atomLink || '';
    if (!/^https?:\/\//i.test(url)) continue;
    const title = decode(tag(block, ['title']) ?? '');
    const text = decode(tag(block, ['content:encoded', 'description', 'summary', 'content']) ?? '');
    const date = tag(block, ['pubDate', 'published', 'updated', 'dc:date']);
    const parsed = date ? new Date(decode(date)) : new Date();
    items.push({
      id: decode(tag(block, ['guid', 'id']) ?? '') || url,
      title: title.slice(0, 300),
      text: text.slice(0, 4000),
      url,
      author: decode(tag(block, ['dc:creator', 'author', 'name']) ?? '') || null,
      posted_at: Number.isNaN(parsed.getTime()) ? new Date() : parsed,
    });
  }
  return items;
}

export interface FeedRules {
  keywords: string[];
  exclude: string[];
  countries: string[];
  min_score: number;
}

/**
 * 0 to 100 for a feed post. Job feeds are requests already, so only the brand's words count:
 * words (up to 60), a budget (15), a preferred country (15), fresh (10). Null when it does not match.
 */
export function scoreFeedItem(item: FeedItem, rules: FeedRules, now = Date.now()) {
  if (now - item.posted_at.getTime() > 14 * 86_400_000) return null;
  const text = `${item.title}\n${item.text}`;
  if (rules.exclude.some((word) => hasWord(text, word))) return null;
  const matched = unique(rules.keywords.filter((word) => hasWord(text, word)));
  if (!matched.length) return null;
  const budget = budgetOf(text);
  const countries = countriesIn(text);
  let score = 30 + Math.min(45, matched.length * 15);
  if (budget.min) score += 15;
  if (rules.countries.length && countries.some((code) => rules.countries.includes(code))) score += 15;
  if (now - item.posted_at.getTime() <= 24 * 3_600_000) score += 10;
  score = Math.max(0, Math.min(100, score));
  if (score < rules.min_score) return null;
  return { score, matched, countries, budget_text: budget.text, budget_min: budget.min };
}

// ---------- Listings ----------

export interface PlatformLimits {
  title: number;
  text: number;
  tags: number;
  style: string;
}

/** Limits of each platform for a listing version. 0 means the platform has no title. */
export const LISTING_LIMITS: Record<string, PlatformLimits> = {
  telegram: { title: 0, text: 1024, tags: 3, style: 'A channel post with the picture: short, clear price, a call to message the bot.' },
  instagram: { title: 0, text: 2200, tags: 15, style: 'A friendly caption, short lines, emojis allowed sparingly, hashtags at the end.' },
  facebook: { title: 0, text: 3000, tags: 5, style: 'A page post: two short paragraphs and a call to message the page.' },
  linkedin: { title: 0, text: 3000, tags: 5, style: 'A professional company page post: the problem, what is included, the result, a call to message.' },
  pinterest: { title: 100, text: 500, tags: 0, style: 'Pin title with the main keyword first; description with what it is and who it is for.' },
  etsy: { title: 140, text: 5000, tags: 13, style: 'Etsy listing: keyword-rich title, description with what is included, delivery and how to order.' },
  fiverr: { title: 80, text: 1200, tags: 5, style: 'A gig: title starting with "I will", description with what is included and delivery time.' },
  behance: { title: 55, text: 1500, tags: 10, style: 'A portfolio project: the brief, the approach and the result.' },
  x: { title: 0, text: 280, tags: 2, style: 'One short post with the price and a link.' },
  website: { title: 120, text: 4000, tags: 0, style: 'A clear service page text.' },
};

export const LISTING_PLATFORMS = Object.keys(LISTING_LIMITS);

const CURRENCY_OF: [RegExp, string][] = [
  [/£|gbp|pound/i, 'GBP'],
  [/€|eur/i, 'EUR'],
  [/₹|inr/i, 'INR'],
  [/rs\.?|pkr|rupee/i, 'PKR'],
  [/aed|dirham/i, 'AED'],
  [/\$|usd|dollar/i, 'USD'],
];

/** "From £1,499" gives { price: 1499, currency: GBP, from: true }. */
export function parsePrice(value: string | null | undefined): { price: number | null; currency: string | null; from: boolean } {
  if (!value) return { price: null, currency: null, from: false };
  const number = value.match(/\d[\d,]*(?:\.\d+)?/)?.[0];
  const price = number ? Number(number.replace(/,/g, '')) : NaN;
  return {
    price: Number.isFinite(price) ? price : null,
    currency: CURRENCY_OF.find(([pattern]) => pattern.test(value))?.[1] ?? null,
    from: /\bfrom\b|\bstarts?\b|\bstarting\b|\+$/i.test(value),
  };
}

export function deliveryDays(texts: string[]): number | null {
  for (const text of texts) {
    const days = text.match(/(\d{1,3})\s*(?:working\s*|business\s*)?days?\b/i);
    if (days) return Number(days[1]);
    const weeks = text.match(/(\d{1,2})\s*weeks?\b/i);
    if (weeks) return Number(weeks[1]) * 7;
  }
  return null;
}

const SIGN: Record<string, string> = { GBP: '£', USD: '$', EUR: '€', PKR: 'Rs ', INR: '₹', AED: 'AED ' };

export function priceText(price: number | string | null | undefined, currency: string | null | undefined, from = false): string | null {
  if (price === null || price === undefined || price === '') return null;
  const value = Number(price);
  if (!Number.isFinite(value)) return null;
  const amount = Number.isInteger(value) ? String(value) : value.toFixed(2);
  const sign = currency ? (SIGN[currency] ?? `${currency} `) : '';
  return `${from ? 'From ' : ''}${sign}${amount}`;
}

/** Cuts at a word end and adds "..." only when needed. */
export function fit(text: string, max: number): string {
  const clean = text.replace(/\s+\n/g, '\n').trim();
  if (!max || clean.length <= max) return clean;
  const cut = clean.slice(0, max - 3);
  const end = cut.lastIndexOf(' ');
  return `${(end > max * 0.6 ? cut.slice(0, end) : cut).replace(/[\s,.;:-]+$/, '')}...`;
}

export interface ListingFacts {
  title: string;
  pitch: string;
  description: string;
  price: number | string | null;
  price_from: boolean;
  currency: string | null;
  delivery_days: number | null;
  included: string[];
  tags: string[];
  url: string | null;
}

/** The version for one platform without the AI: fixed order, cut to the limits. Prices come only from the listing. */
export function plainVersion(listing: ListingFacts, platform: string): { title: string; text: string } {
  const limits = LISTING_LIMITS[platform] ?? LISTING_LIMITS.website;
  const price = priceText(listing.price, listing.currency, listing.price_from);
  const tags = listing.tags
    .slice(0, limits.tags)
    .map((tag) => `#${tag.replace(/[^\p{L}\p{N}]+/gu, '')}`)
    .filter((tag) => tag.length > 1)
    .join(' ');
  const head = [limits.title ? '' : listing.title, listing.pitch].filter(Boolean);
  const facts = [
    listing.included.length ? `Included: ${listing.included.slice(0, 6).join(', ')}` : '',
    price ? `Price: ${price}` : '',
    listing.delivery_days ? `Delivery: ${listing.delivery_days} days` : '',
    listing.url ?? '',
  ].filter(Boolean);
  const room = limits.text - (tags ? tags.length + 2 : 0);
  // The long description only where there is room for it; the price and the link always stay.
  const withDescription = [...head, listing.description, ...facts].filter(Boolean).join('\n\n');
  const short = [...head, ...facts].join('\n');
  let body = limits.text > 1000 && listing.description && withDescription.length <= room ? withDescription : short;
  if (body.length > room) {
    const tail = facts.join('\n');
    body = `${fit(head.join('\n'), Math.max(20, room - tail.length - 1))}\n${tail}`.trim();
  }
  let title = '';
  if (limits.title) {
    const gig = platform === 'fiverr' && !/^i will/i.test(listing.title) ? `I will make ${listing.title.charAt(0).toLowerCase()}${listing.title.slice(1)}` : listing.title;
    title = gig.length <= limits.title ? gig : fit(listing.title, limits.title);
  }
  const text = fit(tags ? `${body}\n\n${tags}` : body, limits.text);
  return { title, text };
}

/** Every amount of money in the AI version must be the listing's own price. */
export function moneyIn(text: string): number[] {
  return [...text.matchAll(/(?:[£$€₹]|\b(?:rs|pkr|usd|gbp|eur|aed)\.?)\s?(\d[\d,]*(?:\.\d+)?)/gi)].map((m) => Number(m[1].replace(/,/g, '')));
}

export function versionIsSafe(text: string, listing: { price: number | string | null }): boolean {
  const allowed = listing.price === null || listing.price === undefined ? [] : [Number(listing.price)];
  return moneyIn(text).every((amount) => allowed.some((value) => Math.abs(value - amount) < 0.01));
}

// ---------- Client requests ----------

const WORD = /[\p{L}\p{N}]{3,}/gu;
const STOP = new Set(['the', 'and', 'for', 'you', 'your', 'with', 'that', 'this', 'from', 'are', 'have', 'need', 'want', 'looking', 'someone', 'can', 'will', 'please', 'who', 'our', 'any', 'get', 'make', 'help', 'about']);

function words(text: string): Set<string> {
  return new Set((text.toLowerCase().match(WORD) ?? []).filter((word) => !STOP.has(word)).map((word) => word.replace(/(es|s)$/, '')));
}

/** The listing that fits a request best, by shared words in title, tags and category. */
export function bestListing<T extends { id: string; title: string; tags: string[]; category: string | null; pitch: string }>(text: string, listings: T[]): { listing: T; hits: number } | null {
  const asked = words(text);
  let best: { listing: T; hits: number } | null = null;
  for (const listing of listings) {
    const own = words(`${listing.title} ${listing.title} ${listing.tags.join(' ')} ${listing.category ?? ''} ${listing.pitch}`);
    let hits = 0;
    for (const word of own) if (asked.has(word)) hits++;
    if (hits && (!best || hits > best.hits)) best = { listing, hits };
  }
  return best;
}

/** A score for a request typed in a form or pasted by hand: it is a real request, so it starts higher. */
export function scoreRequest(text: string, keywords: string[], countries: string[]) {
  const matched = unique(keywords.filter((word) => hasWord(text, word)));
  const budget = budgetOf(text);
  const found = countriesIn(text);
  let score = 50 + Math.min(30, matched.length * 10);
  if (budget.min) score += 10;
  if (countries.length && found.some((code) => countries.includes(code))) score += 10;
  return { score: Math.min(100, score), matched, countries: found, budget_text: budget.text, budget_min: budget.min };
}

export const REQUEST_STATUSES = ['NEW', 'CONTACTED', 'CHATTING', 'SENT', 'WON', 'LOST', 'IGNORED'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];
