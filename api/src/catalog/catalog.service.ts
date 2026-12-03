import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DeliveryState, MessageDirection, MessageSender, Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { CampaignsService } from '../campaigns/campaigns.service';
import { ChannelRegistry } from '../channels/channel-registry.service';
import { RealtimeGateway } from '../channels/realtime.gateway';
import { PrismaService } from '../prisma/prisma.service';
import { CatalogLine, DeliveryRule, nextCode } from './order-rules';
import type * as BotModule from '../bot/bot.service';

export interface CatalogInput {
  name: string;
  description: string | null;
  price: number;
  options: string | null;
  in_stock: boolean;
  sort?: number;
}

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_IMAGE = 5 * 1024 * 1024;
const MAX_ITEMS = 300;

export function catalogImagePath(id: string) {
  return `/api/public/catalog-images/${id}`;
}

/** Phase 13: the products of a GOODS brand. The bot may only quote these prices. */
@Injectable()
export class CatalogService {
  private readonly logger = new Logger(CatalogService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly campaigns: CampaignsService,
    private readonly channels: ChannelRegistry,
    private readonly realtime: RealtimeGateway,
  ) {}

  private view(row: { id: string; brand_id: string; code: string; name: string; description: string | null; price: Prisma.Decimal; options: string | null; in_stock: boolean; image_mime: string | null; image_url: string | null; source_url: string | null; sort: number; updated_at: Date }) {
    return {
      id: row.id,
      brand_id: row.brand_id,
      code: row.code,
      name: row.name,
      description: row.description,
      price: Number(row.price),
      options: row.options,
      in_stock: row.in_stock,
      image: row.image_mime ? `${catalogImagePath(row.id)}?v=${row.updated_at.getTime()}` : row.image_url,
      has_upload: Boolean(row.image_mime),
      source_url: row.source_url,
      sort: row.sort,
    };
  }

  private readonly columns = {
    id: true, brand_id: true, code: true, name: true, description: true, price: true, options: true, in_stock: true,
    image_mime: true, image_url: true, source_url: true, sort: true, updated_at: true,
  } as const;

  async list(brandId?: string) {
    const rows = await this.prisma.catalogItem.findMany({
      where: brandId ? { brand_id: brandId } : {},
      orderBy: [{ sort: 'asc' }, { created_at: 'asc' }],
      select: this.columns,
    });
    return rows.map((row) => this.view(row));
  }

  private async goodsBrand(brandId: string) {
    const brand = await this.prisma.brand.findUnique({ where: { id: brandId }, select: { id: true, sells: true } });
    if (!brand) throw new NotFoundException('Brand not found.');
    return brand;
  }

  private clean(input: CatalogInput) {
    if (!Number.isFinite(input.price) || input.price < 0) throw new BadRequestException('Give a price of 0 or more.');
    return {
      name: input.name.trim(),
      description: input.description?.trim() || null,
      price: new Prisma.Decimal(Math.round(input.price * 100) / 100),
      options: input.options?.trim() || null,
      in_stock: input.in_stock,
      ...(input.sort !== undefined ? { sort: input.sort } : {}),
    };
  }

  async create(brandId: string, input: CatalogInput, actorId: string) {
    await this.goodsBrand(brandId);
    const existing = await this.prisma.catalogItem.findMany({ where: { brand_id: brandId }, select: { code: true } });
    if (existing.length >= MAX_ITEMS) throw new BadRequestException(`A brand can have up to ${MAX_ITEMS} products.`);
    const row = await this.prisma.catalogItem.create({
      data: { brand_id: brandId, code: nextCode(existing.map((item) => item.code)), sort: existing.length, ...this.clean(input) },
      select: this.columns,
    });
    await this.audit.record({ actorId, action: 'catalog.added', entityType: 'brand', entityId: brandId, details: { code: row.code, name: row.name } });
    return this.view(row);
  }

  async update(id: string, input: CatalogInput, actorId: string) {
    const before = await this.prisma.catalogItem.findUnique({ where: { id }, select: { id: true, price: true, brand_id: true } });
    if (!before) throw new NotFoundException('Product not found.');
    const row = await this.prisma.catalogItem.update({ where: { id }, data: this.clean(input), select: this.columns });
    await this.audit.record({ actorId, action: 'catalog.updated', entityType: 'brand', entityId: before.brand_id, details: { code: row.code, price_before: Number(before.price), price: Number(row.price) } });
    return this.view(row);
  }

  async remove(id: string, actorId: string) {
    const row = await this.prisma.catalogItem.findUnique({ where: { id }, select: { brand_id: true, code: true, name: true } });
    if (!row) throw new NotFoundException('Product not found.');
    await this.prisma.catalogItem.delete({ where: { id } });
    await this.audit.record({ actorId, action: 'catalog.removed', entityType: 'brand', entityId: row.brand_id, details: { code: row.code, name: row.name } });
    return { ok: true };
  }

  async setImage(id: string, file: { buffer: Buffer; mimetype: string; size: number } | undefined) {
    if (!file) throw new BadRequestException('Choose a picture.');
    if (!IMAGE_TYPES.includes(file.mimetype)) throw new BadRequestException('Use a JPG, PNG or WEBP picture.');
    if (file.size > MAX_IMAGE) throw new BadRequestException('The picture is too large. The limit is 5 MB.');
    const found = await this.prisma.catalogItem.findUnique({ where: { id }, select: { id: true } });
    if (!found) throw new NotFoundException('Product not found.');
    const row = await this.prisma.catalogItem.update({ where: { id }, data: { image: new Uint8Array(file.buffer), image_mime: file.mimetype }, select: this.columns });
    return this.view(row);
  }

  async removeImage(id: string) {
    const found = await this.prisma.catalogItem.findUnique({ where: { id }, select: { id: true } });
    if (!found) throw new NotFoundException('Product not found.');
    const row = await this.prisma.catalogItem.update({ where: { id }, data: { image: null, image_mime: null, image_url: null }, select: this.columns });
    return this.view(row);
  }

  async image(id: string) {
    const row = await this.prisma.catalogItem.findUnique({ where: { id }, select: { image: true, image_mime: true } });
    if (!row?.image || !row.image_mime) throw new NotFoundException('Picture not found.');
    return { data: Buffer.from(row.image), mime: row.image_mime };
  }

  /** Adds the products of a shop page (a Shopify collection or product works best). Same names are skipped. */
  async importFromWebsite(brandId: string, address: string, actorId: string) {
    await this.goodsBrand(brandId);
    const snapshot = await this.campaigns.readPage(address).catch((error: unknown) => {
      throw error instanceof BadRequestException ? error : new BadRequestException('The website could not be read.');
    });
    const existing = await this.prisma.catalogItem.findMany({ where: { brand_id: brandId }, select: { code: true, name: true } });
    const names = new Set(existing.map((item) => item.name.toLowerCase()));
    const codes = existing.map((item) => item.code);
    let added = 0;
    let skipped = 0;
    for (const product of snapshot.products) {
      const price = Number(product.price);
      if (!product.title || !Number.isFinite(price) || price <= 0 || names.has(product.title.toLowerCase())) {
        skipped++;
        continue;
      }
      if (codes.length >= MAX_ITEMS) break;
      const code = nextCode(codes);
      codes.push(code);
      names.add(product.title.toLowerCase());
      await this.prisma.catalogItem.create({
        data: {
          brand_id: brandId,
          code,
          name: product.title.slice(0, 150),
          price: new Prisma.Decimal(Math.round(price * 100) / 100),
          image_url: product.image?.startsWith('https://') ? product.image : null,
          source_url: product.url,
          sort: codes.length,
        },
      });
      added++;
    }
    if (!added && !snapshot.products.length) throw new BadRequestException('No products with prices were found on this page. Try a collection or shop page.');
    await this.audit.record({ actorId, action: 'catalog.imported', entityType: 'brand', entityId: brandId, details: { added, skipped } });
    return { added, skipped, currency: snapshot.products.find((item) => item.currency)?.currency ?? null };
  }

  // ---------- For the bot ----------

  async lines(brandId: string | null): Promise<CatalogLine[]> {
    if (!brandId) return [];
    const rows = await this.prisma.catalogItem.findMany({
      where: { brand_id: brandId },
      orderBy: [{ sort: 'asc' }, { created_at: 'asc' }],
      select: { code: true, name: true, price: true, options: true, in_stock: true, description: true },
    });
    return rows.map((row) => ({ ...row, price: Number(row.price) }));
  }

  async delivery(brandId: string | null): Promise<DeliveryRule> {
    const row = brandId ? await this.prisma.brand.findUnique({ where: { id: brandId }, select: { currency: true, delivery_fee: true, free_delivery_over: true } }) : null;
    return {
      currency: row?.currency || 'PKR',
      delivery_fee: Number(row?.delivery_fee ?? 0),
      free_delivery_over: row?.free_delivery_over == null ? null : Number(row.free_delivery_over),
    };
  }

  /** Sends product pictures the bot named with [P1] codes. Needs the public https address (tunnel). */
  async sendPictures(leadId: string, brandId: string | null, codes: string[]) {
    if (!brandId || !codes.length) return;
    const lead = await this.prisma.lead.findUnique({ where: { id: leadId } });
    if (!lead) return;
    const items = await this.prisma.catalogItem.findMany({
      where: { brand_id: brandId, code: { in: codes } },
      select: { id: true, code: true, name: true, price: true, image_mime: true, image_url: true },
    });
    const { publicBaseUrl } = require('../bot/bot.service') as typeof BotModule;
    const base = publicBaseUrl();
    const pictures = codes
      .map((code) => items.find((item) => item.code === code))
      .filter((item): item is (typeof items)[number] => Boolean(item && (item.image_mime || item.image_url)))
      .map((item) => {
        const src = item.image_mime ? catalogImagePath(item.id) : (item.image_url as string);
        return { url: item.image_mime ? `${base}${src}` : src, src, caption: item.name };
      });
    if (!pictures.length) return;
    if (pictures.some((picture) => !picture.url.startsWith('https://'))) {
      this.logger.warn('Product pictures need a public https address. Start the tunnel first.');
      return;
    }
    const plan = await this.channels.plan(lead, false);
    if (!plan.can_reply || !['meta', 'whatsapp', 'website'].includes(plan.route)) return;
    for (const picture of pictures) {
      const row = await this.prisma.leadMessage.create({
        data: {
          lead_id: lead.id,
          channel: lead.channel,
          direction: MessageDirection.OUT,
          sender: MessageSender.BOT,
          text: picture.caption,
          attachments: [{ kind: 'image', url: picture.url, src: picture.src, filename: picture.caption }] as unknown as Prisma.InputJsonValue,
          delivery_state: DeliveryState.QUEUED,
        },
      });
      try {
        const sent = await this.channels.send(plan, lead.channel, { kind: 'image', url: picture.url, caption: picture.caption }, false);
        await this.prisma.leadMessage.update({ where: { id: row.id }, data: { delivery_state: DeliveryState.SENT, channel_message_id: sent.channel_message_id } });
      } catch (error) {
        this.logger.warn(`Product picture not sent: ${error instanceof Error ? error.message : 'unknown'}`);
        await this.prisma.leadMessage.update({ where: { id: row.id }, data: { delivery_state: DeliveryState.FAILED } });
        break;
      }
    }
    this.realtime.leadChanged(lead.id);
  }
}
