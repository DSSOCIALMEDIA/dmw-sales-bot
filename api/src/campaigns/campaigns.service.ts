import { promises as dns } from 'dns';
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Channel, DeliveryState, LeadStage, MessageDirection, MessageSender, PaymentStatus, Prisma, Role } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { ChannelRegistry } from '../channels/channel-registry.service';
import { RealtimeGateway } from '../channels/realtime.gateway';
import { COUNTRY_CODES, preview } from '../common/contact';
import { PrismaService } from '../prisma/prisma.service';
// Type only: the bot and quote services need this service, so they are loaded later, inside methods.
import type * as BotModule from '../bot/bot.service';
import type * as QuotesModule from '../quotes/quotes.service';
import {
  campaignPrompt,
  isShopifyPage,
  normaliseKeyword,
  parseCountries,
  parseShopifyProducts,
  parseWebsite,
  pictureType,
  pickCampaign,
  privateAddress,
  publicWebUrl,
  shopifyCurrency,
  shopifyJsonUrl,
  wantsSamples,
  WebsiteSnapshot,
} from './campaign-rules';

export interface CampaignInput {
  name: string;
  countries: string[] | string;
  website_url: string | null;
  keyword: string | null;
  notes: string | null;
  target_orders: number;
  auto_quote: boolean;
  active: boolean;
  /** Phase 11: the brand. Empty means every brand. */
  brand_id?: string | null;
}

const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_IMAGES = 8;
const SAMPLES_PER_SEND = 3;
const SAMPLES_AGAIN_MS = 10 * 60_000;
/** After the brief is complete. These count as qualified in the campaign numbers. */
const QUALIFIED: LeadStage[] = [LeadStage.ANALYSING, LeadStage.QUOTED, LeadStage.AWAITING_PAYMENT, LeadStage.BOOKED, LeadStage.IN_PRODUCTION, LeadStage.QC, LeadStage.DELIVERED];
const BROWSER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

/** The public address of a campaign picture, for Meta and WhatsApp to download. */
export function campaignImagePath(id: string) {
  return `/api/public/campaign-images/${id}`;
}

/**
 * Phase 10: campaigns. A client joins a campaign by keyword or country. The bot sells from the
 * campaign website, sends sample pictures, and can send the quote and payment link by itself.
 * The bot never writes first: clients come through a comment, an ad or their own message.
 */
@Injectable()
export class CampaignsService {
  private readonly logger = new Logger(CampaignsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly channels: ChannelRegistry,
    private readonly realtime: RealtimeGateway,
    private readonly moduleRef: ModuleRef,
  ) {}

  // ---------- Admin ----------

  async list(brandId?: string) {
    const rows = await this.prisma.campaign.findMany({
      where: brandId ? { OR: [{ brand_id: brandId }, { brand_id: null }] } : {},
      orderBy: { created_at: 'desc' },
      include: { images: { select: { id: true, caption: true, sort: true }, orderBy: [{ sort: 'asc' }, { created_at: 'asc' }] } },
    });
    const stats = await this.stats(rows.map((row) => row.id));
    return rows.map((row) => this.view(row, stats.get(row.id)));
  }

  async get(id: string) {
    const row = await this.prisma.campaign.findUnique({
      where: { id },
      include: { images: { select: { id: true, caption: true, sort: true }, orderBy: [{ sort: 'asc' }, { created_at: 'asc' }] } },
    });
    if (!row) throw new NotFoundException('Campaign not found.');
    return this.view(row, (await this.stats([id])).get(id));
  }

  private view(
    row: Prisma.CampaignGetPayload<{ include: { images: { select: { id: true; caption: true; sort: true } } } }>,
    stats?: { leads: number; qualified: number; quoted: number; orders: number; revenue: { currency: string; amount: number }[] },
  ) {
    const site = (row.website_json ?? {}) as Partial<WebsiteSnapshot>;
    const numbers = stats ?? { leads: 0, qualified: 0, quoted: 0, orders: 0, revenue: [] };
    return {
      id: row.id,
      name: row.name,
      brand_id: row.brand_id,
      countries: row.countries,
      website_url: row.website_url,
      website: { title: site.title ?? null, description: site.description ?? null, image: site.image ?? null, products: site.products ?? [], text_length: site.text?.length ?? 0 },
      website_read_at: row.website_read_at,
      website_error: row.website_error,
      keyword: row.keyword,
      notes: row.notes,
      target_orders: row.target_orders,
      auto_quote: row.auto_quote,
      active: row.active,
      created_at: row.created_at,
      images: row.images.map((image) => ({ id: image.id, caption: image.caption, url: campaignImagePath(image.id) })),
      stats: { ...numbers, progress: row.target_orders > 0 ? Math.min(100, Math.round((numbers.orders / row.target_orders) * 100)) : null },
    };
  }

  private async stats(ids: string[]) {
    const result = new Map<string, { leads: number; qualified: number; quoted: number; orders: number; revenue: { currency: string; amount: number }[] }>();
    if (!ids.length) return result;
    for (const id of ids) result.set(id, { leads: 0, qualified: 0, quoted: 0, orders: 0, revenue: [] });
    const leads = await this.prisma.lead.groupBy({ by: ['campaign_id', 'stage'], where: { campaign_id: { in: ids } }, _count: { _all: true } });
    for (const row of leads) {
      const item = result.get(row.campaign_id as string);
      if (!item) continue;
      item.leads += row._count._all;
      if (QUALIFIED.includes(row.stage)) item.qualified += row._count._all;
    }
    const quoted = await this.prisma.quote.groupBy({ by: ['lead_id'], where: { lead: { campaign_id: { in: ids } } } });
    const quotedLeads = await this.prisma.lead.findMany({ where: { id: { in: quoted.map((row) => row.lead_id) } }, select: { campaign_id: true } });
    for (const lead of quotedLeads) {
      const item = result.get(lead.campaign_id as string);
      if (item) item.quoted += 1;
    }
    const orders = await this.prisma.order.findMany({ where: { lead: { campaign_id: { in: ids } } }, select: { lead: { select: { campaign_id: true } } } });
    for (const order of orders) {
      const item = result.get(order.lead.campaign_id as string);
      if (item) item.orders += 1;
    }
    const paid = await this.prisma.payment.findMany({
      where: { status: PaymentStatus.VERIFIED, quote: { lead: { campaign_id: { in: ids } } } },
      select: { amount: true, currency: true, quote: { select: { currency: true, lead: { select: { campaign_id: true } } } } },
    });
    for (const payment of paid) {
      const item = result.get(payment.quote.lead.campaign_id as string);
      if (!item) continue;
      const currency = payment.currency ?? payment.quote.currency;
      const line = item.revenue.find((entry) => entry.currency === currency);
      if (line) line.amount = Math.round((line.amount + Number(payment.amount)) * 100) / 100;
      else item.revenue.push({ currency, amount: Number(payment.amount) });
    }
    return result;
  }

  private clean(input: CampaignInput) {
    const website = input.website_url?.trim() ? (process.env.CAMPAIGN_FETCH_ANY_HOST === 'true' ? testUrl(input.website_url) : publicWebUrl(input.website_url)) : null;
    if (input.website_url?.trim() && !website) throw new BadRequestException('Use a public website address that starts with https://');
    return {
      name: input.name.trim(),
      countries: parseCountries(input.countries),
      website_url: website?.toString() ?? null,
      keyword: normaliseKeyword(input.keyword),
      notes: input.notes?.trim() || null,
      target_orders: input.target_orders,
      auto_quote: input.auto_quote,
      active: input.active,
      brand_id: input.brand_id || null,
    };
  }

  private async keywordFree(keyword: string | null, brandId: string | null, exceptId?: string) {
    if (!keyword) return;
    // Two brands may use the same word: their clients never meet. A campaign for every brand clashes with all.
    const brandScope = brandId ? { OR: [{ brand_id: brandId }, { brand_id: null }] } : {};
    const same = await this.prisma.campaign.findFirst({ where: { keyword, active: true, ...brandScope, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { name: true } });
    if (same) throw new BadRequestException(`The keyword ${keyword} is already used by the campaign "${same.name}".`);
  }

  async create(input: CampaignInput, actorId: string) {
    const data = this.clean(input);
    if (data.brand_id && !(await this.prisma.brand.findUnique({ where: { id: data.brand_id }, select: { id: true } }))) throw new BadRequestException('Choose a brand that exists.');
    if (data.active) await this.keywordFree(data.keyword, data.brand_id);
    const row = await this.prisma.campaign.create({ data: { ...data, created_by: actorId } });
    await this.audit.record({ actorId, action: 'campaign.created', entityType: 'campaign', entityId: row.id, details: { name: row.name } });
    if (row.website_url) await this.readWebsite(row.id, actorId).catch(() => undefined);
    return this.get(row.id);
  }

  async update(id: string, input: CampaignInput, actorId: string) {
    const before = await this.prisma.campaign.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Campaign not found.');
    const data = this.clean(input);
    if (data.brand_id && !(await this.prisma.brand.findUnique({ where: { id: data.brand_id }, select: { id: true } }))) throw new BadRequestException('Choose a brand that exists.');
    if (data.active) await this.keywordFree(data.keyword, data.brand_id, id);
    await this.prisma.campaign.update({ where: { id }, data });
    await this.audit.record({ actorId, action: 'campaign.updated', entityType: 'campaign', entityId: id, details: { name: data.name } });
    if (data.website_url && data.website_url !== before.website_url) await this.readWebsite(id, actorId).catch(() => undefined);
    return this.get(id);
  }

  async remove(id: string, actorId: string) {
    const row = await this.prisma.campaign.findUnique({ where: { id }, select: { name: true } });
    if (!row) throw new NotFoundException('Campaign not found.');
    await this.prisma.campaign.delete({ where: { id } });
    await this.audit.record({ actorId, action: 'campaign.deleted', entityType: 'campaign', entityId: id, details: { name: row.name } });
    return { ok: true };
  }

  async addImages(id: string, files: { buffer: Buffer; originalname?: string }[] | undefined, actorId: string) {
    if (!files?.length) throw new BadRequestException('Choose at least one picture.');
    const campaign = await this.prisma.campaign.findUnique({ where: { id }, select: { id: true, _count: { select: { images: true } } } });
    if (!campaign) throw new NotFoundException('Campaign not found.');
    if (campaign._count.images + files.length > MAX_IMAGES) throw new BadRequestException(`A campaign can have ${MAX_IMAGES} pictures.`);
    const rows = files.map((file, index) => {
      const mime = pictureType(file.buffer);
      if (!mime) throw new BadRequestException('Use JPG, PNG or WebP pictures.');
      return { campaign_id: id, data: new Uint8Array(file.buffer), mime, sort: campaign._count.images + index };
    });
    await this.prisma.campaignImage.createMany({ data: rows });
    await this.audit.record({ actorId, action: 'campaign.images_added', entityType: 'campaign', entityId: id, details: { count: rows.length } });
    return this.get(id);
  }

  async updateImage(campaignId: string, imageId: string, caption: string | null, actorId: string) {
    const found = await this.prisma.campaignImage.updateMany({ where: { id: imageId, campaign_id: campaignId }, data: { caption: caption?.trim() || null } });
    if (!found.count) throw new NotFoundException('Picture not found.');
    await this.audit.record({ actorId, action: 'campaign.image_updated', entityType: 'campaign', entityId: campaignId });
    return this.get(campaignId);
  }

  async removeImage(campaignId: string, imageId: string, actorId: string) {
    const found = await this.prisma.campaignImage.deleteMany({ where: { id: imageId, campaign_id: campaignId } });
    if (!found.count) throw new NotFoundException('Picture not found.');
    await this.audit.record({ actorId, action: 'campaign.image_removed', entityType: 'campaign', entityId: campaignId });
    return this.get(campaignId);
  }

  async image(id: string) {
    const row = await this.prisma.campaignImage.findUnique({ where: { id }, select: { data: true, mime: true } });
    if (!row) throw new NotFoundException('Picture not found.');
    return { data: Buffer.from(row.data), mime: row.mime };
  }

  // ---------- Product pictures ----------

  private readonly productImages = new Map<string, { data: Buffer; mime: string; at: number }>();

  /**
   * Phase 11: product pictures for the dashboard. The page security rules block pictures from
   * other websites, so the API brings them. Only pictures of products read from a campaign website.
   */
  async productImage(address: string) {
    const cached = this.productImages.get(address);
    if (cached && Date.now() - cached.at < 6 * 3600_000) return cached;
    const rows = await this.prisma.campaign.findMany({ select: { website_json: true } });
    const known = rows.some((row) => {
      const site = (row.website_json ?? {}) as Partial<WebsiteSnapshot>;
      return site.image === address || (site.products ?? []).some((item) => item.image === address);
    });
    // Phase 13: pictures of catalog products imported from a website.
    const inCatalog = known || (await this.prisma.catalogItem.count({ where: { image_url: address } })) > 0;
    // Phase 19: pictures of listings (from a website page or typed by the team).
    const inListings = inCatalog || (await this.prisma.listing.count({ where: { images: { has: address } } })) > 0;
    if (!inListings) throw new NotFoundException('Picture not found.');
    const file = await this.fetchPublicBytes(address, 'image/*', 5 * 1024 * 1024, false).catch(() => {
      throw new NotFoundException('Picture not found.');
    });
    const mime = file.type.split(';')[0].trim().toLowerCase();
    if (!/^image\/(jpeg|png|webp|gif|avif)$/.test(mime)) throw new NotFoundException('Picture not found.');
    const entry = { data: file.bytes, mime, at: Date.now() };
    if (this.productImages.size >= 200) this.productImages.delete(this.productImages.keys().next().value as string);
    this.productImages.set(address, entry);
    return entry;
  }

  // ---------- Website ----------

  /** Downloads a public page. Every redirect is checked again, so it never reaches this computer or the home network. */
  private async fetchPublic(address: string, accept: string): Promise<{ text: string; url: string }> {
    const page = await this.fetchPublicBytes(address, accept, MAX_PAGE_BYTES, true);
    return { text: page.bytes.toString('utf8'), url: page.url };
  }

  /** Same checks as fetchPublic, for any file. Too large: cut (cut true) or refused. */
  private async fetchPublicBytes(address: string, accept: string, limit: number, cut: boolean): Promise<{ bytes: Buffer; url: string; type: string }> {
    let current = address;
    // Tests only: lets a local test server stand in for a real website.
    const anyHost = process.env.CAMPAIGN_FETCH_ANY_HOST === 'true';
    for (let hop = 0; hop < 4; hop++) {
      const url = anyHost ? testUrl(current) : publicWebUrl(current);
      if (!url) throw new BadRequestException('This address is not a public website.');
      const host = url.hostname.replace(/^\[|\]$/g, '');
      const found: { address: string }[] = await dns.lookup(host, { all: true }).catch(() => []);
      if (!found.length) throw new BadRequestException('This website could not be found. Check the address.');
      if (!anyHost && found.some((entry) => privateAddress(entry.address))) throw new BadRequestException('This address is not a public website.');
      let response: Response;
      try {
        response = await fetch(url, { redirect: 'manual', headers: { 'User-Agent': BROWSER_AGENT, Accept: accept }, signal: AbortSignal.timeout(15_000) });
      } catch {
        throw new BadRequestException('The website did not answer. Try again later.');
      }
      if (response.status >= 300 && response.status < 400) {
        const next = response.headers.get('location');
        if (!next) throw new BadRequestException('The website sent an empty redirect.');
        current = new URL(next, url).toString();
        continue;
      }
      if (!response.ok) throw new BadRequestException(`The website answered with error ${response.status}.`);
      const type = response.headers.get('content-type') ?? '';
      const reader = response.body?.getReader();
      if (!reader) return { bytes: Buffer.alloc(0), url: url.toString(), type };
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > limit) {
          await reader.cancel().catch(() => undefined);
          if (!cut) throw new BadRequestException('The file is too large.');
          break;
        }
        chunks.push(value);
      }
      return { bytes: Buffer.concat(chunks), url: url.toString(), type };
    }
    throw new BadRequestException('The website redirects too many times.');
  }

  /** Reads one public page: text, and products with prices and pictures (Shopify products.json when it is a Shopify shop). */
  async readPage(address: string): Promise<WebsiteSnapshot> {
    const page = await this.fetchPublic(address, 'text/html,application/xhtml+xml');
    const snapshot = parseWebsite(page.text, page.url);
    if (isShopifyPage(page.text)) {
      try {
        const json = await this.fetchPublic(shopifyJsonUrl(page.url), 'application/json');
        const products = parseShopifyProducts(JSON.parse(json.text), new URL(page.url).origin, shopifyCurrency(page.text));
        if (products.length) snapshot.products = products;
      } catch {
        // The page itself is enough. Some shops hide products.json.
      }
    }
    return snapshot;
  }

  /** Reads the campaign website: text for the bot, and products with prices and pictures. */
  async readWebsite(id: string, actorId: string | null) {
    const campaign = await this.prisma.campaign.findUnique({ where: { id }, select: { website_url: true } });
    if (!campaign) throw new NotFoundException('Campaign not found.');
    if (!campaign.website_url) throw new BadRequestException('Add the website link first.');
    try {
      const snapshot = await this.readPage(campaign.website_url);
      if (!snapshot.text && !snapshot.products.length) throw new BadRequestException('Nothing readable was found on this page.');
      await this.prisma.campaign.update({
        where: { id },
        data: { website_json: snapshot as unknown as Prisma.InputJsonValue, website_read_at: new Date(), website_error: null },
      });
      await this.audit.record({ actorId, action: 'campaign.website_read', entityType: 'campaign', entityId: id, details: { products: snapshot.products.length } });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The website could not be read.';
      await this.prisma.campaign.update({ where: { id }, data: { website_error: message.slice(0, 300) } });
      throw error instanceof BadRequestException ? error : new BadRequestException(message);
    }
    return this.get(id);
  }

  // ---------- Live chats ----------

  /** A client wrote. Joins a campaign by keyword or country, once. Sets the country from the campaign when unknown. */
  async onClientMessage(leadId: string, messageId: string) {
    const lead = await this.prisma.lead.findUnique({
      where: { id: leadId },
      select: { id: true, campaign_id: true, country: true, phone: true, channel: true, handle: true, brand_id: true, account: { select: { campaign_id: true } } },
    });
    if (!lead || lead.campaign_id) return;
    const message = await this.prisma.leadMessage.findUnique({ where: { id: messageId }, select: { text: true } });
    // Phase 11: only campaigns of the client's brand (or for every brand).
    const campaigns = await this.prisma.campaign.findMany({
      where: { active: true, OR: [{ brand_id: null }, ...(lead.brand_id ? [{ brand_id: lead.brand_id }] : [])] },
      select: { id: true, countries: true, keyword: true, active: true, created_at: true },
    });
    if (!campaigns.length) return;
    const country = lead.country ?? phoneCountry(lead.channel === Channel.WHATSAPP ? lead.handle : lead.phone);
    // A keyword wins, then the campaign of the account the client wrote to, then country.
    const byKeyword = pickCampaign(campaigns.filter((item) => item.keyword), message?.text, null);
    const byAccount = lead.account?.campaign_id && campaigns.some((item) => item.id === lead.account?.campaign_id) ? lead.account.campaign_id : null;
    const id = byKeyword ?? byAccount ?? pickCampaign(campaigns, message?.text, country);
    if (!id) return;
    const chosen = campaigns.find((item) => item.id === id);
    const setCountry = !lead.country && (country ?? (chosen?.countries.length === 1 ? chosen.countries[0] : null));
    await this.prisma.lead.update({ where: { id: lead.id }, data: { campaign_id: id, ...(setCountry ? { country: setCountry } : {}) } });
    await this.audit.record({ actorId: null, action: 'campaign.lead_joined', entityType: 'lead', entityId: lead.id, details: { campaign: id } });
    this.realtime.leadChanged(lead.id);
  }

  /** The campaign part of the bot instructions. Empty when the client has no campaign. */
  async promptFor(leadId: string): Promise<string> {
    const lead = await this.prisma.lead.findUnique({ where: { id: leadId }, select: { campaign: true } });
    const campaign = lead?.campaign;
    if (!campaign?.active) return '';
    return campaignPrompt(campaign, (campaign.website_json ?? {}) as Partial<WebsiteSnapshot>);
  }

  /** Website prices the bot may repeat. */
  async allowedPrices(leadId: string): Promise<number[]> {
    const lead = await this.prisma.lead.findUnique({ where: { id: leadId }, select: { campaign: { select: { active: true, website_json: true } } } });
    if (!lead?.campaign?.active) return [];
    const products = ((lead.campaign.website_json ?? {}) as Partial<WebsiteSnapshot>).products ?? [];
    return products.map((item) => Number(item.price)).filter((value) => Number.isFinite(value) && value > 0);
  }

  /**
   * After a bot reply: sends sample pictures once at the start of a campaign chat, and again when the
   * client asks for samples. Only where a picture can really be sent (an open Instagram, Messenger or
   * WhatsApp chat, or the website chat). The one private reply to a comment is never used for pictures.
   */
  async afterBotReply(leadId: string) {
    const lead = await this.prisma.lead.findUnique({ where: { id: leadId }, include: { campaign: { include: { images: { select: { id: true, caption: true }, orderBy: [{ sort: 'asc' }, { created_at: 'asc' }] } } } } });
    const campaign = lead?.campaign;
    if (!lead || !campaign?.active || lead.bot_paused) return;
    const lastIn = await this.prisma.leadMessage.findFirst({ where: { lead_id: lead.id, direction: MessageDirection.IN }, orderBy: { sent_at: 'desc' }, select: { text: true } });
    const asked = wantsSamples(lastIn?.text);
    const first = !lead.samples_sent_at;
    if (!first && !(asked && Date.now() - lead.samples_sent_at!.getTime() > SAMPLES_AGAIN_MS)) return;

    const site = (campaign.website_json ?? {}) as Partial<WebsiteSnapshot>;
    const base = await this.publicBase();
    const pictures: { url: string; src: string; caption: string | null }[] = campaign.images.length
      ? campaign.images.slice(0, SAMPLES_PER_SEND).map((image) => ({ url: `${base}${campaignImagePath(image.id)}`, src: campaignImagePath(image.id), caption: image.caption }))
      : (site.products ?? [])
          .filter((item) => item.image?.startsWith('https://'))
          .slice(0, SAMPLES_PER_SEND)
          .map((item) => ({ url: item.image as string, src: item.image as string, caption: item.title }));
    if (!pictures.length) return;
    if (pictures.some((picture) => !picture.url.startsWith('https://'))) {
      this.logger.warn('Sample pictures need a public https address. Start the tunnel (start-live) first.');
      return;
    }

    const plan = await this.channels.plan(lead, false);
    if (!plan.can_reply || !['meta', 'whatsapp', 'website'].includes(plan.route)) return;
    await this.prisma.lead.update({ where: { id: lead.id }, data: { samples_sent_at: new Date() } });
    for (const picture of pictures) {
      const row = await this.prisma.leadMessage.create({
        data: {
          lead_id: lead.id,
          channel: lead.channel,
          direction: MessageDirection.OUT,
          sender: MessageSender.BOT,
          text: picture.caption,
          attachments: [{ kind: 'image', url: picture.url, src: picture.src, filename: picture.caption ?? 'Sample' }] as unknown as Prisma.InputJsonValue,
          delivery_state: DeliveryState.QUEUED,
        },
      });
      try {
        const sent = await this.channels.send(plan, lead.channel, { kind: 'image', url: picture.url, caption: picture.caption ?? undefined }, false);
        await this.prisma.leadMessage.update({ where: { id: row.id }, data: { delivery_state: DeliveryState.SENT, channel_message_id: sent.channel_message_id } });
      } catch (error) {
        this.logger.warn(`Sample picture not sent: ${error instanceof Error ? error.message : 'unknown'}`);
        await this.prisma.leadMessage.update({ where: { id: row.id }, data: { delivery_state: DeliveryState.FAILED } });
        break;
      }
    }
    await this.prisma.lead.update({ where: { id: lead.id }, data: { last_message_at: new Date(), last_message_preview: preview(null, true) } });
    this.realtime.leadChanged(lead.id);
  }

  /**
   * The brief is complete. With auto quote on, the bot sends the quote and payment link by itself,
   * using the same rate card math as the team. Above the bot limit, or if the design check is not clear,
   * the qualified task stays with the team as before.
   */
  async onQualified(leadId: string) {
    const lead = await this.prisma.lead.findUnique({ where: { id: leadId }, select: { stage: true, bot_paused: true, campaign: { select: { auto_quote: true, active: true } } } });
    if (!lead?.campaign?.active || !lead.campaign.auto_quote || lead.bot_paused || lead.stage !== LeadStage.ANALYSING) return;
    // Looked up here, not in the constructor: the quote service needs the bot service, which needs this one.
    const { QuotesService } = require('../quotes/quotes.service') as typeof QuotesModule;
    const quotes = this.moduleRef.get(QuotesService, { strict: false });
    try {
      const start = await quotes.builder(leadId);
      if (!start.design_cleared) return;
      const priced = await quotes.preview(start.input, Role.SELLER);
      if (priced.warnings.some((warning) => warning.startsWith('Above the bot limit'))) return;
      await quotes.send(leadId, { ...start.input, upfront_percent: priced.upfront_percent, summary: start.summary, size_format: start.size_format, delivery_date: start.delivery_date }, { id: null, role: Role.SELLER });
      await this.audit.record({ actorId: null, action: 'campaign.auto_quote', entityType: 'lead', entityId: leadId, details: { total: priced.total, currency: priced.currency } });
    } catch (error) {
      this.logger.warn(`Auto quote skipped: ${error instanceof Error ? error.message : 'unknown'}`);
    }
  }

  private async publicBase() {
    const { publicBaseUrl } = require('../bot/bot.service') as typeof BotModule;
    return publicBaseUrl();
  }
}

/** The country of a phone number with country code, such as 447... to GB. Null when unsure. */
export function phoneCountry(phone: string | null | undefined): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  if (digits.length < 8) return null;
  const entries = Object.entries(COUNTRY_CODES).sort((a, b) => b[1].length - a[1].length);
  // Several countries share +1. Only claim one when the code is unique.
  const hits = entries.filter(([, code]) => digits.startsWith(code));
  if (!hits.length) return null;
  const longest = hits[0][1].length;
  const best = hits.filter(([, code]) => code.length === longest);
  return best.length === 1 ? best[0][0] : null;
}

/** Tests only: any http or https address, so a local test server can stand in for a website. */
function testUrl(value: string): URL | null {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}
