/**
 * Phase 10: pure helpers for campaigns. No database, so they are easy to test.
 * Reading a website, matching a client to a campaign, and spotting a request for sample pictures.
 */

export interface WebsiteProduct {
  title: string;
  price: string | null;
  currency: string | null;
  url: string | null;
  image: string | null;
}

export interface WebsiteSnapshot {
  title: string | null;
  description: string | null;
  text: string;
  image: string | null;
  products: WebsiteProduct[];
}

export interface CampaignMatchInfo {
  id: string;
  countries: string[];
  keyword: string | null;
  active: boolean;
  created_at: Date;
}

const MAX_TEXT = 3000;

/** JPG, PNG or WebP from the first bytes of the file. Null for anything else. */
export function pictureType(data: Buffer): string | null {
  if (data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}
const MAX_PRODUCTS = 30;

/** Only public http and https addresses. Blocks this computer and home network addresses. */
export function publicWebUrl(value: string): URL | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host.includes('.') && !host.includes(':')) return null;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return null;
  if (privateAddress(host)) return null;
  return url;
}

/** True for loopback, private, link local and other non public IP addresses. */
export function privateAddress(host: string): boolean {
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (host.includes(':')) {
    const h = host.toLowerCase();
    return h === '::' || h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80') || h.startsWith('::ffff:');
  }
  return false;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)));
}

function clean(text: string | null | undefined, max = 300): string | null {
  if (!text) return null;
  const value = decodeEntities(text).replace(/\s+/g, ' ').trim();
  return value ? value.slice(0, max) : null;
}

function meta(html: string, key: string): string | null {
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]*content=["']([^"']*)["']`, 'i'),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${key}["']`, 'i'),
  ];
  for (const pattern of patterns) {
    const found = html.match(pattern);
    if (found?.[1]) return found[1];
  }
  return null;
}

function absolute(value: unknown, base: string): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim().startsWith('//') ? `https:${value.trim()}` : value.trim(), base);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

function firstImage(value: unknown): unknown {
  if (Array.isArray(value)) return firstImage(value[0]);
  if (value && typeof value === 'object') return (value as { url?: unknown }).url;
  return value;
}

/** Products described in the page for search engines (JSON-LD). */
function jsonLdProducts(html: string, base: string): WebsiteProduct[] {
  const products: WebsiteProduct[] = [];
  const blocks = html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object' || products.length >= MAX_PRODUCTS) return;
    if (Array.isArray(node)) return node.forEach(visit);
    const item = node as Record<string, unknown>;
    const type = item['@type'];
    const isProduct = type === 'Product' || (Array.isArray(type) && type.includes('Product'));
    if (isProduct && typeof item.name === 'string') {
      const offers = Array.isArray(item.offers) ? item.offers[0] : item.offers;
      const offer = (offers ?? {}) as Record<string, unknown>;
      const price = offer.price ?? offer.lowPrice;
      products.push({
        title: clean(item.name, 150) ?? 'Product',
        price: price === undefined || price === null ? null : String(price),
        currency: typeof offer.priceCurrency === 'string' ? offer.priceCurrency.toUpperCase() : null,
        url: absolute(item.url ?? offer.url, base),
        image: absolute(firstImage(item.image), base),
      });
    }
    for (const key of ['@graph', 'itemListElement', 'item', 'mainEntity']) visit(item[key]);
  };
  for (const block of blocks) {
    try {
      visit(JSON.parse(block[1].trim()));
    } catch {
      // A broken block is skipped.
    }
  }
  return products;
}

/** Reads the useful parts of a web page: title, description, main picture, readable text and products. */
export function parseWebsite(html: string, pageUrl: string): WebsiteSnapshot {
  const title = clean(meta(html, 'og:title') ?? html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1], 150);
  const description = clean(meta(html, 'og:description') ?? meta(html, 'description'), 400);
  const image = absolute(meta(html, 'og:image'), pageUrl);
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<(nav|footer|header|svg|form)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const text = decodeEntities(body)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 2)
    .join('\n')
    .slice(0, MAX_TEXT);
  return { title, description, text, image, products: jsonLdProducts(html, pageUrl) };
}

/** True when the page looks like a Shopify store. */
export function isShopifyPage(html: string): boolean {
  return /cdn\.shopify\.com|Shopify\.shop\s*=|shopify-section/i.test(html);
}

/** The Shopify product list for a page: a collection, one product, or the whole shop. */
export function shopifyJsonUrl(pageUrl: string): string {
  const url = new URL(pageUrl);
  const path = url.pathname.replace(/\/+$/, '');
  const collection = path.match(/\/collections\/([^/]+)/);
  const product = path.match(/\/products\/([^/]+)/);
  if (product) return `${url.origin}/products/${product[1]}.json`;
  if (collection) return `${url.origin}/collections/${collection[1]}/products.json?limit=${MAX_PRODUCTS}`;
  return `${url.origin}/products.json?limit=${MAX_PRODUCTS}`;
}

interface ShopifyJsonProduct {
  title?: string;
  handle?: string;
  variants?: { price?: string | number }[];
  images?: { src?: string }[];
  image?: { src?: string } | null;
}

/** Shopify products.json (or one product.json) to a short product list. */
export function parseShopifyProducts(json: unknown, origin: string, currency: string | null): WebsiteProduct[] {
  const body = (json ?? {}) as { products?: ShopifyJsonProduct[]; product?: ShopifyJsonProduct };
  const list = body.products ?? (body.product ? [body.product] : []);
  return list.slice(0, MAX_PRODUCTS).map((item) => {
    const prices = (item.variants ?? []).map((variant) => Number(variant.price)).filter((value) => Number.isFinite(value) && value > 0);
    return {
      title: clean(item.title, 150) ?? 'Product',
      price: prices.length ? String(Math.min(...prices)) : null,
      currency,
      url: item.handle ? `${origin}/products/${item.handle}` : null,
      image: absolute(item.images?.[0]?.src ?? item.image?.src, origin),
    };
  });
}

/** The shop currency printed in a Shopify page, such as Shopify.currency = {"active":"GBP"}. */
export function shopifyCurrency(html: string): string | null {
  const found = html.match(/Shopify\.currency\s*=\s*\{[^}]*"active"\s*:\s*"([A-Z]{3})"/) ?? html.match(/"currencyCode"\s*:\s*"([A-Z]{3})"/);
  return found?.[1] ?? null;
}

/** Normalises a keyword: letters, numbers and spaces, upper case. */
export function normaliseKeyword(value: string | null | undefined): string | null {
  const word = (value ?? '').normalize('NFKC').replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
  return word.length >= 2 ? word.slice(0, 40) : null;
}

/** True when the text has the keyword as a whole word, in any case. */
export function hasKeyword(text: string | null | undefined, keyword: string | null | undefined): boolean {
  const word = normaliseKeyword(keyword);
  if (!word || !text) return false;
  const words = ` ${text.normalize('NFKC').replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').toUpperCase()} `;
  return words.includes(` ${word} `);
}

/**
 * Which campaign a client joins. A keyword in their message wins. Otherwise a campaign for their
 * country, then a campaign for every country. The newest campaign wins a tie.
 */
export function pickCampaign(campaigns: CampaignMatchInfo[], text: string | null | undefined, country: string | null | undefined): string | null {
  const active = campaigns.filter((item) => item.active).sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
  const byKeyword = active.find((item) => hasKeyword(text, item.keyword));
  if (byKeyword) return byKeyword.id;
  const code = (country ?? '').toUpperCase();
  if (code) {
    const byCountry = active.find((item) => item.countries.includes(code));
    if (byCountry) return byCountry.id;
  }
  const everywhere = active.find((item) => item.countries.length === 0 && !item.keyword);
  return everywhere?.id ?? null;
}

const SAMPLE_WORDS =
  /\b(samples?|examples?|portfolio|previous work|your work|past work|show me|pictures?|photos? of (your|the) work|designs? you made)\b|kaam dikha|kam dikha|namoon[ae]|namune|tasveer(ein|en)? dikha|pics? (bhej|dikha)|نمون|کام دکھا/i;

/** True when the client asks to see sample work. */
export function wantsSamples(text: string | null | undefined): boolean {
  return Boolean(text && SAMPLE_WORDS.test(text));
}

/** Country codes typed as "GB, us ,pk" to ["GB","US","PK"]. UK is GB. */
export function parseCountries(value: string | string[] | null | undefined): string[] {
  const parts = Array.isArray(value) ? value : (value ?? '').split(/[\s,;]+/);
  const codes = parts.map((part) => part.trim().toUpperCase()).map((code) => (code === 'UK' ? 'GB' : code)).filter((code) => /^[A-Z]{2}$/.test(code));
  return [...new Set(codes)].slice(0, 30);
}

/** The text the bot reads about a campaign. Prices from the website may be repeated exactly. */
export function campaignPrompt(campaign: { name: string; website_url: string | null; notes: string | null; countries: string[] }, site: Partial<WebsiteSnapshot>): string {
  const lines: string[] = ['', '', `CAMPAIGN: ${campaign.name}`];
  if (campaign.countries.length) lines.push(`- Clients from: ${campaign.countries.join(', ')}`);
  if (campaign.website_url) lines.push(`- Website to share with the client: ${campaign.website_url}`);
  if (campaign.notes?.trim()) lines.push(`- Notes from the team: ${campaign.notes.trim().slice(0, 800)}`);
  if (site.title || site.description) lines.push(`- Website says: ${[site.title, site.description].filter(Boolean).join('. ')}`);
  const products = (site.products ?? []).slice(0, 15);
  if (products.length) {
    lines.push('- Products on the website (you may repeat these names, prices and links exactly as written, never change or invent a price):');
    for (const item of products) {
      const price = item.price ? ` | ${item.currency ? `${item.currency} ` : ''}${item.price}` : '';
      lines.push(`  * ${item.title}${price}${item.url ? ` | ${item.url}` : ''}`);
    }
  }
  if (site.text) lines.push(`- Website text (for answering questions, do not copy long parts):\n${site.text.slice(0, 1500)}`);
  lines.push(
    '- Sell what this website offers. When it helps, share the website link once. A custom artwork price still comes from the team quote, never guess it.',
    '- Sample pictures are sent by the system. Do not promise to send pictures yourself.',
  );
  return lines.join('\n');
}
