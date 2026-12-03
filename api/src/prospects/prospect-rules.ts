/**
 * Phase 15: Interested People radar. Pure rules, no database: is this post a person asking to buy,
 * does it match what the brand sells, how much budget, which country, and a score.
 */

export const PROSPECT_SOURCES = ['REDDIT', 'BLUESKY', 'TUMBLR'] as const;
export type ProspectSource = (typeof PROSPECT_SOURCES)[number];

/** A public post, the same shape for every site. */
export interface RawPost {
  source: ProspectSource;
  external_id: string;
  author: string;
  author_url: string | null;
  title: string | null;
  text: string;
  url: string;
  community: string | null;
  posted_at: Date;
  /** Reddit flair, such as Hiring or Position Filled. */
  flair?: string | null;
}

export interface ProfileRules {
  keywords: string[];
  exclude: string[];
  countries: string[];
  min_score: number;
  /** Subreddits where every [Hiring] post is a request (r/HungryArtists). */
  hiring_communities: string[];
}

export interface Scored {
  score: number;
  matched: string[];
  countries: string[];
  budget_text: string | null;
  budget_min: number | null;
}

/** Posts older than this are not shown. */
export const MAX_AGE_DAYS = 7;

/** Someone asking for help, a product or a service. */
const BUY =
  /\[\s*(hiring|h|task|paid|request|lf|iso)\s*\]|\b(looking for|searching for|in search of|iso\b|need(?:s|ed|ing)? (?:a|an|some|someone|somebody|help|my|our)\b|hiring\b|want(?:s|ed|ing)? to (?:commission|buy|hire|order|get|have)|would like to (?:commission|buy|hire|order)|who can (?:make|draw|paint|design|build|create|do|help)|can (?:anyone|someone|somebody) (?:recommend|make|draw|paint|design|build|help)|any recommendations|recommend(?:ations)? for|where (?:can|do|should) i (?:buy|get|find|order)|willing to pay|will pay|paying\b|my budget|budget is|budget of|budget:|quote for|commission (?:a|an|someone|me)\b|lf\b)/i;

/** Someone selling. These are other sellers, not buyers. */
const SELL =
  /\[\s*(for hire|fh|forhire|offer|selling)\s*\]|\bcommissions? (?:are |now )?open|\btaking commissions|\bslots? (?:are )?(?:open|available|left)|\bdm me (?:for|to)\b|\bhire me\b|\bmy services\b|\bi(?:'m| am) offering\b|\bi offer\b|\bcheck out my\b|\blink in (?:my )?bio\b|\bfor sale\b|\bavailable for (?:work|hire|commissions)\b|\bopen for (?:work|commissions|orders)\b|\bprices? start(?:s|ing)? (?:at|from)\b|\bshop (?:is )?open\b|\blooking for (?:more )?(?:commissions?|comms|clients|customers|work|gigs|jobs)\b|\bcomms? (?:are |now )?open\b|\bcommission (?:sheet|info|prices)\b|\bmy portfolio\b|\bart for sale\b|\bboost(?:s|ing)? (?:appreciated|are appreciated)\b|\bemergency comm/i;

/** Reddit flairs that mean the job is gone or the post is a seller. */
const CLOSED_FLAIR = /filled|closed|found|completed|done|for hire|commissions open|offer/i;
const CLOSED_TITLE = /\b(position filled|found (?:an artist|someone|one)|closed|no longer needed|filled)\b/i;

const COUNTRY_WORDS: Record<string, string[]> = {
  GB: ['uk', 'united kingdom', 'england', 'scotland', 'wales', 'london', 'manchester', 'birmingham', 'gbp', '£', 'british'],
  US: ['usa', 'us only', 'us based', 'us-based', 'united states', 'u.s.', 'america', 'new york', 'california', 'texas', 'florida'],
  CA: ['canada', 'canadian', 'cad', 'toronto', 'vancouver'],
  AU: ['australia', 'aussie', 'aud', 'sydney', 'melbourne'],
  AE: ['uae', 'dubai', 'abu dhabi', 'aed', 'sharjah'],
  DE: ['germany', 'german', 'berlin'],
  FR: ['france', 'french', 'paris'],
  PK: ['pakistan', 'pkr', 'karachi', 'lahore', 'islamabad'],
  IN: ['india', 'inr', '₹'],
  SA: ['saudi', 'ksa', 'riyadh', 'jeddah', 'sar'],
};

export function isFresh(post: RawPost, now = Date.now()) {
  return now - post.posted_at.getTime() <= MAX_AGE_DAYS * 86_400_000 && post.posted_at.getTime() <= now + 3_600_000;
}

/** A person asking for something, not a seller and not a closed job. */
export function isRequest(post: RawPost, hiringCommunities: string[] = []): boolean {
  const title = post.title ?? '';
  const text = `${title}\n${post.text}`;
  if (post.flair && CLOSED_FLAIR.test(post.flair)) return false;
  if (CLOSED_TITLE.test(title)) return false;
  if (SELL.test(text)) return false;
  const hiringRoom = !!post.community && hiringCommunities.some((name) => sameCommunity(name, post.community as string));
  if (hiringRoom && (/\[\s*(hiring|h|task|paid)\s*\]/i.test(title) || /hiring|task/i.test(post.flair ?? ''))) return true;
  return BUY.test(text);
}

function sameCommunity(a: string, b: string) {
  const clean = (value: string) => value.toLowerCase().replace(/^r\//, '').replace(/^#/, '').trim();
  return clean(a) === clean(b);
}

/** True when the word is in the text as a word (or as a phrase for several words). */
export function hasWord(text: string, word: string): boolean {
  const w = word.trim().toLowerCase();
  if (!w) return false;
  const lower = text.toLowerCase();
  if (/[^a-z0-9\s'-]/.test(w)) return lower.includes(w);
  const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  // Plural "s" is allowed, so "portrait" also finds "portraits".
  if (new RegExp(`(^|[^a-z0-9])${escaped}(s|es)?([^a-z0-9]|$)`, 'i').test(lower)) return true;
  // Several words: all of them somewhere in the post, in any order ("digital portrait" finds "a portrait, digital please").
  const parts = w.split(/\s+/).filter((part) => part.length > 2);
  return parts.length > 1 && parts.every((part) => hasWord(lower, part));
}

export function countriesIn(text: string): string[] {
  const lower = ` ${text.toLowerCase()} `;
  return Object.entries(COUNTRY_WORDS)
    .filter(([, words]) =>
      words.some((word) =>
        /^[a-z.]+$/.test(word) ? new RegExp(`[^a-z]${word.replace(/\./g, '\\.')}[^a-z]`).test(lower) : lower.includes(word),
      ),
    )
    .map(([code]) => code);
}

export function budgetOf(text: string): { text: string | null; min: number | null } {
  const money =
    /(?:(?:US|CA|AU)?\$|£|€|USD\s?|GBP\s?|EUR\s?|AUD\s?|CAD\s?|AED\s?|PKR\s?|Rs\.?\s?)\s?(\d[\d,]*(?:\.\d+)?)(k\b)?(?:\s?(?:-|–|to)\s?(?:(?:US)?\$|£|€)?\s?(\d[\d,]*(?:\.\d+)?)(k\b)?)?|(\d[\d,]*(?:\.\d+)?)(k\b)?\s?(?:-|–|to)?\s?(\d[\d,]*(?:\.\d+)?)?(k\b)?\s?(?:usd|dollars|gbp|pounds|eur|euros|aud|cad|aed|pkr|rupees)\b/i;
  const found = text.match(money);
  if (!found) return { text: null, min: null };
  const head = found[0];
  const symbol = /£|gbp|pound/i.test(head) ? '£' : /€|eur/i.test(head) ? '€' : /aed/i.test(head) ? 'AED ' : /pkr|rs|rupee/i.test(head) ? 'Rs ' : '$';
  const num = (value: string | undefined, k: string | undefined) => (value ? Number(value.replace(/,/g, '')) * (k ? 1000 : 1) : 0);
  const low = num(found[1] ?? found[5], found[2] ?? found[6]);
  const high = num(found[3] ?? found[7], found[4] ?? found[8]);
  if (!low || !Number.isFinite(low)) return { text: null, min: null };
  return { text: high > low ? `${symbol}${low} - ${symbol}${high}` : `${symbol}${low}`, min: low };
}

/**
 * 0 to 100. A request is needed before anything counts. Then: words of the brand (up to 50),
 * a budget (15), a preferred country (15), a fresh post (10), a [Hiring] room (10).
 * Returns null when the post is not for this brand.
 */
export function scorePost(post: RawPost, rules: ProfileRules, now = Date.now()): Scored | null {
  if (!isFresh(post, now)) return null;
  if (!isRequest(post, rules.hiring_communities)) return null;
  const text = `${post.title ?? ''}\n${post.text}`;
  if (rules.exclude.some((word) => hasWord(text, word))) return null;
  const matched = unique(rules.keywords.filter((word) => hasWord(text, word)));
  if (!matched.length) return null;
  const countries = countriesIn(text);
  const budget = budgetOf(text);
  const hiringRoom = !!post.community && rules.hiring_communities.some((name) => sameCommunity(name, post.community as string));
  let score = 30 + Math.min(50, matched.length * 15);
  if (budget.min) score += 15;
  if (rules.countries.length && countries.some((code) => rules.countries.includes(code))) score += 15;
  const hours = (now - post.posted_at.getTime()) / 3_600_000;
  if (hours <= 24) score += 10;
  else if (hours > 72) score -= 10;
  if (hiringRoom) score += 10;
  score = Math.max(0, Math.min(100, Math.round(score)));
  if (score < rules.min_score) return null;
  return { score, matched, countries, budget_text: budget.text, budget_min: budget.min };
}

export function unique(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const clean = value.trim();
    const key = clean.toLowerCase();
    if (clean && !seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

/** Cleans a list the admin typed: trims, drops empties and repeats, keeps it short. */
export function cleanList(values: unknown, max = 30, maxLength = 60): string[] {
  const list = Array.isArray(values) ? values : typeof values === 'string' ? values.split(/[\n,]/) : [];
  return unique(list.map((value) => String(value ?? '').slice(0, maxLength))).slice(0, max);
}

export function cleanSubreddit(value: string): string {
  return value.trim().replace(/^\/?r\//i, '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 30);
}

export function cleanTag(value: string): string {
  return value.trim().replace(/^#/, '').replace(/\s+/g, ' ').slice(0, 40);
}

export interface ProfileDraft {
  summary: string;
  keywords: string[];
  phrases: string[];
  subreddits: string[];
  tumblr_tags: string[];
  exclude: string[];
}

const ART_DRAFT: ProfileDraft = {
  summary: 'Custom hand-made artwork: portraits from photos, pet portraits, couple and family portraits, illustrations.',
  keywords: ['portrait', 'commission', 'artist', 'illustration', 'drawing', 'painting', 'sketch', 'pet portrait', 'character art', 'illustrator'],
  phrases: ['looking for an artist', 'looking to commission', 'want to commission a portrait', 'need an illustrator', 'commission a pet portrait'],
  subreddits: ['HungryArtists', 'commissions', 'artcommissions', 'hireanartist', 'starvingartists'],
  tumblr_tags: ['looking for artist', 'commission request', 'artist wanted'],
  exclude: ['nsfw', 'free', 'for exposure', 'unpaid', 'ai art', 'ai generated'],
};

const WEBSITE_DRAFT: ProfileDraft = {
  summary: 'Websites, online shops and digital products for businesses.',
  keywords: ['website', 'web designer', 'web developer', 'landing page', 'shopify', 'wordpress', 'online store', 'web design', 'ecommerce'],
  phrases: ['need a website', 'looking for a web developer', 'looking for a web designer', 'need someone to build a website'],
  subreddits: ['forhire', 'DesignJobs', 'smallbusiness'],
  tumblr_tags: ['web design', 'looking for web designer'],
  exclude: ['nsfw', 'free', 'unpaid', 'equity only'],
};

/** A first profile before the admin or the AI writes a better one. */
export function defaultDraft(brand: { name: string; sells: string; website_url?: string | null }, productNames: string[]): ProfileDraft {
  if (brand.sells === 'ART') return { ...ART_DRAFT };
  const words = /web|site|digital|design|solution|agency|studio/i.test(`${brand.name} ${brand.website_url ?? ''}`) && !productNames.length;
  if (words) return { ...WEBSITE_DRAFT };
  const keywords = unique(productNames.flatMap((name) => name.toLowerCase().split(/[^a-z0-9]+/)).filter((word) => word.length > 3)).slice(0, 12);
  return {
    summary: productNames.length ? `Sells ${productNames.slice(0, 5).join(', ')}.` : `${brand.name} products.`,
    keywords,
    phrases: keywords.slice(0, 4).map((word) => `where can i buy ${word}`),
    subreddits: [],
    tumblr_tags: [],
    exclude: ['nsfw', 'free'],
  };
}

/** What the AI fills in when the admin presses "Suggest". */
export const PROFILE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'keywords', 'phrases', 'subreddits', 'tumblr_tags', 'exclude'],
  properties: {
    summary: { type: 'string' },
    keywords: { type: 'array', items: { type: 'string' } },
    phrases: { type: 'array', items: { type: 'string' } },
    subreddits: { type: 'array', items: { type: 'string' } },
    tumblr_tags: { type: 'array', items: { type: 'string' } },
    exclude: { type: 'array', items: { type: 'string' } },
  },
};

export function profilePrompt(): string {
  return [
    'You help a small business find people who are asking, in public posts, for what the business sells.',
    'Read the business description and fill these lists in English:',
    'summary: one sentence, what the business sells.',
    'keywords: 6 to 12 short words or phrases that a buyer post would contain (product or service names, such as "portrait", "logo", "hair oil"). No generic words like "help" or "need".',
    'phrases: 3 to 6 short searches that find buyer posts, the way buyers write them, such as "looking for an artist" or "need a website for my shop".',
    'subreddits: 0 to 6 real, active subreddit names (without r/) where people post requests to hire or buy this, such as HungryArtists or forhire. Leave empty when none fit.',
    'tumblr_tags: 0 to 4 Tumblr tags buyers use for requests.',
    'exclude: words that mean the post is not a paying buyer, such as "free", "unpaid", "nsfw".',
    'Only use what fits the business. Never invent products it does not sell.',
  ].join('\n');
}
