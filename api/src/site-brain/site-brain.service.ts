import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AiService } from '../bot/ai.service';
import { KnowledgeService } from '../bot/knowledge.service';
import type { KnowledgeInput } from '../bot/knowledge.service';
import { PrismaService } from '../prisma/prisma.service';
import { fetchJson, fetchText, siteUrl } from './site-fetch';
import { PageRenderer } from './site-render';
import {
  allowedByRobots,
  checkItem,
  cleanText,
  extractLinks,
  isWooCommerce,
  needsBrowser,
  isWordPress,
  itemDocument,
  itemKey,
  jsonLdStore,
  MAP_PROMPT,
  MAP_SCHEMA,
  MAX_PAGES,
  normalizeUrl,
  pageBatches,
  pageItem,
  pageTitle,
  parseMapAnswer,
  parseRobots,
  parseShopifyStore,
  parseSitemap,
  parseWooProducts,
  parseWpPages,
  sameSite,
  SECTIONS,
  skippable,
  storeItem,
  toSection,
  wordCount,
} from './site-rules';
import type { MapItemDraft, StoreProduct } from './site-rules';

const REFRESH_DAYS = 7;
const PARALLEL = 4;

export interface SiteInput {
  url: string;
  brand_id: string | null;
  auto_refresh?: boolean;
}

export interface ItemPatch {
  section?: string;
  title?: string;
  summary?: string;
  facts?: string[];
  price?: string | null;
  hidden?: boolean;
}

interface ReadPage {
  url: string;
  title: string | null;
  method: string;
  words: number;
  status: 'ok' | 'thin' | 'failed' | 'skipped';
  error: string | null;
  text: string;
}

interface Pending {
  section?: string;
  summary: string;
  facts: string[];
  price: string | null;
  reason: string;
}

/**
 * Phase 17: Website Brain. Reads a whole website (sitemap, menu, WordPress, Shopify and WooCommerce shops,
 * and JavaScript pages in a browser), builds a map with fixed sections, checks every number against the page,
 * and writes each entry to the knowledge base for the brand. Price changes found later wait for a person.
 */
@Injectable()
export class SiteBrainService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(SiteBrainService.name);
  private timer?: NodeJS.Timeout;
  private readonly running = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
    private readonly knowledge: KnowledgeService,
    private readonly audit: AuditService,
  ) {}

  async onModuleInit() {
    // A reading stopped by closing the bot never finishes by itself.
    await this.prisma.siteSource
      .updateMany({ where: { status: 'reading' }, data: { status: 'failed', progress: null, error: 'Stopped when the bot was closed. Press Read again.' } })
      .catch(() => undefined);
    this.timer = setInterval(() => void this.tick().catch(() => undefined), Number(process.env.SITE_TICK_MS ?? 60 * 60_000));
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Every hour: websites not read for 7 days are read again, one at a time. */
  async tick() {
    if (this.running.size) return;
    const due = await this.prisma.siteSource.findFirst({
      where: { auto_refresh: true, status: { not: 'reading' }, next_read_at: { lte: new Date() } },
      orderBy: { next_read_at: 'asc' },
    });
    if (due) await this.startRead(due.id, null);
  }

  // ---------- Screens ----------

  async list(brandId?: string) {
    const rows = await this.prisma.siteSource.findMany({
      where: brandId ? { brand_id: brandId } : {},
      orderBy: { created_at: 'desc' },
      include: { brand: { select: { id: true, name: true, color: true } }, _count: { select: { items: true, pages: true } } },
    });
    const pending = await this.prisma.siteMapItem.groupBy({ by: ['source_id'], where: { pending_json: { not: Prisma.DbNull } }, _count: { _all: true } });
    const pendingBy = new Map(pending.map((row) => [row.source_id, row._count._all]));
    return rows.map(({ _count, ...row }) => ({ ...row, item_count: _count.items, page_count: _count.pages, pending_count: pendingBy.get(row.id) ?? 0 }));
  }

  async detail(id: string) {
    const source = await this.prisma.siteSource.findUnique({
      where: { id },
      include: { brand: { select: { id: true, name: true, color: true } } },
    });
    if (!source) throw new NotFoundException('Website not found.');
    const [pages, items] = await Promise.all([
      this.prisma.sitePage.findMany({ where: { source_id: id }, select: { id: true, url: true, title: true, method: true, words: true, status: true, error: true, read_at: true }, orderBy: { url: 'asc' } }),
      this.prisma.siteMapItem.findMany({ where: { source_id: id }, orderBy: [{ position: 'asc' }, { title: 'asc' }] }),
    ]);
    const order = (section: string) => {
      const at = SECTIONS.indexOf(section as (typeof SECTIONS)[number]);
      return at < 0 ? SECTIONS.length : at;
    };
    items.sort((a, b) => order(a.section) - order(b.section) || a.position - b.position);
    return { ...source, pages, items, sections: SECTIONS };
  }

  async create(input: SiteInput, actorId: string) {
    const url = siteUrl(input.url);
    if (!url) throw new BadRequestException('Use a public website address that starts with https://');
    const address = normalizeUrl(url.toString()) as string;
    if (input.brand_id && !(await this.prisma.brand.findUnique({ where: { id: input.brand_id }, select: { id: true } }))) {
      throw new BadRequestException('Choose a brand that exists.');
    }
    const same = await this.prisma.siteSource.findFirst({ where: { url: address, brand_id: input.brand_id } });
    if (same) throw new BadRequestException('This website is already added for this brand.');
    const source = await this.prisma.siteSource.create({ data: { url: address, brand_id: input.brand_id, auto_refresh: input.auto_refresh ?? true } });
    await this.audit.record({ actorId, action: 'site.added', entityType: 'site_source', entityId: source.id, details: { url: address } });
    await this.startRead(source.id, actorId);
    return this.detail(source.id);
  }

  async update(id: string, input: { brand_id?: string | null; auto_refresh?: boolean }, actorId: string) {
    const source = await this.ensure(id);
    if (input.brand_id && !(await this.prisma.brand.findUnique({ where: { id: input.brand_id }, select: { id: true } }))) {
      throw new BadRequestException('Choose a brand that exists.');
    }
    await this.prisma.siteSource.update({ where: { id }, data: { brand_id: input.brand_id === undefined ? undefined : input.brand_id, auto_refresh: input.auto_refresh } });
    if (input.brand_id !== undefined && input.brand_id !== source.brand_id) await this.syncSource(id);
    await this.audit.record({ actorId, action: 'site.updated', entityType: 'site_source', entityId: id, details: input });
    return this.detail(id);
  }

  async remove(id: string, actorId: string) {
    await this.ensure(id);
    await this.prisma.siteSource.delete({ where: { id } });
    await this.audit.record({ actorId, action: 'site.removed', entityType: 'site_source', entityId: id });
    return { ok: true };
  }

  /** Starts a reading in the background. The screen asks for progress. */
  async startRead(id: string, actorId: string | null) {
    const source = await this.ensure(id);
    if (source.status === 'reading' || this.running.has(id)) throw new BadRequestException('This website is being read now. Wait a minute.');
    this.running.add(id);
    await this.prisma.siteSource.update({ where: { id }, data: { status: 'reading', progress: 'Starting', error: null } });
    void this.read(id)
      .then(async (result) => {
        await this.audit.record({ actorId, action: 'site.read', entityType: 'site_source', entityId: id, details: result });
      })
      .catch(async (error) => {
        const message = error instanceof Error ? error.message : 'The website could not be read.';
        this.log.warn(`Website ${source.url}: ${message}`);
        await this.prisma.siteSource
          .update({ where: { id }, data: { status: 'failed', progress: null, error: message.slice(0, 300), next_read_at: new Date(Date.now() + 24 * 3600_000) } })
          .catch(() => undefined);
      })
      .finally(() => this.running.delete(id));
    return { status: 'reading' };
  }

  private async progress(id: string, text: string) {
    await this.prisma.siteSource.update({ where: { id }, data: { progress: text.slice(0, 200) } }).catch(() => undefined);
  }

  // ---------- Reading ----------

  /** The full reading. Exported results are counts only. */
  async read(id: string) {
    const source = await this.ensure(id);
    const renderer = new PageRenderer();
    try {
      await this.progress(id, 'Opening the website');
      const start = await fetchText(source.url);
      const home = normalizeUrl(start.url) as string;
      const origin = new URL(home).origin;
      const notes: string[] = [];

      // 1. robots.txt: pages the owner asked robots not to open are skipped.
      let robots = { disallow: [] as string[], sitemaps: [] as string[] };
      try {
        robots = parseRobots((await fetchText(`${origin}/robots.txt`, 'text/plain', 8_000)).text);
      } catch {
        // No robots.txt: every page may be read.
      }

      // 2. Addresses: the menu first, then the sitemap.
      await this.progress(id, 'Finding the pages (menu and sitemap)');
      const menu = extractLinks(start.text, home).filter((url) => sameSite(url, home));
      const fromSitemap = await this.sitemapUrls(origin, robots.sitemaps, home);
      const queue: string[] = [];
      const seen = new Set<string>();
      const skipped: ReadPage[] = [];
      const add = (url: string) => {
        const clean = normalizeUrl(url);
        if (!clean || seen.has(clean) || !sameSite(clean, home) || skippable(clean)) return;
        seen.add(clean);
        if (!allowedByRobots(clean, robots.disallow)) {
          skipped.push({ url: clean, title: null, method: 'html', words: 0, status: 'skipped', error: 'The website asks robots not to open it (robots.txt).', text: '' });
          return;
        }
        queue.push(clean);
      };
      add(home);
      menu.forEach(add);
      // Short addresses first: main pages before deep blog posts.
      fromSitemap.sort((a, b) => depth(a) - depth(b) || a.length - b.length).forEach(add);

      // 3. Whole shops and WordPress pages straight from their own APIs.
      const wpPages = new Map<string, { title: string; html: string }>();
      if (isWordPress(start.text)) {
        await this.progress(id, 'WordPress found: reading its pages');
        for (const kind of ['pages', 'posts']) {
          try {
            const list = parseWpPages(await fetchJson(`${origin}/wp-json/wp/v2/${kind}?per_page=50&_fields=link,title,content`));
            for (const page of list) {
              if (!sameSite(page.url, home)) continue;
              wpPages.set(page.url, { title: page.title, html: page.html });
              if (kind === 'pages') add(page.url);
            }
          } catch {
            // The REST API can be turned off. The pages are then read one by one.
          }
        }
      }
      const products = await this.storeProducts(start.text, origin, notes);

      // 4. Every page, a few at a time, following new links until the limit.
      const pages: ReadPage[] = [];
      let index = 0;
      const worker = async () => {
        while (index < queue.length) {
          if (index >= MAX_PAGES) break;
          const url = queue[index++];
          const page = await this.readOne(url, url === home ? start : null, wpPages, renderer, products);
          pages.push(page);
          if (page.status !== 'failed' && page.links) page.links.forEach(add);
          if (pages.length % 5 === 0) await this.progress(id, `Read ${pages.length} pages`);
        }
      };
      await Promise.all(Array.from({ length: PARALLEL }, () => worker()));
      if (queue.length > MAX_PAGES) notes.push(`Only the first ${MAX_PAGES} pages were read.`);
      if (renderer.problem && pages.some((page) => page.status === 'thin')) notes.push(renderer.problem);

      // 5. Save the pages.
      const allPages = [...pages, ...skipped];
      await this.prisma.$transaction([
        this.prisma.sitePage.deleteMany({ where: { source_id: id, url: { notIn: allPages.map((page) => page.url) } } }),
        ...allPages.map((page) =>
          this.prisma.sitePage.upsert({
            where: { source_id_url: { source_id: id, url: page.url } },
            create: { source_id: id, url: page.url, title: page.title, method: page.method, words: page.words, status: page.status, error: page.error, text: page.text },
            update: { title: page.title, method: page.method, words: page.words, status: page.status, error: page.error, text: page.text, read_at: new Date() },
          }),
        ),
      ]);

      // 6. The map.
      const readable = pages.filter((page) => (page.status === 'ok' || page.status === 'thin') && page.words >= 15);
      const drafts = await this.buildMap(id, readable, products, home, notes);
      const changes = await this.mergeItems(id, drafts, new Set(readable.map((page) => page.url)));
      await this.progress(id, 'Teaching the bot');
      await this.syncSource(id);

      const ok = pages.filter((page) => page.status === 'ok').length;
      if (!ok && !products.length) throw new Error('No page could be read. The website may block robots, or it needs a browser (see the note below).');
      await this.prisma.siteSource.update({
        where: { id },
        data: {
          status: 'ready',
          progress: null,
          error: notes.length ? notes.join(' ').slice(0, 300) : null,
          pages_found: allPages.length,
          last_read_at: new Date(),
          next_read_at: new Date(Date.now() + REFRESH_DAYS * 24 * 3600_000),
        },
      });
      return { pages: allPages.length, ok, items: drafts.length, ...changes };
    } finally {
      await renderer.close();
    }
  }

  private async sitemapUrls(origin: string, listed: string[], home: string): Promise<string[]> {
    const maps = listed.length ? [...listed] : [`${origin}/sitemap.xml`, `${origin}/sitemap_index.xml`, `${origin}/wp-sitemap.xml`];
    const urls: string[] = [];
    const opened = new Set<string>();
    while (maps.length && opened.size < 12 && urls.length < 2000) {
      const address = maps.shift() as string;
      if (opened.has(address) || !sameSite(address, home)) continue;
      opened.add(address);
      try {
        const { urls: found, isIndex } = parseSitemap((await fetchText(address, 'application/xml,text/xml', 10_000)).text);
        if (isIndex) {
          // Page and product sitemaps before blog posts.
          maps.push(...found.sort((a, b) => Number(/post|blog|news|tag|author|categor/i.test(a)) - Number(/post|blog|news|tag|author|categor/i.test(b))));
        } else urls.push(...found);
        if (!listed.length && found.length) break;
      } catch {
        // A missing sitemap is fine: the menu links are enough.
      }
    }
    return urls;
  }

  /** Products with prices from the shop itself: Shopify, WooCommerce, or none. */
  private async storeProducts(html: string, origin: string, notes: string[]): Promise<StoreProduct[]> {
    if (/cdn\.shopify\.com|Shopify\.shop\s*=|shopify-section/i.test(html)) {
      try {
        const currency = html.match(/Shopify\.currency\s*=\s*\{[^}]*"active"\s*:\s*"([A-Z]{3})"/)?.[1] ?? null;
        const products = parseShopifyStore(await fetchJson(`${origin}/products.json?limit=250`), origin, currency);
        if (products.length) notes.push(`Shopify shop: ${products.length} products with prices.`);
        return products;
      } catch {
        return [];
      }
    }
    if (isWooCommerce(html)) {
      try {
        const products = parseWooProducts(await fetchJson(`${origin}/wp-json/wc/store/v1/products?per_page=100`));
        if (products.length) notes.push(`WooCommerce shop: ${products.length} products with prices.`);
        return products;
      } catch {
        return [];
      }
    }
    return [];
  }

  private async readOne(
    url: string,
    already: { text: string; url: string; type: string } | null,
    wpPages: Map<string, { title: string; html: string }>,
    renderer: PageRenderer,
    products: StoreProduct[],
  ): Promise<ReadPage & { links?: string[] }> {
    let html: string;
    try {
      const page = already ?? (await fetchText(url));
      if (page.type && !/html|xml/i.test(page.type)) return { url, title: null, method: 'html', words: 0, status: 'skipped', error: 'Not a web page.', text: '' };
      html = page.text;
    } catch (error) {
      return { url, title: null, method: 'html', words: 0, status: 'failed', error: error instanceof Error ? error.message : 'Could not open.', text: '' };
    }
    const links = extractLinks(html, url);
    for (const product of jsonLdStore(html, url)) {
      if (!products.some((known) => known.title.toLowerCase() === product.title.toLowerCase())) products.push({ ...product, url: product.url ?? url });
    }
    let title = pageTitle(html);
    let text = cleanText(html);
    let method = 'html';
    const wp = wpPages.get(url);
    if (wp) {
      const wpText = cleanText(wp.html);
      if (wordCount(wpText) >= Math.min(30, wordCount(text))) {
        text = wpText;
        title = wp.title || title;
        method = 'wordpress';
      }
    }
    if (method !== 'wordpress' && needsBrowser(html, wordCount(text))) {
      const rendered = await renderer.render(url);
      if (rendered) {
        const renderedText = cleanText(rendered);
        if (wordCount(renderedText) > wordCount(text)) {
          text = renderedText;
          title = pageTitle(rendered) ?? title;
          method = 'render';
          links.push(...extractLinks(rendered, url));
        }
      }
    }
    const words = wordCount(text);
    return { url, title, method, words, status: words < 60 ? 'thin' : 'ok', error: null, text, links };
  }

  /** The AI groups the pages into entries; every number is checked against its page. Without the AI: one entry per page. */
  private async buildMap(id: string, pages: ReadPage[], products: StoreProduct[], home: string, notes: string[]): Promise<MapItemDraft[]> {
    const byUrl = new Map(pages.map((page) => [page.url, page]));
    const drafts: MapItemDraft[] = products.slice(0, 150).map((product) => storeItem(product, home));
    const batches = pageBatches(pages);
    let aiFailed = 0;
    let lastError = '';
    for (const [n, batch] of batches.entries()) {
      await this.progress(id, `Building the map (${n + 1} of ${batches.length})`);
      const content = batch.map((page) => `=== PAGE ${page.url}\nTitle: ${page.title ?? ''}\n${page.text.slice(0, 2200)}`).join('\n\n');
      let items: MapItemDraft[] | null = null;
      try {
        items = await this.ai.read(MAP_PROMPT, [{ role: 'user', content }], MAP_SCHEMA, (value) => parseMapAnswer(value, new Set(batch.map((page) => page.url))));
      } catch (error) {
        aiFailed++;
        lastError = error instanceof Error ? error.message : '';
      }
      const covered = new Set<string>();
      for (const item of items ?? []) {
        const page = byUrl.get(item.source_url);
        const checked = page ? checkItem(item, `${page.title ?? ''}\n${page.text}`) : null;
        if (checked) {
          drafts.push(checked);
          covered.add(checked.source_url);
        }
      }
      // Pages the AI skipped or could not read still teach the bot something.
      for (const page of batch) {
        if (covered.has(page.url)) continue;
        if (page.words < 30) continue;
        const item = pageItem(page);
        if (item) drafts.push(item);
      }
    }
    if (aiFailed) notes.push(`The AI could not help with ${aiFailed} of ${batches.length} parts${lastError ? ` (${lastError.slice(0, 80)})` : ''}, so those pages got a simple map. Read again later.`);
    const unique = new Map<string, MapItemDraft>();
    for (const draft of drafts) if (!unique.has(itemKey(draft))) unique.set(itemKey(draft), draft);
    return [...unique.values()];
  }

  /** Compares the new map with the saved one. Changed prices and edited entries wait for a person. */
  private async mergeItems(id: string, drafts: MapItemDraft[], readUrls: Set<string>) {
    const existing = await this.prisma.siteMapItem.findMany({ where: { source_id: id } });
    const byKey = new Map(existing.map((item) => [itemKey(item), item]));
    const kept = new Set<string>();
    let added = 0;
    let updated = 0;
    let waiting = 0;
    let removed = 0;
    for (const [position, draft] of drafts.entries()) {
      const old = byKey.get(itemKey(draft));
      if (!old) {
        await this.prisma.siteMapItem.create({ data: { source_id: id, position, ...draft } });
        added++;
        continue;
      }
      kept.add(old.id);
      const same = old.summary === draft.summary && old.price === draft.price && old.section === draft.section && JSON.stringify(old.facts) === JSON.stringify(draft.facts);
      if (same) {
        if (old.pending_json) await this.prisma.siteMapItem.update({ where: { id: old.id }, data: { pending_json: Prisma.DbNull } });
        continue;
      }
      const priceChanged = !!old.price && old.price !== draft.price;
      if (old.edited || priceChanged) {
        const pending: Pending = { section: draft.section, summary: draft.summary, facts: draft.facts, price: draft.price, reason: priceChanged ? 'price' : 'edited' };
        await this.prisma.siteMapItem.update({ where: { id: old.id }, data: { pending_json: pending as unknown as Prisma.InputJsonValue } });
        waiting++;
        continue;
      }
      await this.prisma.siteMapItem.update({ where: { id: old.id }, data: { section: draft.section, summary: draft.summary, facts: draft.facts, price: draft.price, origin: draft.origin, position, pending_json: Prisma.DbNull } });
      updated++;
    }
    // Entries of pages that were read again but no longer have them go away. Edited ones stay.
    // When the shop list could not be read this time, its products stay too.
    const storeRead = drafts.some((draft) => draft.origin === 'store');
    for (const old of existing) {
      if (kept.has(old.id) || old.edited || (old.origin === 'store' && !storeRead)) continue;
      if (old.origin !== 'store' && !readUrls.has(old.source_url) && (await this.prisma.sitePage.count({ where: { source_id: id, url: old.source_url, status: 'failed' } }))) continue;
      await this.prisma.siteMapItem.delete({ where: { id: old.id } });
      removed++;
    }
    return { added, updated, waiting, removed };
  }

  // ---------- Knowledge base ----------

  private siteName(url: string) {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return 'Website';
    }
  }

  /** Writes every visible entry of one website to the knowledge base (for its brand). */
  async syncSource(id: string) {
    const items = await this.prisma.siteMapItem.findMany({ where: { source_id: id }, select: { id: true } });
    for (const item of items) await this.syncItem(item.id);
  }

  private async syncItem(itemId: string) {
    const item = await this.prisma.siteMapItem.findUnique({ where: { id: itemId }, include: { source: { select: { url: true, brand_id: true } } } });
    if (!item) return;
    await this.prisma.kbDocument.deleteMany({ where: { map_item_id: itemId } });
    if (item.hidden) return;
    const doc = itemDocument(item, this.siteName(item.source.url));
    const input = { title: doc.title, kind: 'website', body: doc.body, tags: ['website', item.section.toLowerCase()], brand_id: item.source.brand_id, map_item_id: item.id };
    await this.knowledge.create(input as KnowledgeInput);
  }

  // ---------- Map entries ----------

  async updateItem(itemId: string, patch: ItemPatch, actorId: string) {
    const item = await this.prisma.siteMapItem.findUnique({ where: { id: itemId } });
    if (!item) throw new NotFoundException('Map entry not found.');
    const content = patch.title !== undefined || patch.summary !== undefined || patch.facts !== undefined || patch.price !== undefined || patch.section !== undefined;
    await this.prisma.siteMapItem.update({
      where: { id: itemId },
      data: {
        section: patch.section === undefined ? undefined : toSection(patch.section),
        title: patch.title,
        summary: patch.summary,
        facts: patch.facts,
        price: patch.price,
        hidden: patch.hidden,
        edited: content ? true : undefined,
      },
    });
    await this.syncItem(itemId);
    await this.audit.record({ actorId, action: 'site.item_changed', entityType: 'site_map_item', entityId: itemId, details: { fields: Object.keys(patch) } });
    return this.prisma.siteMapItem.findUnique({ where: { id: itemId } });
  }

  async createItem(sourceId: string, patch: ItemPatch, actorId: string) {
    const source = await this.ensure(sourceId);
    if (!patch.title?.trim()) throw new BadRequestException('Give the entry a name.');
    const item = await this.prisma.siteMapItem.create({
      data: {
        source_id: sourceId,
        section: toSection(patch.section),
        title: patch.title.trim(),
        summary: patch.summary ?? '',
        facts: patch.facts ?? [],
        price: patch.price ?? null,
        source_url: source.url,
        origin: 'person',
        edited: true,
        position: 999,
      },
    });
    await this.syncItem(item.id);
    await this.audit.record({ actorId, action: 'site.item_added', entityType: 'site_map_item', entityId: item.id });
    return item;
  }

  async removeItem(itemId: string, actorId: string) {
    const item = await this.prisma.siteMapItem.findUnique({ where: { id: itemId }, select: { id: true } });
    if (!item) throw new NotFoundException('Map entry not found.');
    await this.prisma.siteMapItem.delete({ where: { id: itemId } });
    await this.audit.record({ actorId, action: 'site.item_removed', entityType: 'site_map_item', entityId: itemId });
    return { ok: true };
  }

  /** Accepts (true) or refuses (false) the change found on the last reading. */
  async decide(itemId: string, accept: boolean, actorId: string) {
    const item = await this.prisma.siteMapItem.findUnique({ where: { id: itemId } });
    if (!item) throw new NotFoundException('Map entry not found.');
    const pending = item.pending_json as unknown as Pending | null;
    if (!pending) throw new BadRequestException('Nothing is waiting for this entry.');
    if (accept) {
      await this.prisma.siteMapItem.update({
        where: { id: itemId },
        data: { section: pending.section ? toSection(pending.section) : undefined, summary: pending.summary, facts: pending.facts, price: pending.price, edited: false, pending_json: Prisma.DbNull },
      });
      await this.syncItem(itemId);
    } else {
      await this.prisma.siteMapItem.update({ where: { id: itemId }, data: { pending_json: Prisma.DbNull } });
    }
    await this.audit.record({ actorId, action: accept ? 'site.change_accepted' : 'site.change_refused', entityType: 'site_map_item', entityId: itemId, details: { old_price: item.price, new_price: pending.price } });
    return this.prisma.siteMapItem.findUnique({ where: { id: itemId } });
  }

  // ---------- Test question ----------

  /** What the bot finds for a question, and how it would answer from it. */
  async ask(id: string, question: string) {
    const source = await this.ensure(id);
    const found = await this.knowledge.search(question, 5, source.brand_id);
    let answer: string | null = null;
    let error: string | null = null;
    if (found.length) {
      try {
        answer = await this.ai.read(
          'You answer a customer for a business, using ONLY the notes given. Reply in the language of the question, in 1 to 3 short sentences. If the notes do not answer it, say the team will check and reply. Never invent prices or times.',
          [{ role: 'user', content: `Notes:\n${found.map((text, n) => `[${n + 1}] ${text}`).join('\n\n')}\n\nCustomer question: ${question}` }],
          { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false },
          (value) => {
            const text = (value as { answer?: unknown })?.answer;
            if (typeof text !== 'string' || !text.trim()) throw new Error('No answer');
            return text.trim().slice(0, 1000);
          },
        );
      } catch (problem) {
        error = problem instanceof Error ? problem.message.slice(0, 200) : 'The AI could not answer.';
      }
    }
    return {
      found: found.map((text) => {
        const [first, ...rest] = text.split('\n');
        return { title: first.slice(0, 200), text: rest.join('\n').trim().slice(0, 800) };
      }),
      answer,
      error,
    };
  }

  private async ensure(id: string) {
    const source = await this.prisma.siteSource.findUnique({ where: { id } });
    if (!source) throw new NotFoundException('Website not found.');
    return source;
  }
}

function depth(url: string) {
  try {
    return new URL(url).pathname.split('/').filter(Boolean).length;
  } catch {
    return 9;
  }
}
