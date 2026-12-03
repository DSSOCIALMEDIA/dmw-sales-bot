// Phase 17: Website Brain. Pure helpers: no database, no network. Tested in site-rules.spec.ts.

/** The fixed first level of every website map. The bot and the screen always use these names. */
export const SECTIONS = ['About', 'Services', 'Products', 'Pricing', 'Portfolio', 'Process', 'FAQ', 'Contact', 'Policies', 'Other'] as const;
export type Section = (typeof SECTIONS)[number];

export const MAX_PAGES = 60;
/** Below this many words a page is "thin": it is probably drawn by JavaScript, so a browser opens it. */
export const THIN_WORDS = 200;
export const MAX_PAGE_TEXT = 30_000;

export interface MapItemDraft {
  section: Section;
  title: string;
  summary: string;
  facts: string[];
  price: string | null;
  source_url: string;
  origin: 'ai' | 'page' | 'store';
}

export interface StoreProduct {
  title: string;
  price: string | null;
  currency: string | null;
  url: string | null;
  description: string;
}

export function toSection(value: unknown): Section {
  const text = String(value ?? '').trim().toLowerCase();
  return SECTIONS.find((section) => section.toLowerCase() === text) ?? 'Other';
}

/** Same address with the parts that do not change the page removed (hash, tracking, last slash). */
export function normalizeUrl(value: string, base?: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim(), base);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_|fbclid|gclid|ref$|srsltid)/i.test(key)) url.searchParams.delete(key);
  }
  url.hostname = url.hostname.toLowerCase();
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
  return url.toString();
}

/** One website: same host, with or without www. */
export function sameSite(a: string, b: string): boolean {
  try {
    const host = (value: string) => new URL(value).hostname.toLowerCase().replace(/^www\./, '');
    return host(a) === host(b);
  } catch {
    return false;
  }
}

/** Files and pages that are never worth reading for the bot. */
export function skippable(url: string): boolean {
  let path: string;
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    return true;
  }
  if (/\.(jpe?g|png|gif|webp|svg|ico|pdf|zip|rar|mp4|mp3|webm|css|js|json|xml|txt|woff2?|ttf|eot)$/.test(path)) return true;
  return /\/(wp-admin|wp-login|wp-json|cart|checkout|my-account|account|login|signin|register|feed|tag|author|search|cdn-cgi)(\/|$)/.test(path);
}

/** robots.txt: the Disallow lines for every robot, and the sitemaps it lists. */
export function parseRobots(text: string): { disallow: string[]; sitemaps: string[] } {
  const disallow: string[] = [];
  const sitemaps: string[] = [];
  let applies = false;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const match = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const value = match[2].trim();
    if (key === 'sitemap') {
      if (value) sitemaps.push(value);
      continue;
    }
    if (key === 'user-agent') {
      if (!lastWasAgent) applies = false;
      if (value === '*') applies = true;
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (key === 'disallow' && applies && value) disallow.push(value);
  }
  return { disallow, sitemaps };
}

export function allowedByRobots(url: string, disallow: string[]): boolean {
  let path: string;
  try {
    const parsed = new URL(url);
    path = parsed.pathname + parsed.search;
  } catch {
    return false;
  }
  return !disallow.some((rule) => {
    const pattern = rule.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$');
    return new RegExp(`^${pattern}`).test(path);
  });
}

/** Every <loc> in a sitemap, and whether it is a sitemap index (a list of more sitemaps). */
export function parseSitemap(xml: string): { urls: string[]; isIndex: boolean } {
  const urls = [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/loc>/gi)].map((m) => decodeEntities(m[1]));
  return { urls, isIndex: /<sitemapindex[\s>]/i.test(xml) };
}

/** Links of one page. Menu links come first, because a site's menu names its main sections. */
export function extractLinks(html: string, pageUrl: string): string[] {
  const menu: string[] = [];
  const rest: string[] = [];
  const menuParts = [...html.matchAll(/<(nav|header)[\s>][\s\S]*?<\/\1>/gi)].map((m) => m[0]).join(' ');
  const collect = (part: string, into: string[]) => {
    for (const match of part.matchAll(/<a\b[^>]*?\bhref\s*=\s*["']([^"'#][^"']*)["']/gi)) {
      const url = normalizeUrl(decodeEntities(match[1]), pageUrl);
      if (url) into.push(url);
    }
  };
  collect(menuParts, menu);
  collect(html, rest);
  return [...new Set([...menu, ...rest])];
}

export function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;|&#8217;|&rsquo;/gi, "'")
    .replace(/&#8211;|&ndash;|&#8212;|&mdash;/gi, '-')
    .replace(/&pound;/gi, '£')
    .replace(/&euro;/gi, '€')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)));
}

export function pageTitle(html: string): string | null {
  const raw = html.match(/<meta[^>]+property=["']og:title["'][^>]*content=["']([^"']*)["']/i)?.[1] ?? html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
  if (!raw) return null;
  const text = decodeEntities(raw.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 150) : null;
}

/** Readable text of a page: no scripts, menus, footers or cookie boxes. Headings stay on their own lines. */
export function cleanText(html: string): string {
  const body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(nav|footer|form)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+(cookie|consent|gdpr)[^>]*>[\s\S]{0,2000}?<\/(div|section|aside)>/gi, ' ')
    .replace(/<h([1-6])[^>]*>/gi, '\n## ')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr|section|article|td)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const raw of decodeEntities(body).split('\n')) {
    const line = raw.replace(/[ \t ]+/g, ' ').trim();
    if (line.replace(/^(##|-)\s*/, '').length < 3) continue;
    // The same line many times (a repeated banner) is kept once.
    if (seen.has(line) && line.length < 200) continue;
    seen.add(line);
    lines.push(line);
  }
  return lines.join('\n').slice(0, MAX_PAGE_TEXT);
}

/** True when a page with little text is probably drawn by JavaScript, so a browser should open it. */
export function needsBrowser(html: string, words: number): boolean {
  if (words >= THIN_WORDS) return false;
  if (words < 80) return true;
  const scripts = [...html.matchAll(/<script[\s\S]*?<\/script>/gi)].reduce((sum, m) => sum + m[0].length, 0);
  return scripts > html.length * 0.5 || /id=["'](root|app|__next|__nuxt)["']|data-framer|wix-|squarespace/i.test(html);
}

export function wordCount(text: string): number {
  return (text.match(/[\p{L}\p{N}]+/gu) ?? []).length;
}

/** True when the page looks like WordPress (its REST API then gives the full text of every page). */
export function isWordPress(html: string): boolean {
  return /wp-content\/|wp-includes\/|<link[^>]+api\.w\.org/i.test(html);
}

export function isWooCommerce(html: string): boolean {
  return /woocommerce/i.test(html);
}

/** WordPress REST pages or posts: [{ link, title.rendered, content.rendered }] to plain pages. */
export function parseWpPages(json: unknown): { url: string; title: string; html: string }[] {
  if (!Array.isArray(json)) return [];
  const pages: { url: string; title: string; html: string }[] = [];
  for (const row of json as Record<string, unknown>[]) {
    const link = typeof row?.link === 'string' ? normalizeUrl(row.link) : null;
    const title = (row?.title as { rendered?: unknown } | undefined)?.rendered;
    const content = (row?.content as { rendered?: unknown } | undefined)?.rendered;
    if (!link || typeof content !== 'string') continue;
    pages.push({ url: link, title: typeof title === 'string' ? decodeEntities(title.replace(/<[^>]+>/g, '')).trim() : '', html: content });
  }
  return pages;
}

/** WooCommerce Store API (/wp-json/wc/store/v1/products): prices come in minor units. */
export function parseWooProducts(json: unknown): StoreProduct[] {
  if (!Array.isArray(json)) return [];
  const products: StoreProduct[] = [];
  for (const row of json as Record<string, unknown>[]) {
    if (typeof row?.name !== 'string') continue;
    const prices = (row.prices ?? {}) as { price?: unknown; currency_code?: unknown; currency_minor_unit?: unknown };
    let price: string | null = null;
    if (prices.price !== undefined && prices.price !== null && String(prices.price).trim() !== '') {
      const minor = Number(prices.currency_minor_unit ?? 2);
      const value = Number(prices.price) / 10 ** (Number.isFinite(minor) ? minor : 2);
      if (Number.isFinite(value)) price = formatAmount(value);
    }
    products.push({
      title: decodeEntities(row.name).trim().slice(0, 150),
      price,
      currency: typeof prices.currency_code === 'string' ? prices.currency_code.toUpperCase() : null,
      url: typeof row.permalink === 'string' ? normalizeUrl(row.permalink) : null,
      description: cleanText(String(row.short_description ?? row.description ?? '')).slice(0, 600),
    });
  }
  return products;
}

/** Shopify products.json: the lowest price of each product. */
export function parseShopifyStore(json: unknown, origin: string, currency: string | null): StoreProduct[] {
  const list = ((json ?? {}) as { products?: unknown[] }).products;
  if (!Array.isArray(list)) return [];
  const products: StoreProduct[] = [];
  for (const row of list as Record<string, unknown>[]) {
    if (typeof row?.title !== 'string') continue;
    const prices = (Array.isArray(row.variants) ? row.variants : [])
      .map((variant: { price?: unknown }) => Number(variant?.price))
      .filter((value: number) => Number.isFinite(value) && value > 0);
    products.push({
      title: row.title.trim().slice(0, 150),
      price: prices.length ? formatAmount(Math.min(...prices)) : null,
      currency,
      url: typeof row.handle === 'string' ? `${origin}/products/${row.handle}` : null,
      description: cleanText(String(row.body_html ?? '')).slice(0, 600),
    });
  }
  return products;
}

/** Products described for search engines (JSON-LD), from a page's HTML. */
export function jsonLdStore(html: string, base: string): StoreProduct[] {
  const products: StoreProduct[] = [];
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object' || products.length >= 100) return;
    if (Array.isArray(node)) return node.forEach(visit);
    const item = node as Record<string, unknown>;
    const type = item['@type'];
    const isProduct = type === 'Product' || (Array.isArray(type) && type.includes('Product'));
    if (isProduct && typeof item.name === 'string') {
      const offers = Array.isArray(item.offers) ? item.offers[0] : item.offers;
      const offer = (offers ?? {}) as Record<string, unknown>;
      const price = offer.price ?? offer.lowPrice;
      const amount = Number(price);
      products.push({
        title: decodeEntities(item.name).trim().slice(0, 150),
        price: price === undefined || price === null || !Number.isFinite(amount) ? null : formatAmount(amount),
        currency: typeof offer.priceCurrency === 'string' ? offer.priceCurrency.toUpperCase() : null,
        url: typeof item.url === 'string' ? normalizeUrl(item.url, base) : null,
        description: typeof item.description === 'string' ? decodeEntities(item.description).slice(0, 600) : '',
      });
    }
    for (const key of ['@graph', 'itemListElement', 'item', 'mainEntity']) visit(item[key]);
  };
  for (const block of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      visit(JSON.parse(block[1].trim()));
    } catch {
      // A broken block is skipped.
    }
  }
  return products;
}

export function formatAmount(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

const CURRENCY_SIGNS: Record<string, string> = { GBP: '£', USD: '$', EUR: '€', PKR: 'Rs ', INR: '₹' };

export function priceLabel(price: string | null, currency: string | null): string | null {
  if (!price) return null;
  const sign = currency ? CURRENCY_SIGNS[currency] : undefined;
  return sign ? `${sign}${price}` : currency ? `${price} ${currency}` : price;
}

function isMoney(text: string, index: number, length: number): boolean {
  const before = text.slice(Math.max(0, index - 4), index);
  const after = text.slice(index + length, index + length + 8);
  return /[£$€₹]\s?$|\b(rs|pkr|usd|gbp|eur)\.?\s?$/i.test(before) || /^\s?(rs|pkr|usd|gbp|eur|pounds?|dollars?|rupees?)\b/i.test(after);
}

/**
 * Numbers written in a text, without separators: "£1,499.00" gives "1499" and "1499.00".
 * The second set holds only amounts of money (next to £, $, Rs, PKR ...).
 */
export function numbersIn(text: string): { all: Set<string>; money: Set<string> } {
  const all = new Set<string>();
  const money = new Set<string>();
  for (const match of text.matchAll(/\d[\d,.]*\d|\d/g)) {
    const raw = match[0].replace(/,/g, '').replace(/\.$/, '');
    const value = Number(raw);
    if (!Number.isFinite(value)) continue;
    const forms = [raw, String(value)];
    forms.forEach((form) => all.add(form));
    if (isMoney(text, match.index ?? 0, match[0].length)) forms.forEach((form) => money.add(form));
  }
  return { all, money };
}

/**
 * The fact check. Every amount of money the AI wrote must be written as money on the source page, and every
 * other number of two or more digits (a time, a size, a phone) must be on the page too.
 * A number that is not there is never kept: a wrong price is worse than none.
 */
export function unsupportedNumbers(claim: string, sourceText: string): string[] {
  const source = numbersIn(sourceText);
  const missing: string[] = [];
  for (const match of claim.matchAll(/\d[\d,.]*\d|\d/g)) {
    const raw = match[0].replace(/,/g, '').replace(/\.$/, '');
    const value = Number(raw);
    const forms = [raw, Number.isFinite(value) ? String(value) : raw];
    if (isMoney(claim, match.index ?? 0, match[0].length)) {
      // A price on the page written without a sign (such as "Price 1500") also counts.
      if (!forms.some((form) => source.money.has(form) || (form.replace(/\D/g, '').length >= 3 && source.all.has(form)))) missing.push(match[0]);
      continue;
    }
    if (raw.replace(/\D/g, '').length < 2) continue;
    if (!forms.some((form) => source.all.has(form))) missing.push(match[0]);
  }
  return missing;
}

/** Keeps only what the source page backs up. Returns null when nothing useful is left. */
export function checkItem(item: MapItemDraft, sourceText: string): MapItemDraft | null {
  const price = item.price && unsupportedNumbers(item.price, sourceText).length ? null : item.price;
  const facts = item.facts.filter((fact) => !unsupportedNumbers(fact, sourceText).length);
  let summary = item.summary;
  if (unsupportedNumbers(summary, sourceText).length) {
    summary = summary
      .split(/(?<=[.!?])\s+/)
      .filter((sentence) => !unsupportedNumbers(sentence, sourceText).length)
      .join(' ');
  }
  if (!item.title.trim() || (!summary.trim() && !facts.length && !price)) return null;
  return { ...item, price, facts, summary };
}

const SECTION_WORDS: [Section, RegExp][] = [
  ['Pricing', /pric|packages?|plans?|rates?|cost|fees?|qeemat/i],
  ['FAQ', /faq|questions|help|support/i],
  ['Contact', /contact|reach|location|find-us|get-in-touch|rabta/i],
  ['Policies', /polic|privacy|terms|refund|return|shipping|delivery-info|cookie|legal/i],
  ['Portfolio', /portfolio|work|projects|case-stud|gallery|showcase|clients/i],
  ['Process', /process|how-it-works|how-we-work|steps|approach/i],
  ['About', /about|team|story|who-we-are|company/i],
  ['Products', /product|shop|store|collections?|catalog/i],
  ['Services', /service|solution|design|develop|marketing|branding|seo|video|logo|web|app/i],
];

/** A first guess of the section from the address and the title, used when the AI cannot help. */
export function guessSection(url: string, title: string | null): Section {
  let path = '';
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    path = '';
  }
  if (path === '/' || path === '') return 'About';
  for (const [section, words] of SECTION_WORDS) if (words.test(path)) return section;
  for (const [section, words] of SECTION_WORDS) if (title && words.test(title)) return section;
  return 'Other';
}

/** Sentences that carry a fact a client asks about: prices, times, sizes, delivery and payment. */
export function factLines(text: string, max = 6): string[] {
  const facts: string[] = [];
  for (const line of text.split('\n')) {
    const clean = line.replace(/^(##|-)\s*/, '').trim();
    if (clean.length < 8 || clean.length > 240) continue;
    if (/[£$€₹]|\b(rs|pkr|usd|gbp|eur)\.?\s?\d|\d+\s?(days?|hours?|weeks?|working days|din)\b|delivery|refund|revision|payment|cash on delivery|cod\b/i.test(clean)) facts.push(clean);
    if (facts.length >= max) break;
  }
  return facts;
}

/** Without the AI: one map entry per page, in a guessed section, with its opening text and fact lines. */
export function pageItem(page: { url: string; title: string | null; text: string }): MapItemDraft | null {
  const body = page.text.replace(/^##\s*/gm, '').trim();
  if (wordCount(body) < 15) return null;
  const summary = body.split('\n').filter((line) => line.length > 25).slice(0, 4).join(' ').slice(0, 600);
  return {
    section: guessSection(page.url, page.title),
    title: (page.title ?? new URL(page.url).pathname).replace(/\s*[|\-:]\s*[^|\-:]+$/, '').trim().slice(0, 120) || 'Home',
    summary,
    facts: factLines(page.text),
    price: null,
    source_url: page.url,
    origin: 'page',
  };
}

export function storeItem(product: StoreProduct, fallbackUrl: string): MapItemDraft {
  const price = priceLabel(product.price, product.currency);
  return {
    section: 'Products',
    title: product.title,
    summary: product.description || product.title,
    facts: price ? [`${product.title}: ${price}`] : [],
    price,
    source_url: product.url ?? fallbackUrl,
    origin: 'store',
  };
}

/** Same entry on two readings: same page and same name. */
export function itemKey(item: { source_url: string; title: string }): string {
  return `${item.source_url.toLowerCase()}|${item.title.trim().toLowerCase()}`;
}

/** The knowledge base text for one map entry. The bot searches these. */
export function itemDocument(item: { section: string; title: string; summary: string; facts: string[]; price: string | null; source_url: string }, siteName: string): { title: string; body: string } {
  const lines = [item.summary.trim()];
  if (item.price) lines.push(`Price: ${item.price}`);
  for (const fact of item.facts) if (fact.trim()) lines.push(`- ${fact.trim()}`);
  lines.push(`Source: ${item.source_url}`);
  return { title: `${siteName} > ${item.section} > ${item.title}`.slice(0, 200), body: lines.filter(Boolean).join('\n') };
}

/** The prompt for the AI map builder. It must only use what the pages say. */
export const MAP_PROMPT = `You organise a website into a map for a sales assistant.
You get pages of ONE website. For each useful thing a customer could ask about, write one entry:
a service, a product, a package or price list, a portfolio piece group, the work process, an FAQ answer, contact details or a policy.
Rules:
- section must be one of: ${SECTIONS.join(', ')}.
- Use ONLY what the pages say. Never invent a price, time, size, phone number or promise.
- price: copy it exactly as written on the page (with its currency), or null when the page has no price for it.
- facts: short sentences a customer asks about (prices, delivery time, revisions, what is included, payment). At most 6.
- summary: 1 to 3 plain sentences.
- source_url: the URL of the page where you read it, exactly as given.
- Skip menus, cookie text, blog lists and empty pages. At most 25 entries.`;

export const MAP_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          section: { type: 'string', enum: [...SECTIONS] },
          title: { type: 'string' },
          summary: { type: 'string' },
          facts: { type: 'array', items: { type: 'string' } },
          price: { type: ['string', 'null'] },
          source_url: { type: 'string' },
        },
        required: ['section', 'title', 'summary', 'facts', 'price', 'source_url'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
};

/** Reads the AI answer into entries. Entries pointing to a page that was not given are dropped. */
export function parseMapAnswer(value: unknown, pageUrls: Set<string>): MapItemDraft[] {
  const items = (value as { items?: unknown })?.items;
  if (!Array.isArray(items)) throw new Error('No items');
  const out: MapItemDraft[] = [];
  for (const raw of items.slice(0, 40) as Record<string, unknown>[]) {
    const url = typeof raw?.source_url === 'string' ? normalizeUrl(raw.source_url) : null;
    if (!url || !pageUrls.has(url) || typeof raw.title !== 'string' || !raw.title.trim()) continue;
    out.push({
      section: toSection(raw.section),
      title: raw.title.trim().slice(0, 120),
      summary: typeof raw.summary === 'string' ? raw.summary.trim().slice(0, 800) : '',
      facts: Array.isArray(raw.facts) ? raw.facts.filter((f): f is string => typeof f === 'string' && !!f.trim()).map((f) => f.trim().slice(0, 240)).slice(0, 6) : [],
      price: typeof raw.price === 'string' && raw.price.trim() ? raw.price.trim().slice(0, 60) : null,
      source_url: url,
      origin: 'ai',
    });
  }
  return out;
}

/** Pages in groups small enough for one AI call (free Groq accounts have small limits). */
export function pageBatches<T extends { text: string }>(pages: T[], maxChars = 9000, perPage = 2200): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  let size = 0;
  for (const page of pages) {
    const length = Math.min(page.text.length, perPage) + 120;
    if (current.length && size + length > maxChars) {
      batches.push(current);
      current = [];
      size = 0;
    }
    current.push(page);
    size += length;
  }
  if (current.length) batches.push(current);
  return batches;
}
