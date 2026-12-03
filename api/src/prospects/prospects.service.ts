import { BadRequestException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.decorators';
import { AiService } from '../bot/ai.service';
import { decryptJson, encryptJson } from '../common/crypto';
import { LeadsService } from '../leads/leads.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  cleanList,
  cleanSubreddit,
  cleanTag,
  defaultDraft,
  isFresh,
  isRequest,
  MAX_AGE_DAYS,
  PROFILE_SCHEMA,
  profilePrompt,
  ProfileDraft,
  PROSPECT_SOURCES,
  ProspectSource,
  RawPost,
  scorePost,
} from './prospect-rules';
import {
  blueskySearch,
  REDDIT_PAUSE_MS,
  redditSearch,
  redditSubreddit,
  resetBlueskySession,
  sleep,
  SourceError,
  tumblrTagged,
} from './prospect-sources';

export interface ProfileInput {
  enabled: boolean;
  summary: string | null;
  keywords: string[];
  phrases: string[];
  subreddits: string[];
  tumblr_tags: string[];
  exclude: string[];
  countries: string[];
  sources: string[];
  min_score: number;
}

export interface SettingsInput {
  bluesky_handle: string | null;
  bluesky_password?: string | null;
  tumblr_key?: string | null;
  scan_minutes: number;
}

export interface ProspectQuery {
  brand_id?: string;
  status?: string;
  source?: string;
  country?: string;
  min_score?: number;
  q?: string;
  page?: number;
}

export interface Secrets {
  bluesky_password?: string;
  tumblr_key?: string;
}

export interface SourceStatus {
  ok: boolean;
  at: string;
  error?: string | null;
}

const PAGE_SIZE = 50;
const STATUSES = ['NEW', 'SENT', 'IGNORED'];
/** Old requests are removed after this many days, unless they became a chat. */
const KEEP_DAYS = 30;
/** At most this many searches per source in one round, so the sites are not flooded. */
const MAX_SUBREDDITS = 8;
const MAX_PHRASES = 6;
const MAX_TAGS = 4;

const draftSchema = z.object({
  summary: z.string().max(300).catch(''),
  keywords: z.array(z.string()).catch([]),
  phrases: z.array(z.string()).catch([]),
  subreddits: z.array(z.string()).catch([]),
  tumblr_tags: z.array(z.string()).catch([]),
  exclude: z.array(z.string()).catch([]),
});

/**
 * Phase 15: Interested People. Finds public posts where people ask for what a brand sells,
 * scores them, and lets the team turn one into a chat in the inbox. It never writes to anyone:
 * a person on the team replies to each request themselves.
 */
@Injectable()
export class ProspectsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ProspectsService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly ai: AiService,
    private readonly leads: LeadsService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.PROSPECTS_OFF === 'true') return;
    // The first round waits a little, so the bot starts quickly.
    this.timer = setInterval(() => void this.tick(), Number(process.env.PROSPECT_TICK_MS ?? 5 * 60_000));
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  // ---------- Settings ----------

  private async settingsRow() {
    return (
      (await this.prisma.prospectSettings.findUnique({ where: { id: 1 } })) ??
      (await this.prisma.prospectSettings.create({ data: { id: 1 } }))
    );
  }

  private secrets(row: { secrets_encrypted: string | null }): Secrets {
    if (!row.secrets_encrypted) return {};
    try {
      return decryptJson<Secrets>(row.secrets_encrypted);
    } catch {
      return {};
    }
  }

  async settings() {
    const row = await this.settingsRow();
    const secrets = this.secrets(row);
    return {
      bluesky_handle: row.bluesky_handle,
      has_bluesky_password: !!secrets.bluesky_password,
      has_tumblr_key: !!secrets.tumblr_key,
      scan_minutes: row.scan_minutes,
      source_status: (row.source_status ?? {}) as unknown as Record<string, SourceStatus>,
    };
  }

  async saveSettings(input: SettingsInput, actorId: string) {
    const row = await this.settingsRow();
    const secrets = this.secrets(row);
    // An empty box keeps the saved key. A dash or "clear" removes it.
    if (input.bluesky_password !== undefined && input.bluesky_password !== null && input.bluesky_password !== '') {
      if (input.bluesky_password === '-') delete secrets.bluesky_password;
      else secrets.bluesky_password = input.bluesky_password.trim();
    }
    if (input.tumblr_key !== undefined && input.tumblr_key !== null && input.tumblr_key !== '') {
      if (input.tumblr_key === '-') delete secrets.tumblr_key;
      else secrets.tumblr_key = input.tumblr_key.trim();
    }
    const handle = input.bluesky_handle?.trim().replace(/^@/, '') || null;
    await this.prisma.prospectSettings.update({
      where: { id: 1 },
      data: {
        bluesky_handle: handle,
        scan_minutes: Math.max(30, Math.min(24 * 60, Math.round(input.scan_minutes))),
        secrets_encrypted: Object.keys(secrets).length ? encryptJson(secrets) : null,
      },
    });
    resetBlueskySession();
    await this.audit.record({ actorId, action: 'prospects.settings_saved', entityType: 'prospect_settings', entityId: '1', details: { bluesky: !!handle, tumblr: !!secrets.tumblr_key } });
    return this.settings();
  }

  // ---------- Profiles ----------

  private async brandFacts(brandId: string) {
    const brand = await this.prisma.brand.findUnique({ where: { id: brandId } });
    if (!brand) throw new NotFoundException('Brand not found.');
    const products = await this.prisma.catalogItem.findMany({ where: { brand_id: brandId }, select: { name: true, description: true }, orderBy: { sort: 'asc' }, take: 30 });
    const docs = await this.prisma.kbDocument.findMany({ where: { brand_id: brandId }, select: { title: true, body: true }, take: 10 });
    return { brand, products, docs };
  }

  async profile(brandId: string) {
    const { brand, products } = await this.brandFacts(brandId);
    const row = await this.prisma.prospectProfile.findUnique({ where: { brand_id: brandId } });
    const counts = await this.prisma.prospect.groupBy({ by: ['status'], where: { brand_id: brandId }, _count: { _all: true } });
    const count = Object.fromEntries(STATUSES.map((status) => [status, counts.find((item) => item.status === status)?._count._all ?? 0]));
    if (row) return { brand: { id: brand.id, name: brand.name, sells: brand.sells }, saved: true, profile: row, counts: count };
    // Not saved yet: a first draft from what the brand sells. Nothing is searched until it is saved.
    const draft = defaultDraft(brand, products.map((item) => item.name));
    return {
      brand: { id: brand.id, name: brand.name, sells: brand.sells },
      saved: false,
      profile: {
        brand_id: brandId,
        enabled: true,
        ...draft,
        countries: [],
        sources: [...PROSPECT_SOURCES],
        min_score: 40,
        last_scan_at: null,
        last_found: null,
        last_error: null,
      },
      counts: count,
    };
  }

  async saveProfile(brandId: string, input: ProfileInput, actorId: string) {
    await this.brandFacts(brandId);
    const keywords = cleanList(input.keywords, 30, 60);
    if (!keywords.length) throw new BadRequestException('Add at least one keyword, such as portrait or website.');
    const data = {
      enabled: input.enabled,
      summary: input.summary?.trim().slice(0, 300) || null,
      keywords,
      phrases: cleanList(input.phrases, 12, 80),
      subreddits: cleanList(input.subreddits.map(cleanSubreddit), 15, 30),
      tumblr_tags: cleanList(input.tumblr_tags.map(cleanTag), 10, 40),
      exclude: cleanList(input.exclude, 30, 40),
      countries: cleanList(input.countries.map((code) => code.trim().toUpperCase()), 20, 2).filter((code) => /^[A-Z]{2}$/.test(code)),
      sources: input.sources.filter((source): source is ProspectSource => (PROSPECT_SOURCES as readonly string[]).includes(source)),
      min_score: Math.max(0, Math.min(100, Math.round(input.min_score))),
    };
    await this.prisma.prospectProfile.upsert({ where: { brand_id: brandId }, create: { brand_id: brandId, ...data }, update: data });
    await this.audit.record({ actorId, action: 'prospects.profile_saved', entityType: 'brand', entityId: brandId, details: { keywords: keywords.length, sources: data.sources } });
    return this.profile(brandId);
  }

  /** The AI reads the brand (name, website, products, knowledge) and suggests the lists. Not saved. */
  async suggest(brandId: string): Promise<ProfileDraft> {
    const { brand, products, docs } = await this.brandFacts(brandId);
    const config = await this.ai.config();
    if (!this.ai.isReady(config)) throw new BadRequestException('The AI is off. Turn it on in Settings, Bot AI, or fill the lists yourself.');
    const facts = [
      `Business name: ${brand.name}`,
      `Type: ${brand.sells === 'ART' ? 'custom commissioned artwork (made to order)' : 'products or services'}`,
      brand.website_url ? `Website: ${brand.website_url}` : '',
      brand.bot_notes ? `Notes: ${brand.bot_notes.slice(0, 800)}` : '',
      products.length ? `Products: ${products.map((item) => `${item.name}${item.description ? ` (${item.description.slice(0, 80)})` : ''}`).join('; ')}` : '',
      docs.length ? `Knowledge: ${docs.map((doc) => `${doc.title}: ${doc.body.slice(0, 300)}`).join(' | ')}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    try {
      const draft = await this.ai.read(profilePrompt(), [{ role: 'user', content: facts }], PROFILE_SCHEMA, (value) => draftSchema.parse(value));
      return {
        summary: draft.summary,
        keywords: cleanList(draft.keywords, 15, 60),
        phrases: cleanList(draft.phrases, 8, 80),
        subreddits: cleanList(draft.subreddits.map(cleanSubreddit), 8, 30),
        tumblr_tags: cleanList(draft.tumblr_tags.map(cleanTag), 5, 40),
        exclude: cleanList(draft.exclude, 15, 40),
      };
    } catch (error) {
      await this.ai.recordFailure(error).catch(() => undefined);
      throw new BadRequestException(`The AI could not suggest lists: ${error instanceof Error ? error.message.slice(0, 160) : 'unknown error'}`);
    }
  }

  // ---------- Scanning ----------

  /** Every few minutes: scans the brands whose last round is older than the chosen time. */
  async tick() {
    if (this.running) return;
    const settings = await this.settingsRow().catch(() => null);
    if (!settings) return;
    const due = new Date(Date.now() - settings.scan_minutes * 60_000);
    const profiles = await this.prisma.prospectProfile.findMany({
      where: { enabled: true, brand: { active: true }, OR: [{ last_scan_at: null }, { last_scan_at: { lt: due } }] },
      select: { brand_id: true },
    });
    if (!profiles.length) return;
    await this.scan(profiles.map((profile) => profile.brand_id)).catch((error: unknown) => {
      this.logger.error(`Interested People round failed: ${error instanceof Error ? error.message : 'unknown'}`);
    });
  }

  /** Scans now for one brand (the Scan now button). */
  async scanBrand(brandId: string, actorId: string) {
    const profile = await this.prisma.prospectProfile.findUnique({ where: { brand_id: brandId } });
    if (!profile) throw new BadRequestException('Save the lists first.');
    if (this.running) throw new BadRequestException('A search is already running. Try again in a minute.');
    const result = await this.scan([brandId]);
    await this.audit.record({ actorId, action: 'prospects.scanned', entityType: 'brand', entityId: brandId, details: result[brandId] ?? {} });
    return { ...(result[brandId] ?? { found: 0, requests: 0, matched: 0, added: 0, errors: [] }), profile: await this.profile(brandId) };
  }

  private async scan(brandIds: string[]) {
    this.running = true;
    const results: Record<string, { found: number; requests: number; matched: number; added: number; errors: string[] }> = {};
    try {
      const settings = await this.settingsRow();
      const secrets = this.secrets(settings);
      const login = settings.bluesky_handle && secrets.bluesky_password ? { handle: settings.bluesky_handle, password: secrets.bluesky_password } : null;
      const status = { ...((settings.source_status ?? {}) as unknown as Record<string, SourceStatus>) };
      // One fetch per subreddit, phrase or tag in a round, shared by all brands.
      const cache = new Map<string, Promise<RawPost[]>>();
      let redditCalls = 0;
      const worked = new Set<ProspectSource>();
      const failed = new Set<ProspectSource>();
      const fetchOnce = (key: string, load: () => Promise<RawPost[]>) => {
        if (!cache.has(key)) cache.set(key, load());
        return cache.get(key) as Promise<RawPost[]>;
      };
      const reddit = async (key: string, load: () => Promise<RawPost[]>) =>
        fetchOnce(key, async () => {
          if (redditCalls++) await sleep(REDDIT_PAUSE_MS);
          return load();
        });

      for (const brandId of brandIds) {
        const profile = await this.prisma.prospectProfile.findUnique({ where: { brand_id: brandId } });
        if (!profile) continue;
        const errors: string[] = [];
        const posts: RawPost[] = [];
        const take = async (source: ProspectSource, key: string, load: () => Promise<RawPost[]>) => {
          try {
            posts.push(...(await load()));
            worked.add(source);
            status[source] = { ok: true, at: new Date().toISOString(), error: failed.has(source) ? (status[source]?.error ?? null) : null };
          } catch (error) {
            const message = `${source === 'REDDIT' ? 'Reddit' : source === 'BLUESKY' ? 'Bluesky' : 'Tumblr'} ${error instanceof SourceError ? error.message : 'failed'} (${key})`;
            errors.push(message);
            failed.add(source);
            // A source counts as working when at least one search of this round worked.
            status[source] = { ok: worked.has(source), at: new Date().toISOString(), error: message };
          }
        };
        const sources = profile.sources as ProspectSource[];
        if (sources.includes('REDDIT')) {
          for (const name of profile.subreddits.slice(0, MAX_SUBREDDITS)) await take('REDDIT', `r/${name}`, () => reddit(`r:${name.toLowerCase()}`, () => redditSubreddit(name)));
          // Without subreddits, the phrases search all of Reddit.
          if (!profile.subreddits.length) {
            for (const phrase of profile.phrases.slice(0, 3)) await take('REDDIT', phrase, () => reddit(`rs:${phrase.toLowerCase()}`, () => redditSearch(phrase)));
          }
        }
        if (sources.includes('BLUESKY')) {
          for (const phrase of profile.phrases.slice(0, MAX_PHRASES)) await take('BLUESKY', phrase, () => fetchOnce(`b:${phrase.toLowerCase()}`, () => blueskySearch(phrase, login)));
        }
        if (sources.includes('TUMBLR')) {
          if (!secrets.tumblr_key) {
            if (profile.tumblr_tags.length) errors.push('Tumblr needs an API key (Settings below).');
          } else {
            for (const tag of profile.tumblr_tags.slice(0, MAX_TAGS)) await take('TUMBLR', `#${tag}`, () => fetchOnce(`t:${tag.toLowerCase()}`, () => tumblrTagged(tag, secrets.tumblr_key as string)));
          }
        }
        const stats = await this.store(brandId, profile, posts);
        const added = stats.added;
        results[brandId] = { found: posts.length, requests: stats.requests, matched: stats.matched, added, errors };
        await this.prisma.prospectProfile.update({
          where: { brand_id: brandId },
          data: { last_scan_at: new Date(), last_found: added, last_error: errors.length ? errors.slice(0, 3).join(' | ').slice(0, 500) : null },
        });
      }
      await this.prisma.prospectSettings.update({ where: { id: 1 }, data: { source_status: status as unknown as Prisma.InputJsonValue } });
      // Old requests that nobody acted on are removed.
      await this.prisma.prospect.deleteMany({ where: { status: { in: ['NEW', 'IGNORED'] }, created_at: { lt: new Date(Date.now() - KEEP_DAYS * 86_400_000) } } });
    } finally {
      this.running = false;
    }
    return results;
  }

  /** Scores the posts for one brand and saves the good ones. Counts what was read, asked and matched, so the page can explain a zero. */
  private async store(
    brandId: string,
    profile: { keywords: string[]; exclude: string[]; countries: string[]; min_score: number; subreddits: string[] },
    posts: RawPost[],
  ) {
    const rules = { keywords: profile.keywords, exclude: profile.exclude, countries: profile.countries, min_score: profile.min_score, hiring_communities: profile.subreddits };
    const seen = new Set<string>();
    const rows: Prisma.ProspectCreateManyInput[] = [];
    let requests = 0;
    for (const post of posts) {
      const key = `${post.source}:${post.external_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (isFresh(post) && isRequest(post, rules.hiring_communities)) requests++;
      const scored = scorePost(post, rules);
      if (!scored) continue;
      rows.push({
        brand_id: brandId,
        source: post.source,
        external_id: post.external_id.slice(0, 300),
        author: post.author.slice(0, 120),
        author_url: post.author_url?.slice(0, 500) ?? null,
        title: post.title?.slice(0, 300) ?? null,
        text: post.text.slice(0, 4000),
        url: post.url.slice(0, 500),
        community: post.community?.slice(0, 120) ?? null,
        budget_text: scored.budget_text,
        budget_min: scored.budget_min,
        countries: scored.countries,
        matched: scored.matched,
        score: scored.score,
        posted_at: post.posted_at,
      });
    }
    if (!rows.length) return { requests, matched: 0, added: 0 };
    const result = await this.prisma.prospect.createMany({ data: rows, skipDuplicates: true });
    return { requests, matched: rows.length, added: result.count };
  }

  // ---------- The list ----------

  async list(query: ProspectQuery) {
    const where: Prisma.ProspectWhereInput = {
      posted_at: { gte: new Date(Date.now() - KEEP_DAYS * 86_400_000) },
    };
    if (query.brand_id) where.brand_id = query.brand_id;
    if (query.status && STATUSES.includes(query.status)) where.status = query.status;
    if (query.source && (PROSPECT_SOURCES as readonly string[]).includes(query.source)) where.source = query.source;
    if (query.country) where.countries = { has: query.country.toUpperCase() };
    if (query.min_score) where.score = { gte: query.min_score };
    if (query.q?.trim()) {
      const q = query.q.trim();
      where.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { text: { contains: q, mode: 'insensitive' } },
        { author: { contains: q, mode: 'insensitive' } },
      ];
    }
    const page = Math.max(1, query.page ?? 1);
    const statusWhere = { ...where };
    delete statusWhere.status;
    const [rows, total, byStatus] = await Promise.all([
      this.prisma.prospect.findMany({
        where,
        orderBy: query.status === 'NEW' || !query.status ? [{ score: 'desc' }, { posted_at: 'desc' }] : [{ acted_at: 'desc' }, { posted_at: 'desc' }],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        include: { brand: { select: { id: true, name: true, color: true } } },
      }),
      this.prisma.prospect.count({ where }),
      this.prisma.prospect.groupBy({ by: ['status'], where: statusWhere, _count: { _all: true } }),
    ]);
    return {
      rows,
      total,
      page,
      pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
      counts: Object.fromEntries(STATUSES.map((status) => [status, byStatus.find((item) => item.status === status)?._count._all ?? 0])),
      max_age_days: MAX_AGE_DAYS,
    };
  }

  /** Turns a request into a chat in the inbox, so the bot can draft the reply and the sale is tracked. */
  async send(user: AuthUser, id: string) {
    const prospect = await this.prisma.prospect.findUnique({ where: { id } });
    if (!prospect) throw new NotFoundException('Not found.');
    if (prospect.status === 'SENT' && prospect.lead_id) return { lead_id: prospect.lead_id };
    const text = [prospect.title, prospect.text, `Post: ${prospect.url}`].filter(Boolean).join('\n\n').slice(0, 4000);
    const lead = await this.leads.logOutsideChat(user, {
      channel: 'MANUAL',
      source: prospect.source.toLowerCase(),
      handle: prospect.author,
      name: prospect.author,
      text,
    });
    await this.prisma.lead.update({
      where: { id: lead.id },
      data: { brand_id: prospect.brand_id, ...(prospect.countries.length === 1 ? { country: prospect.countries[0] } : {}) },
    });
    await this.prisma.prospect.update({ where: { id }, data: { status: 'SENT', lead_id: lead.id, acted_by: user.id, acted_at: new Date() } });
    await this.audit.record({ actorId: user.id, action: 'prospects.sent_to_inbox', entityType: 'lead', entityId: lead.id, details: { source: prospect.source, url: prospect.url } });
    return { lead_id: lead.id };
  }

  async setStatus(user: AuthUser, id: string, status: 'NEW' | 'IGNORED') {
    const prospect = await this.prisma.prospect.findUnique({ where: { id } });
    if (!prospect) throw new NotFoundException('Not found.');
    if (prospect.status === 'SENT') throw new BadRequestException('This person is already a chat in the inbox.');
    await this.prisma.prospect.update({ where: { id }, data: { status, acted_by: user.id, acted_at: new Date() } });
    return { ok: true };
  }
}
