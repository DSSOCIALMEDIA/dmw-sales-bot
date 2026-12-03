import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AiService } from '../bot/ai.service';
import { KnowledgeService } from '../bot/knowledge.service';
import type { KnowledgeInput } from '../bot/knowledge.service';
import { PrismaService } from '../prisma/prisma.service';
import { fetchText } from '../site-brain/site-fetch';
import { normalizeUrl } from '../site-brain/site-rules';
import { secretsOf, telegram } from './connector-sender';
import { catalogEntry, deliveryDays, fit, LISTING_LIMITS, LISTING_PLATFORMS, parsePrice, plainVersion, priceText, versionIsSafe } from './hub-rules';
import type { ListingFacts } from './hub-rules';

export const LISTING_STATUSES = ['DRAFT', 'READY', 'PUBLISHED', 'PAUSED'] as const;

export interface ListingInput {
  brand_id: string;
  title: string;
  pitch?: string;
  description?: string;
  category?: string | null;
  price?: number | null;
  price_from?: boolean;
  currency?: string | null;
  delivery_days?: number | null;
  included?: string[];
  tags?: string[];
  countries?: string[];
  images?: string[];
  url?: string | null;
  status?: (typeof LISTING_STATUSES)[number];
}

type ListingRow = Prisma.ListingGetPayload<{ include: { posts: true } }>;

/**
 * Phase 19: Listings. Our offers, made by hand, from a Website Brain entry or from a product.
 * Each one gets a version per platform that fits its limits. Telegram channels are posted to directly;
 * every other platform gets a ready text to copy, with an "Open" button.
 */
@Injectable()
export class ListingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly ai: AiService,
    private readonly knowledge: KnowledgeService,
  ) {}

  private view(row: ListingRow) {
    return {
      ...row,
      price: row.price === null ? null : Number(row.price),
      price_label: priceText(row.price === null ? null : Number(row.price), row.currency, row.price_from),
      posts: row.posts.map((post) => ({ ...post, limits: LISTING_LIMITS[post.platform] ?? LISTING_LIMITS.website, open_url: catalogEntry(post.platform)?.open_url ?? null })),
    };
  }

  platforms() {
    return LISTING_PLATFORMS.map((slug) => ({ slug, ...LISTING_LIMITS[slug], title_limit: LISTING_LIMITS[slug].title, text_limit: LISTING_LIMITS[slug].text, open_url: catalogEntry(slug)?.open_url ?? null, name: catalogEntry(slug)?.title ?? slug }));
  }

  async list(query: { brand_id?: string; status?: string }) {
    const rows = await this.prisma.listing.findMany({
      where: { ...(query.brand_id ? { brand_id: query.brand_id } : {}), ...(query.status ? { status: query.status } : {}) },
      orderBy: { updated_at: 'desc' },
      include: { posts: true },
    });
    return rows.map((row) => this.view(row));
  }

  async get(id: string) {
    const row = await this.prisma.listing.findUnique({ where: { id }, include: { posts: { orderBy: { platform: 'asc' } } } });
    if (!row) throw new NotFoundException('Listing not found.');
    return this.view(row);
  }

  private clean(input: Partial<ListingInput>) {
    const images = (input.images ?? []).filter((url) => /^https:\/\//.test(url)).slice(0, 10);
    return {
      title: input.title?.trim().slice(0, 140),
      pitch: input.pitch?.trim().slice(0, 300),
      description: input.description?.trim().slice(0, 6000),
      category: input.category === undefined ? undefined : input.category?.trim() || null,
      price: input.price === undefined ? undefined : input.price,
      price_from: input.price_from,
      currency: input.currency === undefined ? undefined : input.currency?.toUpperCase() || null,
      delivery_days: input.delivery_days,
      included: input.included?.map((x) => x.trim()).filter(Boolean).slice(0, 15),
      tags: input.tags?.map((x) => x.trim().replace(/^#/, '')).filter(Boolean).slice(0, 15),
      countries: input.countries?.map((x) => x.trim().toUpperCase()).filter((x) => /^[A-Z]{2}$/.test(x)).slice(0, 20),
      images: input.images === undefined ? undefined : images,
      url: input.url === undefined ? undefined : input.url?.trim() || null,
      status: input.status,
    };
  }

  async create(input: ListingInput, actorId: string, from: { map_item_id?: string; catalog_item_id?: string } = {}) {
    if (!(await this.prisma.brand.findUnique({ where: { id: input.brand_id }, select: { id: true } }))) throw new BadRequestException('Brand not found.');
    const data = this.clean(input);
    if (!data.title) throw new BadRequestException('Give the listing a title.');
    const row = await this.prisma.listing.create({
      data: { ...data, title: data.title, brand_id: input.brand_id, map_item_id: from.map_item_id ?? null, catalog_item_id: from.catalog_item_id ?? null },
    });
    await this.audit.record({ actorId, action: 'listing.created', entityType: 'listing', entityId: row.id, details: { from: from.map_item_id ? 'website' : from.catalog_item_id ? 'product' : 'hand' } });
    await this.syncKnowledge(row.id);
    return this.get(row.id);
  }

  async update(id: string, input: Partial<ListingInput>, actorId: string) {
    await this.get(id);
    await this.prisma.listing.update({ where: { id }, data: this.clean(input) });
    await this.audit.record({ actorId, action: 'listing.updated', entityType: 'listing', entityId: id, details: { fields: Object.keys(input) } });
    await this.syncKnowledge(id);
    return this.get(id);
  }

  async remove(id: string, actorId: string) {
    await this.get(id);
    await this.prisma.listing.delete({ where: { id } });
    await this.audit.record({ actorId, action: 'listing.removed', entityType: 'listing', entityId: id });
    return { ok: true };
  }

  /** Ready and published listings teach the bot (with their own prices only). */
  private async syncKnowledge(id: string) {
    const row = await this.prisma.listing.findUnique({ where: { id }, include: { brand: { select: { name: true } } } });
    if (!row) return;
    await this.prisma.kbDocument.deleteMany({ where: { listing_id: id } });
    if (row.status !== 'READY' && row.status !== 'PUBLISHED') return;
    const price = priceText(row.price === null ? null : Number(row.price), row.currency, row.price_from);
    const body = [
      row.pitch,
      row.description,
      price ? `Price: ${price}` : '',
      row.delivery_days ? `Delivery: ${row.delivery_days} days` : '',
      row.included.length ? `Included: ${row.included.join(', ')}` : '',
      row.url ? `Link: ${row.url}` : '',
      row.images.length ? `Picture: ${row.images[0]}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const input = { title: `Listing: ${row.title}`.slice(0, 200), kind: 'listing', body, tags: ['listing', ...(row.category ? [row.category.toLowerCase()] : [])], brand_id: row.brand_id, listing_id: row.id };
    await this.knowledge.create(input as KnowledgeInput);
  }

  // ---------- Made from other places ----------

  /** "Create listing" on a Website Brain entry: title, pitch, price, delivery and pictures from the page. */
  async fromMapItem(itemId: string, actorId: string) {
    const item = await this.prisma.siteMapItem.findUnique({ where: { id: itemId }, include: { source: { select: { brand_id: true, url: true } } } });
    if (!item) throw new NotFoundException('Map entry not found.');
    if (!item.source.brand_id) throw new BadRequestException('Give this website a brand first (Website Brain page).');
    const existing = await this.prisma.listing.findFirst({ where: { map_item_id: itemId }, select: { id: true } });
    if (existing) return this.get(existing.id);
    const price = parsePrice(item.price ?? item.facts.find((fact) => /[£$€₹]|\b(rs|pkr|usd|gbp)\b/i.test(fact)) ?? null);
    const brand = await this.prisma.brand.findUnique({ where: { id: item.source.brand_id }, select: { currency: true } });
    const sentences = item.summary.split(/(?<=[.!?])\s+/);
    return this.create(
      {
        brand_id: item.source.brand_id,
        title: item.title,
        pitch: fit(sentences[0] ?? item.summary, 300),
        description: [item.summary, ...item.facts.map((fact) => `- ${fact}`)].join('\n').trim(),
        category: item.section,
        price: price.price,
        price_from: price.from,
        currency: price.currency ?? (price.price ? (brand?.currency ?? null) : null),
        delivery_days: deliveryDays([item.summary, ...item.facts]),
        included: item.facts.filter((fact) => !/[£$€₹]|\b(rs|pkr|usd|gbp)\b/i.test(fact) && !/\b\d+\s*(working\s*)?days?\b/i.test(fact)).slice(0, 8),
        tags: tagsFrom(item.title, item.section),
        images: await this.pagePictures(item.source_url),
        url: item.source_url,
        status: 'DRAFT',
      },
      actorId,
      { map_item_id: itemId },
    );
  }

  /** A phase 13 product becomes a listing with its own price and picture. */
  async fromProduct(productId: string, actorId: string) {
    const product = await this.prisma.catalogItem.findUnique({ where: { id: productId }, include: { brand: { select: { currency: true } } } });
    if (!product) throw new NotFoundException('Product not found.');
    const existing = await this.prisma.listing.findFirst({ where: { catalog_item_id: productId }, select: { id: true } });
    if (existing) return this.get(existing.id);
    return this.create(
      {
        brand_id: product.brand_id,
        title: product.name,
        pitch: fit(product.description ?? product.name, 300),
        description: [product.description ?? '', product.options ? `Options: ${product.options}` : ''].filter(Boolean).join('\n'),
        category: 'Products',
        price: Number(product.price),
        currency: product.brand.currency ?? null,
        images: product.image_url && /^https:\/\//.test(product.image_url) ? [product.image_url] : [],
        url: product.source_url,
        tags: tagsFrom(product.name, 'Products'),
        status: 'DRAFT',
      },
      actorId,
      { catalog_item_id: productId },
    );
  }

  /** The share picture and the first big pictures of a page (https only). */
  private async pagePictures(url: string): Promise<string[]> {
    try {
      const page = await fetchText(url);
      const found: string[] = [];
      const add = (value: string | undefined) => {
        if (!value) return;
        const clean = normalizeUrl(value.replace(/&amp;/g, '&'), page.url);
        if (clean && /^https:\/\//.test(clean) && !/\.svg(\?|$)|logo|icon|sprite|avatar|placeholder|pixel|gravatar/i.test(clean) && !found.includes(clean)) found.push(clean);
      };
      add(page.text.match(/<meta[^>]+property=["']og:image["'][^>]*content=["']([^"']+)["']/i)?.[1] ?? page.text.match(/<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:image["']/i)?.[1]);
      for (const match of page.text.matchAll(/<img\b[^>]*?\b(?:data-src|src)=["']([^"']+)["'][^>]*>/gi)) {
        if (found.length >= 4) break;
        const tagText = match[0];
        const width = Number(tagText.match(/\bwidth=["']?(\d+)/i)?.[1] ?? 0);
        if (width && width < 200) continue;
        add(match[1]);
      }
      return found.slice(0, 4);
    } catch {
      return [];
    }
  }

  // ---------- Platform versions ----------

  /** Writes (or rewrites) the version for each platform. The AI shapes the words; prices come only from the listing. */
  async makeVersions(id: string, platforms: string[], useAi: boolean, actorId: string) {
    const listing = await this.get(id);
    const wanted = platforms.filter((slug) => LISTING_LIMITS[slug]);
    if (!wanted.length) throw new BadRequestException('Choose at least one platform.');
    const facts: ListingFacts = { ...listing, price: listing.price, pitch: listing.pitch, description: listing.description };
    const notes: string[] = [];
    for (const platform of wanted) {
      const old = listing.posts.find((post) => post.platform === platform);
      if (old && old.status === 'PUBLISHED') {
        notes.push(`${platform}: already published, kept.`);
        continue;
      }
      let version = plainVersion(facts, platform);
      if (useAi) {
        try {
          version = await this.aiVersion(facts, platform);
        } catch (error) {
          notes.push(`${platform}: simple version (${error instanceof Error ? error.message.slice(0, 80) : 'AI failed'})`);
        }
      }
      const connector = platform === 'telegram' ? await this.telegramChannel(listing.brand_id) : null;
      await this.prisma.listingPost.upsert({
        where: { listing_id_platform: { listing_id: id, platform } },
        create: { listing_id: id, platform, title: version.title, text: version.text, connector_id: connector?.id ?? null },
        update: { title: version.title, text: version.text, status: 'DRAFT', last_error: null, connector_id: connector?.id ?? null },
      });
    }
    await this.audit.record({ actorId, action: 'listing.versions_made', entityType: 'listing', entityId: id, details: { platforms: wanted } });
    return { ...(await this.get(id)), notes };
  }

  private async aiVersion(listing: ListingFacts, platform: string) {
    const limits = LISTING_LIMITS[platform];
    const price = priceText(listing.price, listing.currency, listing.price_from);
    const brief = [
      `Platform: ${platform}. ${limits.style}`,
      limits.title ? `Title: at most ${limits.title} characters.` : 'No title (put the name in the text).',
      `Text: at most ${limits.text} characters${limits.tags ? `, end with up to ${limits.tags} hashtags` : ''}.`,
      `Listing title: ${listing.title}`,
      `Pitch: ${listing.pitch}`,
      `Description: ${listing.description.slice(0, 2500)}`,
      `Included: ${listing.included.join('; ') || 'not given'}`,
      `Price: ${price ?? 'not given (do not write any price)'}`,
      `Delivery: ${listing.delivery_days ? `${listing.delivery_days} days` : 'not given'}`,
      `Link: ${listing.url ?? 'none'}`,
      `Tags: ${listing.tags.join(', ')}`,
    ].join('\n');
    const result = await this.ai.read(
      'You write marketplace and social listings for a small business. Use only the facts given. Never invent a price, discount, time, guarantee or review. Write the price exactly as given, or no price. Plain text, no markdown.',
      [{ role: 'user', content: brief }],
      { type: 'object', properties: { title: { type: 'string' }, text: { type: 'string' } }, required: ['title', 'text'], additionalProperties: false },
      (value) => {
        const v = value as { title?: unknown; text?: unknown };
        if (typeof v?.text !== 'string' || !v.text.trim()) throw new Error('No text');
        return { title: typeof v.title === 'string' ? v.title.trim() : '', text: v.text.trim() };
      },
    );
    const version = { title: limits.title ? fit(result.title || listing.title, limits.title) : '', text: fit(result.text, limits.text) };
    // A price the listing does not have is never posted: then the plain version is used.
    if (!versionIsSafe(`${version.title}\n${version.text}`, listing)) throw new Error('the AI wrote a different price');
    return version;
  }

  private async telegramChannel(brandId: string) {
    const rows = await this.prisma.connector.findMany({ where: { kind: 'TELEGRAM', enabled: true, OR: [{ brand_id: brandId }, { brand_id: null }] }, orderBy: { brand_id: 'asc' } });
    return rows.find((row) => (row.config as { channel_id?: string })?.channel_id) ?? null;
  }

  async updatePost(postId: string, input: { title?: string; text?: string; status?: string; external_url?: string | null }, actorId: string) {
    const post = await this.prisma.listingPost.findUnique({ where: { id: postId } });
    if (!post) throw new NotFoundException('Version not found.');
    const limits = LISTING_LIMITS[post.platform] ?? LISTING_LIMITS.website;
    if (input.title !== undefined && limits.title && input.title.length > limits.title) throw new BadRequestException(`The ${post.platform} title is ${input.title.length} characters. The limit is ${limits.title}.`);
    if (input.text !== undefined && input.text.length > limits.text) throw new BadRequestException(`The ${post.platform} text is ${input.text.length} characters. The limit is ${limits.text}.`);
    const external = input.external_url === undefined ? undefined : input.external_url?.trim() || null;
    if (external && !/^https:\/\//.test(external)) throw new BadRequestException('The listing link must start with https://');
    await this.prisma.listingPost.update({
      where: { id: postId },
      data: {
        title: input.title,
        text: input.text,
        status: input.status,
        external_url: external,
        ...(input.status === 'PUBLISHED' ? { last_sync_at: new Date(), last_error: null } : {}),
      },
    });
    if (input.status === 'PUBLISHED') await this.markListingPublished(post.listing_id);
    await this.audit.record({ actorId, action: 'listing.version_changed', entityType: 'listing_post', entityId: postId, details: { status: input.status ?? null } });
    return this.get(post.listing_id);
  }

  /** Posts the version to the brand's Telegram channel. Other platforms: copy and "Published by hand". */
  async publish(postId: string, actorId: string) {
    const post = await this.prisma.listingPost.findUnique({ where: { id: postId }, include: { listing: true } });
    if (!post) throw new NotFoundException('Version not found.');
    if (post.platform !== 'telegram') throw new BadRequestException('This platform does not allow posting from here. Copy the text, post it there, then press "Published by hand".');
    const connector = post.connector_id ? await this.prisma.connector.findUnique({ where: { id: post.connector_id } }) : await this.telegramChannel(post.listing.brand_id);
    const config = (connector?.config ?? {}) as { channel_id?: string };
    const token = connector ? secretsOf(connector.secrets_encrypted).token : undefined;
    if (!connector || !config.channel_id || !token) throw new BadRequestException('Add a Telegram bot with a channel in Platforms first (the bot must be admin of the channel).');
    try {
      const image = post.listing.images[0];
      const sent = image
        ? await telegram<{ message_id: number; chat?: { username?: string } }>(token, 'sendPhoto', { chat_id: config.channel_id, photo: image, caption: post.text.slice(0, 1024) })
        : await telegram<{ message_id: number; chat?: { username?: string } }>(token, 'sendMessage', { chat_id: config.channel_id, text: post.text.slice(0, 4096) });
      const username = sent.chat?.username;
      await this.prisma.listingPost.update({
        where: { id: postId },
        data: { status: 'PUBLISHED', external_id: String(sent.message_id), external_url: username ? `https://t.me/${username}/${sent.message_id}` : null, last_sync_at: new Date(), last_error: null, connector_id: connector.id },
      });
      await this.prisma.connector.update({ where: { id: connector.id }, data: { last_out_at: new Date(), last_error: null } });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Telegram refused the post.';
      await this.prisma.listingPost.update({ where: { id: postId }, data: { status: 'FAILED', last_error: reason.slice(0, 300) } });
      throw new BadRequestException(reason);
    }
    await this.markListingPublished(post.listing_id);
    await this.audit.record({ actorId, action: 'listing.published', entityType: 'listing_post', entityId: postId, details: { platform: post.platform } });
    return this.get(post.listing_id);
  }

  private async markListingPublished(listingId: string) {
    const listing = await this.prisma.listing.findUnique({ where: { id: listingId }, select: { status: true } });
    if (listing && listing.status !== 'PUBLISHED') {
      await this.prisma.listing.update({ where: { id: listingId }, data: { status: 'PUBLISHED' } });
      await this.syncKnowledge(listingId);
    }
  }
}

function tagsFrom(title: string, section: string) {
  const words = `${title} ${section}`
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 2 && !['and', 'the', 'for', 'with', 'from', 'your', 'our'].includes(word));
  return [...new Set(words)].slice(0, 8);
}
