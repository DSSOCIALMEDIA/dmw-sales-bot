import { BadRequestException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Prisma, PaymentStatus, ShopProduct } from '@prisma/client';
import type { BotSettingsData } from '../admin-settings/settings.schemas';
import { AuditService } from '../audit/audit.service';
import { portalLink } from '../bot/bot.service';
import { RealtimeGateway } from '../channels/realtime.gateway';
import { intoWindow, referralCode, safeZone } from '../followups/followup-plan';
import { imageType, NOT_TEST } from '../leads/leads.service';
import { PrismaService } from '../prisma/prisma.service';
import { formatMoney } from '../quotes/quote-math';
import { ShopifyError, ShopifyService } from '../quotes/shopify.service';
import {
  cartPermalink,
  cleanArea,
  codePrefix,
  handleFromInput,
  itemsText,
  nextOccurrence,
  occasionDue,
  occasionFromBrief,
  parseReferralCode,
  PrintArea,
  samePhone,
  validDay,
} from './growth-rules';

type Settings = Partial<BotSettingsData>;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PRICE_MAX_AGE = 6 * HOUR;

export interface ProductInput {
  url: string;
  variant_id: string;
  kind: 'merch' | 'print';
}

export interface ProductPatch {
  kind?: 'merch' | 'print';
  active?: boolean;
  sort?: number;
  print_area?: PrintArea;
  clear_mockup?: boolean;
}

export interface OccasionInput {
  label: string;
  month: number;
  day: number;
  active?: boolean;
}

interface CheckoutPayload {
  token?: string;
  id?: number | string;
  abandoned_checkout_url?: string;
  email?: string | null;
  phone?: string | null;
  customer?: { email?: string | null; phone?: string | null } | null;
  shipping_address?: { phone?: string | null } | null;
  billing_address?: { phone?: string | null } | null;
  total_price?: string;
  currency?: string;
  presentment_currency?: string;
  created_at?: string;
  completed_at?: string | null;
  note_attributes?: { name: string; value: string }[];
  line_items?: { title?: string; quantity?: number }[];
}

interface OrderPayload extends CheckoutPayload {
  checkout_token?: string | null;
  admin_graphql_api_id?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * PDF Phase 2 (built as Phase 9): merch upsell on delivered art, prints only with the client's
 * permission, abandoned checkout reminder after 1 hour, occasion reminders 3 weeks before saved
 * dates, and referral codes. Same guard rails: prices from Shopify only, payment by webhook only.
 * Growth messages are queued as follow-up touches, so quiet hours, the 24 hour window and stop
 * requests apply to them exactly like to every other touch.
 */
@Injectable()
export class GrowthService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(GrowthService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private lastPriceRefresh = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly shopify: ShopifyService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeGateway,
  ) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.tick(), Number(process.env.GROWTH_TICK_MS ?? 60_000));
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const settings = await this.settings();
      await this.planCheckoutReminders(settings);
      await this.planOccasionReminders(settings);
      if (Date.now() - this.lastPriceRefresh > PRICE_MAX_AGE) {
        this.lastPriceRefresh = Date.now();
        await this.refreshPrices().catch(() => undefined);
      }
    } catch (error) {
      this.logger.error(`Growth run failed: ${error instanceof Error ? error.message : 'unknown'}`);
    } finally {
      this.running = false;
    }
  }

  async settings(): Promise<Settings> {
    const row = await this.prisma.botSettings.findUnique({ where: { id: 1 } });
    return (row?.data ?? {}) as Settings;
  }

  /** Queues one touch. The follow-up engine sends it inside the client's send window. */
  private async queueTouch(leadId: string, stage: string, key: string, refId: string, settings: Settings) {
    const lead = await this.prisma.lead.findUnique({ where: { id: leadId }, select: { timezone: true, country: true, opted_out: true } });
    if (!lead || lead.opted_out) return false;
    const zone = safeZone(lead.timezone, lead.country);
    const at = intoWindow(new Date(), zone, settings.send_window_start ?? '10:00', settings.send_window_end ?? '21:00');
    await this.prisma.followup.create({
      data: { lead_id: leadId, stage, touch_no: 1, template_key: key, scheduled_at: at, anchor_at: new Date(), ref_id: refId },
    });
    this.realtime.leadChanged(leadId);
    return true;
  }

  // ---------------------------------------------------------------- products (merch and prints)

  private badShopify(error: unknown): never {
    throw new BadRequestException(error instanceof ShopifyError || error instanceof Error ? error.message : 'Shopify failed.');
  }

  async lookup(input: string) {
    const handle = handleFromInput(input);
    if (!handle) throw new BadRequestException('Paste the product link from your store, such as https://digitalmaker.world/products/custom-mug');
    try {
      return await this.shopify.findProduct(handle);
    } catch (error) {
      this.badShopify(error);
    }
  }

  private productView(row: ShopProduct & { _count?: { clicks: number } }) {
    const { mockup, ...rest } = row;
    return {
      ...rest,
      price: Number(row.price),
      price_text: formatMoney(Number(row.price), row.currency),
      print_area: cleanArea(row.print_area),
      has_mockup: Boolean(mockup),
      clicks: row._count?.clicks ?? 0,
    };
  }

  async listProducts() {
    const rows = await this.prisma.shopProduct.findMany({ orderBy: [{ sort: 'asc' }, { created_at: 'asc' }], include: { _count: { select: { clicks: true } } } });
    return rows.map((row) => this.productView(row));
  }

  async addProduct(input: ProductInput, actorId: string) {
    const info = await this.lookup(input.url);
    const variant = info.variants.find((item) => item.id === input.variant_id) ?? (info.variants.length === 1 ? info.variants[0] : undefined);
    if (!variant) throw new BadRequestException('Choose one of the product variants.');
    const count = await this.prisma.shopProduct.count();
    const row = await this.prisma.shopProduct.create({
      data: {
        kind: input.kind,
        title: info.title,
        shopify_product_id: info.product_id,
        shopify_variant_id: variant.id,
        handle: info.handle,
        variant_title: variant.title === 'Default Title' ? null : variant.title,
        price: variant.price,
        currency: info.currency,
        image_url: info.image_url,
        product_url: info.url,
        active: info.active && variant.available,
        sort: count,
        price_checked_at: new Date(),
        last_error: info.active ? null : 'This product is not active in Shopify.',
      },
    });
    await this.audit.record({ actorId, action: 'growth.product_added', entityType: 'shop_product', entityId: row.id, details: { title: info.title, kind: input.kind } });
    return this.productView(row);
  }

  async updateProduct(id: string, patch: ProductPatch, actorId: string) {
    const row = await this.prisma.shopProduct.findUnique({ where: { id }, select: { id: true } });
    if (!row) throw new NotFoundException('Product not found.');
    const updated = await this.prisma.shopProduct.update({
      where: { id },
      data: {
        kind: patch.kind,
        active: patch.active,
        sort: patch.sort,
        print_area: patch.print_area ? (cleanArea(patch.print_area) as unknown as Prisma.InputJsonValue) : undefined,
        ...(patch.clear_mockup ? { mockup: null, mockup_mime: null } : {}),
      },
      include: { _count: { select: { clicks: true } } },
    });
    await this.audit.record({ actorId, action: 'growth.product_updated', entityType: 'shop_product', entityId: id, details: { ...patch } as Prisma.InputJsonValue });
    return this.productView(updated);
  }

  async setMockup(id: string, file: { buffer: Buffer } | undefined, actorId: string) {
    if (!file?.buffer?.length) throw new BadRequestException('Choose a product photo.');
    const mime = imageType(file.buffer);
    if (!mime) throw new BadRequestException('Use a JPG, PNG or WebP photo.');
    const row = await this.prisma.shopProduct.findUnique({ where: { id }, select: { id: true } });
    if (!row) throw new NotFoundException('Product not found.');
    const updated = await this.prisma.shopProduct.update({ where: { id }, data: { mockup: new Uint8Array(file.buffer), mockup_mime: mime }, include: { _count: { select: { clicks: true } } } });
    await this.audit.record({ actorId, action: 'growth.mockup_uploaded', entityType: 'shop_product', entityId: id });
    return this.productView(updated);
  }

  async deleteProduct(id: string, actorId: string) {
    const row = await this.prisma.shopProduct.findUnique({ where: { id }, select: { title: true } });
    if (!row) throw new NotFoundException('Product not found.');
    await this.prisma.shopProduct.delete({ where: { id } });
    await this.audit.record({ actorId, action: 'growth.product_deleted', entityType: 'shop_product', entityId: id, details: { title: row.title } });
  }

  async mockup(id: string) {
    const row = await this.prisma.shopProduct.findUnique({ where: { id }, select: { mockup: true, mockup_mime: true } });
    if (!row?.mockup || !row.mockup_mime) throw new NotFoundException('No mockup photo.');
    return { data: Buffer.from(row.mockup), mime: row.mockup_mime };
  }

  /** Prices are read again from Shopify. A deleted or sold out variant is hidden from clients. */
  async refreshPrices(onlyIds?: string[], strict = false) {
    const rows = await this.prisma.shopProduct.findMany({ where: onlyIds ? { id: { in: onlyIds } } : {}, select: { id: true, shopify_variant_id: true } });
    if (!rows.length) return this.listProducts();
    let prices: Awaited<ReturnType<ShopifyService['variantPrices']>>;
    try {
      prices = await this.shopify.variantPrices(rows.map((row) => row.shopify_variant_id));
    } catch (error) {
      if (strict) this.badShopify(error);
      throw error;
    }
    for (const row of rows) {
      const price = prices.get(row.shopify_variant_id);
      await this.prisma.shopProduct.update({
        where: { id: row.id },
        data: price
          ? {
              price: price.price,
              currency: price.currency,
              price_checked_at: new Date(),
              last_error: price.available ? null : 'Sold out or not active in Shopify.',
            }
          : { price_checked_at: new Date(), last_error: 'This variant is no longer in Shopify.' },
      });
    }
    return this.listProducts();
  }

  /** Delivered orders whose client allowed us to sell prints of the artwork (PDF Phase 2). */
  async printsCleared() {
    const rows = await this.prisma.order.findMany({
      where: { resale_allowed: true },
      orderBy: { resale_decided_at: 'desc' },
      take: 100,
      select: { id: true, resale_decided_at: true, quote: { select: { summary: true } }, lead: { select: { id: true, name: true, handle: true } } },
    });
    return rows;
  }

  // ---------------------------------------------------------------- client quote page

  private async deliveredByToken(token: string) {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new NotFoundException('This quote link is not valid.');
    const quote = await this.prisma.quote.findUnique({
      where: { public_token: token },
      select: {
        id: true,
        total: true,
        lead_id: true,
        payments: { where: { status: PaymentStatus.VERIFIED }, select: { amount: true } },
        order: { select: { id: true, delivered_at: true, resale_allowed: true } },
      },
    });
    if (!quote) throw new NotFoundException('This quote link is not valid.');
    const paid = quote.payments.reduce((sum, payment) => sum + Number(payment.amount), 0);
    const delivered = Boolean(quote.order?.delivered_at) && paid + 0.009 >= Number(quote.total);
    return { quote, order: quote.order, delivered };
  }

  private async offerRows() {
    const where = { active: true, last_error: null };
    const stale = await this.prisma.shopProduct.findMany({
      where: { ...where, OR: [{ price_checked_at: null }, { price_checked_at: { lt: new Date(Date.now() - PRICE_MAX_AGE) } }] },
      select: { id: true },
    });
    // A failed refresh keeps the last Shopify price; the checkout always charges the live price.
    if (stale.length) await this.refreshPrices(stale.map((row) => row.id)).catch(() => undefined);
    return this.prisma.shopProduct.findMany({ where, orderBy: [{ sort: 'asc' }, { created_at: 'asc' }] });
  }

  /** Merch and prints for the client's own delivered artwork. Empty until the order is delivered and paid. */
  async portalShop(token: string) {
    const { order, delivered } = await this.deliveredByToken(token);
    const settings = await this.settings();
    if (!delivered || !order) return { available: false, products: [], resale_allowed: null };
    const domain = await this.shopify.storeDomain();
    const rows = settings.upsell_enabled === false || !domain ? [] : await this.offerRows();
    return {
      available: true,
      art_url: `/api/public/quotes/${token}/download/jpg`,
      resale_allowed: order.resale_allowed,
      products: rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        title: row.title,
        variant_title: row.variant_title,
        price_text: formatMoney(Number(row.price), row.currency),
        image_url: row.image_url,
        mockup_url: row.mockup ? `/api/public/shop-products/${row.id}/mockup` : null,
        print_area: cleanArea(row.print_area),
        buy_url: `/api/public/quotes/${token}/shop/${row.id}`,
      })),
    };
  }

  /** The Buy button: counts the click, then opens Shopify checkout. */
  async buyLink(token: string, productId: string) {
    const { quote, order, delivered } = await this.deliveredByToken(token);
    if (!delivered || !order) throw new NotFoundException('This offer opens after your artwork is delivered.');
    const product = await this.prisma.shopProduct.findFirst({ where: { id: productId, active: true, last_error: null } });
    if (!product) throw new NotFoundException('This product is not available any more.');
    const url = cartPermalink(await this.shopify.storeDomain(), product.shopify_variant_id, {
      dmw_lead: quote.lead_id,
      dmw_order: order.id,
      dmw_product: product.id,
    });
    if (!url) throw new NotFoundException('The shop is not connected yet.');
    await this.prisma.upsellClick.create({ data: { product_id: product.id, lead_id: quote.lead_id, order_id: order.id } });
    return url;
  }

  /** The client's answer: may we sell prints of this artwork to others? Only asked after delivery. */
  async setResale(token: string, allowed: boolean) {
    const { quote, order, delivered } = await this.deliveredByToken(token);
    if (!delivered || !order) throw new BadRequestException('You can answer this after your artwork is delivered.');
    await this.prisma.order.update({ where: { id: order.id }, data: { resale_allowed: allowed, resale_decided_at: new Date() } });
    await this.audit.record({ actorId: null, action: allowed ? 'order.resale_allowed' : 'order.resale_refused', entityType: 'lead', entityId: quote.lead_id, details: { order: order.id } });
    this.realtime.leadChanged(quote.lead_id);
    return this.portalShop(token);
  }

  /** The merch touch (14 days after delivery) links to the shop part of the quote page. */
  async merchLink(leadId: string) {
    const settings = await this.settings();
    if (settings.upsell_enabled === false || !(await this.shopify.storeDomain())) return '';
    const [products, order] = await Promise.all([
      this.prisma.shopProduct.count({ where: { active: true, last_error: null } }),
      this.prisma.order.findFirst({ where: { lead_id: leadId, delivered_at: { not: null } }, orderBy: { delivered_at: 'desc' }, select: { quote: { select: { public_token: true } } } }),
    ]);
    return products && order?.quote.public_token ? `${portalLink(order.quote.public_token)}#shop` : '';
  }

  // ---------------------------------------------------------------- abandoned checkouts

  private attribute(payload: CheckoutPayload, name: string) {
    return payload.note_attributes?.find((item) => item.name === name)?.value ?? null;
  }

  private async findLead(payload: CheckoutPayload) {
    const fromLink = this.attribute(payload, 'dmw_lead');
    if (fromLink && UUID.test(fromLink)) {
      const lead = await this.prisma.lead.findUnique({ where: { id: fromLink }, select: { id: true } });
      if (lead) return lead.id;
    }
    const email = (payload.email || payload.customer?.email || '').trim().toLowerCase();
    if (email) {
      const lead = await this.prisma.lead.findFirst({ where: { email: { equals: email, mode: 'insensitive' } }, orderBy: { last_message_at: 'desc' }, select: { id: true } });
      if (lead) return lead.id;
    }
    const phone = payload.phone || payload.customer?.phone || payload.shipping_address?.phone || payload.billing_address?.phone;
    const digits = (phone ?? '').replace(/\D/g, '');
    if (digits.length >= 7) {
      const candidates = await this.prisma.lead.findMany({ where: { phone: { contains: digits.slice(-7) } }, orderBy: { last_message_at: 'desc' }, take: 20, select: { id: true, phone: true } });
      const match = candidates.find((lead) => samePhone(lead.phone, phone));
      if (match) return match.id;
    }
    return null;
  }

  /** checkouts/create and checkouts/update webhooks. Quote payment links are left to the quote reminders. */
  async onCheckout(payload: CheckoutPayload) {
    const token = String(payload.token ?? '').slice(0, 200);
    if (!token || this.attribute(payload, 'dmw_quote_id')) return;
    const leadId = await this.findLead(payload);
    const product = this.attribute(payload, 'dmw_product');
    const order = this.attribute(payload, 'dmw_order');
    const data = {
      lead_id: leadId,
      email: (payload.email || payload.customer?.email || null)?.slice(0, 200) ?? null,
      phone: (payload.phone || payload.customer?.phone || payload.shipping_address?.phone || null)?.slice(0, 50) ?? null,
      url: payload.abandoned_checkout_url?.startsWith('https://') ? payload.abandoned_checkout_url.slice(0, 1000) : null,
      total: payload.total_price ? Number(payload.total_price) : null,
      currency: (payload.presentment_currency || payload.currency || null)?.slice(0, 3) ?? null,
      items: itemsText(payload.line_items),
      upsell_product: product && UUID.test(product) ? product : null,
      upsell_order: order && UUID.test(order) ? order : null,
      completed_at: payload.completed_at ? new Date(payload.completed_at) : null,
    };
    await this.prisma.shopifyCheckout.upsert({
      where: { token },
      create: { token, started_at: payload.created_at ? new Date(payload.created_at) : new Date(), ...data },
      update: data,
    });
  }

  /** orders/create and orders/paid: the checkout is done. A merch order counts as an upsell sale. */
  async onShopifyOrder(payload: OrderPayload) {
    if (this.attribute(payload, 'dmw_quote_id')) return;
    const token = payload.checkout_token ? String(payload.checkout_token) : null;
    const now = new Date();
    if (token) {
      const row = await this.prisma.shopifyCheckout.findUnique({ where: { token } });
      if (row) {
        if (!row.completed_at) await this.prisma.shopifyCheckout.update({ where: { token }, data: { completed_at: now, recovered: Boolean(row.reminded_at) } });
        return;
      }
    }
    const product = this.attribute(payload, 'dmw_product');
    const order = this.attribute(payload, 'dmw_order');
    if (!product || !UUID.test(product)) return;
    // Bought straight from the Buy button without a saved checkout: still an upsell sale.
    const key = `order:${payload.admin_graphql_api_id ?? payload.id ?? token}`;
    await this.prisma.shopifyCheckout.upsert({
      where: { token: key },
      create: {
        token: key,
        lead_id: await this.findLead(payload),
        total: payload.total_price ? Number(payload.total_price) : null,
        currency: (payload.presentment_currency || payload.currency || null)?.slice(0, 3) ?? null,
        items: itemsText(payload.line_items),
        upsell_product: product,
        upsell_order: order && UUID.test(order) ? order : null,
        started_at: now,
        completed_at: now,
      },
      update: {},
    });
  }

  private async planCheckoutReminders(settings: Settings) {
    const minutes = settings.checkout_reminder_minutes ?? 60;
    const rows = await this.prisma.shopifyCheckout.findMany({
      where: {
        lead_id: { not: null },
        url: { not: null },
        completed_at: null,
        reminded_at: null,
        started_at: { lt: new Date(Date.now() - minutes * 60_000), gt: new Date(Date.now() - 3 * DAY) },
      },
      take: 50,
    });
    for (const row of rows) {
      // Claim it first so two runs never remind twice.
      const claimed = await this.prisma.shopifyCheckout.updateMany({ where: { id: row.id, reminded_at: null }, data: { reminded_at: new Date() } });
      if (claimed.count) await this.queueTouch(row.lead_id as string, 'CHECKOUT', 'checkout', row.id, settings);
    }
  }

  async checkouts() {
    const rows = await this.prisma.shopifyCheckout.findMany({ orderBy: { started_at: 'desc' }, take: 100 });
    const leads = await this.prisma.lead.findMany({ where: { id: { in: rows.map((row) => row.lead_id).filter((id): id is string => Boolean(id)) } }, select: { id: true, name: true, handle: true } });
    return rows.map((row) => ({
      ...row,
      total: row.total === null ? null : Number(row.total),
      total_text: row.total === null || !row.currency ? '' : formatMoney(Number(row.total), row.currency),
      lead: leads.find((lead) => lead.id === row.lead_id) ?? null,
    }));
  }

  // ---------------------------------------------------------------- occasions

  private checkOccasion(input: OccasionInput) {
    if (!validDay(input.month, input.day)) throw new BadRequestException('Choose a real day and month.');
  }

  async occasionsFor(leadId: string) {
    const rows = await this.prisma.occasion.findMany({ where: { lead_id: leadId }, orderBy: [{ month: 'asc' }, { day: 'asc' }] });
    return rows.map((row) => ({ ...row, next_date: nextOccurrence(row.month, row.day, new Date()) }));
  }

  async addOccasion(leadId: string, input: OccasionInput, actorId: string) {
    this.checkOccasion(input);
    await this.prisma.occasion.create({ data: { lead_id: leadId, label: input.label, month: input.month, day: input.day, created_by: actorId } });
    await this.audit.record({ actorId, action: 'occasion.added', entityType: 'lead', entityId: leadId, details: { label: input.label } });
    this.realtime.leadChanged(leadId);
    return this.occasionsFor(leadId);
  }

  async occasionLead(id: string) {
    const row = await this.prisma.occasion.findUnique({ where: { id }, select: { lead_id: true } });
    if (!row) throw new NotFoundException('Occasion not found.');
    return row.lead_id;
  }

  async updateOccasion(id: string, input: OccasionInput, actorId: string) {
    this.checkOccasion(input);
    const row = await this.prisma.occasion.update({ where: { id }, data: { label: input.label, month: input.month, day: input.day, active: input.active ?? true } });
    await this.audit.record({ actorId, action: 'occasion.updated', entityType: 'lead', entityId: row.lead_id, details: { label: input.label } });
    this.realtime.leadChanged(row.lead_id);
    return this.occasionsFor(row.lead_id);
  }

  async deleteOccasion(id: string, actorId: string) {
    const row = await this.prisma.occasion.delete({ where: { id } });
    await this.audit.record({ actorId, action: 'occasion.deleted', entityType: 'lead', entityId: row.lead_id, details: { label: row.label } });
    this.realtime.leadChanged(row.lead_id);
    return this.occasionsFor(row.lead_id);
  }

  /** After delivery: a yearly occasion from the brief (birthday, anniversary) is saved for next year. */
  async onDelivered(orderId: string) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, select: { lead_id: true, lead: { select: { brief: true } } } });
    const brief = order?.lead.brief;
    const found = occasionFromBrief(brief?.occasion, brief?.recipient, brief?.deadline);
    if (!order || !found) return;
    const exists = await this.prisma.occasion.count({ where: { lead_id: order.lead_id, month: found.month, day: found.day } });
    if (exists) return;
    await this.prisma.occasion.create({ data: { lead_id: order.lead_id, ...found, source: 'brief' } });
    await this.audit.record({ actorId: null, action: 'occasion.saved_from_brief', entityType: 'lead', entityId: order.lead_id, details: { label: found.label } });
  }

  private async planOccasionReminders(settings: Settings) {
    const days = settings.occasion_reminder_days ?? 21;
    const rows = await this.prisma.occasion.findMany({ where: { active: true, lead: { opted_out: false, ...NOT_TEST } }, take: 2000 });
    const now = new Date();
    for (const row of rows) {
      if (!occasionDue(row, now, days).due) continue;
      const claimed = await this.prisma.occasion.updateMany({ where: { id: row.id, last_reminded_at: row.last_reminded_at }, data: { last_reminded_at: now } });
      if (claimed.count) await this.queueTouch(row.lead_id, 'OCCASION', 'occasion', row.id, settings);
    }
  }

  async upcomingOccasions() {
    const rows = await this.prisma.occasion.findMany({ where: { active: true }, take: 500, include: { lead: { select: { id: true, name: true, handle: true, channel: true } } } });
    const now = new Date();
    return rows
      .map((row) => ({ ...row, next_date: nextOccurrence(row.month, row.day, now) }))
      .sort((a, b) => a.next_date.getTime() - b.next_date.getTime())
      .slice(0, 100);
  }

  // ---------------------------------------------------------------- referrals

  /** Runs on every client message. A new client who writes a code is linked to the referrer. */
  async onClientText(leadId: string, text: string | null | undefined) {
    const code = parseReferralCode(text);
    if (!code) return;
    const [lead, linked, orders] = await Promise.all([
      this.prisma.lead.findUnique({ where: { id: leadId }, select: { id: true, source_tag: true } }),
      this.prisma.referral.count({ where: { referred_lead_id: leadId } }),
      this.prisma.order.count({ where: { lead_id: leadId } }),
    ]);
    // Codes are for new clients only, once.
    if (!lead || linked || orders) return;
    const found = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT l.id FROM leads l
      WHERE l.id::text LIKE ${`${codePrefix(code)}%`}
        AND EXISTS (SELECT 1 FROM orders o WHERE o.lead_id = l.id AND o.delivered_at IS NOT NULL)
      ORDER BY l.created_at ASC LIMIT 1`;
    const referrerId = found[0]?.id;
    if (!referrerId || referrerId === leadId) return;
    const settings = await this.settings();
    try {
      await this.prisma.referral.create({
        data: {
          code,
          referrer_lead_id: referrerId,
          referred_lead_id: leadId,
          discount_percent: settings.referral_discount_percent ?? 10,
          reward_percent: settings.referral_reward_percent ?? 10,
        },
      });
    } catch (error) {
      // Two messages with the code at the same moment: the first one wins.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return;
      throw error;
    }
    // Lead scoring gives referrals the top source score (PDF 9.2).
    if (!lead.source_tag?.includes('referral')) {
      await this.prisma.lead.update({ where: { id: leadId }, data: { source_tag: `${lead.source_tag ? `${lead.source_tag} ` : ''}referral`.slice(0, 100) } });
    }
    await this.audit.record({ actorId: null, action: 'referral.linked', entityType: 'lead', entityId: leadId, details: { code, referrer: referrerId } });
    this.realtime.leadChanged(leadId);
  }

  /** What the quote builder offers: the friend's discount, or the referrer's earned reward. */
  async quoteOffer(leadId: string) {
    const referred = await this.prisma.referral.findUnique({ where: { referred_lead_id: leadId }, include: { referrer: { select: { name: true } } } });
    if (referred && referred.status === 'LINKED' && referred.discount_percent > 0) {
      return { kind: 'discount' as const, percent: referred.discount_percent, code: referred.code, note: `Referred by ${referred.referrer.name || 'a client'} (${referred.code})` };
    }
    const rewards = await this.prisma.referral.findMany({ where: { referrer_lead_id: leadId, status: 'CONVERTED', reward_used_at: null, reward_percent: { gt: 0 } }, orderBy: { converted_at: 'asc' } });
    if (rewards.length) {
      return { kind: 'reward' as const, percent: rewards[0].reward_percent, code: referralCode(leadId), note: `${rewards.length} referral reward${rewards.length > 1 ? 's' : ''} earned` };
    }
    return null;
  }

  /** The first booked order: the friend's discount is used, and the referrer is thanked with a reward. */
  async onBooked(leadId: string, quoteId: string, referralPercent: number) {
    const settings = await this.settings();
    const referred = await this.prisma.referral.findUnique({ where: { referred_lead_id: leadId } });
    if (referred?.status === 'LINKED') {
      await this.prisma.referral.update({
        where: { id: referred.id },
        data: { status: 'CONVERTED', converted_at: new Date(), discount_quote_id: referralPercent > 0 ? quoteId : null },
      });
      await this.audit.record({ actorId: null, action: 'referral.converted', entityType: 'lead', entityId: referred.referrer_lead_id, details: { friend: leadId } });
      if (referred.reward_percent > 0) await this.queueTouch(referred.referrer_lead_id, 'REFERRAL', 'referral_thanks', referred.id, settings);
      return;
    }
    if (referralPercent > 0) {
      const reward = await this.prisma.referral.findFirst({ where: { referrer_lead_id: leadId, status: 'CONVERTED', reward_used_at: null }, orderBy: { converted_at: 'asc' } });
      if (reward) await this.prisma.referral.update({ where: { id: reward.id }, data: { reward_used_at: new Date(), reward_quote_id: quoteId } });
    }
  }

  async referrals() {
    return this.prisma.referral.findMany({
      orderBy: { created_at: 'desc' },
      take: 100,
      include: { referrer: { select: { id: true, name: true, handle: true } }, referred: { select: { id: true, name: true, handle: true, stage: true } } },
    });
  }

  /** The growth box in the lead panel. */
  async leadView(leadId: string) {
    const [delivered, referredBy, made, occasions, clicks] = await Promise.all([
      this.prisma.order.count({ where: { lead_id: leadId, delivered_at: { not: null } } }),
      this.prisma.referral.findUnique({ where: { referred_lead_id: leadId }, include: { referrer: { select: { id: true, name: true, handle: true } } } }),
      this.prisma.referral.findMany({ where: { referrer_lead_id: leadId }, orderBy: { created_at: 'desc' }, include: { referred: { select: { id: true, name: true, handle: true, stage: true } } } }),
      this.occasionsFor(leadId),
      this.prisma.upsellClick.count({ where: { lead_id: leadId } }),
    ]);
    return {
      code: delivered ? referralCode(leadId) : null,
      referred_by: referredBy,
      referrals: made,
      occasions,
      upsell_clicks: clicks,
      quote_offer: await this.quoteOffer(leadId),
    };
  }

  // ---------------------------------------------------------------- follow-up engine hooks

  /** Why a growth touch must not go out any more, or null. Checked right before sending. */
  async stillValid(touch: { stage: string; ref_id: string | null; lead_id: string }) {
    if (!touch.ref_id) return 'Nothing to remind about.';
    if (touch.stage === 'CHECKOUT') {
      const row = await this.prisma.shopifyCheckout.findUnique({ where: { id: touch.ref_id }, select: { completed_at: true } });
      return !row ? 'The checkout was removed' : row.completed_at ? 'The client finished the checkout' : null;
    }
    if (touch.stage === 'OCCASION') {
      const row = await this.prisma.occasion.findUnique({ where: { id: touch.ref_id }, select: { active: true } });
      return row?.active ? null : 'The occasion was removed or switched off';
    }
    if (touch.stage === 'REFERRAL') {
      const row = await this.prisma.referral.findUnique({ where: { id: touch.ref_id }, select: { status: true } });
      return row?.status === 'CONVERTED' ? null : 'The referral was not booked';
    }
    return null;
  }

  /** Words for a growth touch. */
  async touchValues(touch: { stage: string; ref_id: string | null }, settings: Settings): Promise<Record<string, string>> {
    const reward = settings.referral_reward_percent ?? 10;
    const values: Record<string, string> = { ref_reward: reward ? `${reward}%` : '' };
    if (!touch.ref_id) return values;
    if (touch.stage === 'CHECKOUT') {
      const row = await this.prisma.shopifyCheckout.findUnique({ where: { id: touch.ref_id } });
      values.checkout = row?.url ?? '';
      values.items = row?.items || 'some items';
    }
    if (touch.stage === 'OCCASION') {
      const row = await this.prisma.occasion.findUnique({ where: { id: touch.ref_id } });
      if (row) {
        values.occasion = row.label.charAt(0).toUpperCase() + row.label.slice(1);
        values.date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(nextOccurrence(row.month, row.day, new Date()));
      }
    }
    if (touch.stage === 'REFERRAL') {
      const row = await this.prisma.referral.findUnique({ where: { id: touch.ref_id } });
      if (row) values.ref_reward = `${row.reward_percent}%`;
    }
    return values;
  }

  // ---------------------------------------------------------------- numbers

  async stats(days = 30) {
    const since = new Date(Date.now() - days * DAY);
    const [delivered, merchSent, clicks, clickLeads, sales, linked, converted, started, reminded, recovered, occasions] = await Promise.all([
      this.prisma.order.count({ where: { delivered_at: { gte: since } } }),
      this.prisma.followup.count({ where: { template_key: 'merch', sent_at: { gte: since } } }),
      this.prisma.upsellClick.count({ where: { created_at: { gte: since } } }),
      this.prisma.upsellClick.groupBy({ by: ['lead_id'], where: { created_at: { gte: since } } }),
      this.prisma.shopifyCheckout.findMany({ where: { upsell_product: { not: null }, completed_at: { gte: since } }, select: { total: true, currency: true } }),
      this.prisma.referral.count({ where: { created_at: { gte: since } } }),
      this.prisma.referral.count({ where: { converted_at: { gte: since } } }),
      this.prisma.shopifyCheckout.count({ where: { started_at: { gte: since }, upsell_product: null, NOT: { token: { startsWith: 'order:' } } } }),
      this.prisma.shopifyCheckout.count({ where: { reminded_at: { gte: since } } }),
      this.prisma.shopifyCheckout.count({ where: { recovered: true, completed_at: { gte: since } } }),
      this.prisma.occasion.count({ where: { active: true } }),
    ]);
    return {
      days,
      delivered,
      merch_offers_sent: merchSent,
      upsell_clicks: clicks,
      upsell_click_clients: clickLeads.length,
      upsell_sales: sales.length,
      upsell_rate: delivered ? Math.round((sales.length / delivered) * 1000) / 10 : null,
      referrals_linked: linked,
      referrals_converted: converted,
      checkouts_started: started,
      checkouts_reminded: reminded,
      checkouts_recovered: recovered,
      occasions_saved: occasions,
    };
  }
}
