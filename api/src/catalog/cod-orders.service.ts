import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DeliveryState, MessageDirection, MessageSender, Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { AiService, ChatTurn } from '../bot/ai.service';
import { ChannelRegistry } from '../channels/channel-registry.service';
import { RealtimeGateway } from '../channels/realtime.gateway';
import { preview } from '../common/contact';
import { PrismaService } from '../prisma/prisma.service';
import {
  buildOrder,
  BuiltOrder,
  CatalogLine,
  CodStatus,
  COD_STATUSES,
  DeliveryRule,
  missingText,
  money,
  NEXT_STATUS,
  ORDER_SCHEMA,
  orderReaderPrompt,
  orderSummary,
} from './order-rules';

const readingSchema = z.object({
  items: z
    .array(z.object({ code: z.string().max(20).catch(''), quantity: z.coerce.number().catch(1), option: z.string().max(80).nullable().catch(null) }))
    .max(20)
    .catch([]),
  name: z.string().max(120).nullable().catch(null),
  phone: z.string().max(40).nullable().catch(null),
  city: z.string().max(80).nullable().catch(null),
  address: z.string().max(400).nullable().catch(null),
  notes: z.string().max(400).nullable().catch(null),
});

/** A waiting summary stays valid for two days. */
const DRAFT_MS = 48 * 3_600_000;

type Lang = 'en' | 'ur-Latn' | 'ur';
const STATUS_TEXT: Record<'CONFIRMED' | 'SHIPPED' | 'DELIVERED' | 'CANCELLED', Record<Lang, string>> = {
  CONFIRMED: {
    en: 'Your order #{number} is confirmed. We will send it soon.',
    'ur-Latn': 'Aap ka order #{number} confirm ho gaya hai. Hum jald bhej denge.',
    ur: 'آپ کا آرڈر #{number} کنفرم ہو گیا ہے۔ ہم جلد بھیج دیں گے۔',
  },
  SHIPPED: {
    en: 'Your order #{number} is on its way.{tracking}',
    'ur-Latn': 'Aap ka order #{number} bhej diya gaya hai.{tracking}',
    ur: 'آپ کا آرڈر #{number} بھیج دیا گیا ہے۔{tracking}',
  },
  DELIVERED: {
    en: 'Your order #{number} is delivered. Thank you for shopping with {brand}!',
    'ur-Latn': 'Aap ka order #{number} deliver ho gaya hai. {brand} se khareedari ka shukriya!',
    ur: 'آپ کا آرڈر #{number} پہنچ گیا ہے۔ {brand} سے خریداری کا شکریہ!',
  },
  CANCELLED: {
    en: 'Your order #{number} has been cancelled.{reason}',
    'ur-Latn': 'Aap ka order #{number} cancel kar diya gaya hai.{reason}',
    ur: 'آپ کا آرڈر #{number} منسوخ کر دیا گیا ہے۔{reason}',
  },
};

export interface OrderQuery {
  brand_id?: string;
  status?: string;
  q?: string;
}

@Injectable()
export class CodOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
    private readonly audit: AuditService,
    private readonly channels: ChannelRegistry,
    private readonly realtime: RealtimeGateway,
  ) {}

  // ---------- In the chat ----------

  async pendingDraft(leadId: string) {
    return this.prisma.codOrder.findFirst({
      where: { lead_id: leadId, status: 'DRAFT', created_at: { gte: new Date(Date.now() - DRAFT_MS) } },
      orderBy: { created_at: 'desc' },
    });
  }

  /**
   * Reads the order from the chat and checks it against the catalog. Complete: a DRAFT with the summary
   * the client must answer YES to. Not complete: the question for what is missing.
   */
  async draftFrom(
    lead: { id: string; brand_id: string | null; language: string | null; country: string | null; name: string | null; phone: string | null },
    turns: ChatTurn[],
    catalog: CatalogLine[],
    delivery: DeliveryRule,
  ): Promise<{ ok: true; summary: string } | { ok: false; message: string }> {
    const reading = await this.ai.read(orderReaderPrompt(catalog, delivery.currency), turns, ORDER_SCHEMA, (value) => readingSchema.parse(value));
    const result = buildOrder(
      {
        items: reading.items,
        name: reading.name ?? (lead.name && lead.name !== 'Website visitor' ? lead.name : null),
        phone: reading.phone ?? lead.phone,
        city: reading.city,
        address: reading.address,
        notes: reading.notes,
      },
      catalog,
      delivery,
      lead.country ?? 'PK',
    );
    if (!result.ok) return { ok: false, message: missingText(result.missing, result.sold_out, lead.language) };
    const order = result.order;
    await this.prisma.$transaction(async (tx) => {
      // One waiting summary per chat: a newer one replaces it.
      await tx.codOrder.deleteMany({ where: { lead_id: lead.id, status: 'DRAFT' } });
      await tx.codOrder.create({ data: this.data(order, lead.brand_id, lead.id) });
    });
    const summary = orderSummary(order, lead.language);
    return { ok: true, summary: result.sold_out.length ? `${missingText([], result.sold_out, lead.language)}\n${summary}` : summary };
  }

  private data(order: BuiltOrder, brandId: string | null, leadId: string) {
    return {
      brand_id: brandId,
      lead_id: leadId,
      status: 'DRAFT',
      items: order.items as unknown as Prisma.InputJsonValue,
      subtotal: new Prisma.Decimal(order.subtotal),
      delivery_fee: new Prisma.Decimal(order.delivery_fee),
      total: new Prisma.Decimal(order.total),
      currency: order.currency,
      customer_name: order.customer_name,
      phone: order.phone,
      city: order.city,
      address: order.address,
      notes: order.notes,
    };
  }

  /** The client said YES. The phone of the order is saved on the lead when it has none. */
  async place(orderId: string) {
    // The number comes when the order is placed, so drafts leave no gaps.
    const [{ next }] = await this.prisma.$queryRaw<{ next: bigint }[]>`SELECT nextval('cod_orders_number_seq') AS next`;
    const order = await this.prisma.codOrder.update({ where: { id: orderId }, data: { status: 'PLACED', placed_at: new Date(), number: Number(next) } });
    if (order.lead_id) {
      await this.prisma.lead.updateMany({ where: { id: order.lead_id, phone: null }, data: { phone: order.phone } });
      await this.prisma.lead.updateMany({ where: { id: order.lead_id, OR: [{ name: null }, { name: 'Website visitor' }] }, data: { name: order.customer_name } });
    }
    await this.audit.record({ actorId: null, action: 'cod_order.placed', entityType: 'cod_order', entityId: order.id, details: { number: order.number, total: Number(order.total), currency: order.currency } });
    return order;
  }

  async cancelDraft(orderId: string) {
    await this.prisma.codOrder.deleteMany({ where: { id: orderId, status: 'DRAFT' } });
  }

  /** One line for the team task. */
  taskText(order: { number: number | null; items: Prisma.JsonValue; total: Prisma.Decimal; currency: string; customer_name: string; phone: string; city: string }) {
    const items = (order.items as { quantity: number; name: string; option: string | null }[]).map((item) => `${item.quantity} x ${item.name}${item.option ? ` (${item.option})` : ''}`).join(', ');
    return `New cash on delivery order #${order.number}: ${items}. Total ${money(Number(order.total), order.currency)}. ${order.customer_name}, +${order.phone}, ${order.city}. Call to confirm, then mark it Confirmed on the Orders page.`.slice(0, 480);
  }

  // ---------- Orders page ----------

  private view(row: Prisma.CodOrderGetPayload<{ include: { brand: { select: { id: true; name: true; color: true } }; lead: { select: { id: true; channel: true; name: true; handle: true } } } }>) {
    return {
      id: row.id,
      number: row.number,
      status: row.status,
      brand: row.brand,
      lead: row.lead,
      items: row.items,
      subtotal: Number(row.subtotal),
      delivery_fee: Number(row.delivery_fee),
      total: Number(row.total),
      currency: row.currency,
      customer_name: row.customer_name,
      phone: row.phone,
      city: row.city,
      address: row.address,
      notes: row.notes,
      tracking: row.tracking,
      cancel_reason: row.cancel_reason,
      placed_at: row.placed_at,
      confirmed_at: row.confirmed_at,
      shipped_at: row.shipped_at,
      delivered_at: row.delivered_at,
      cancelled_at: row.cancelled_at,
      created_at: row.created_at,
      next: NEXT_STATUS[row.status as CodStatus] ?? [],
    };
  }

  private readonly include = {
    brand: { select: { id: true, name: true, color: true } },
    lead: { select: { id: true, channel: true, name: true, handle: true } },
  } as const;

  private where(query: OrderQuery): Prisma.CodOrderWhereInput {
    const q = query.q?.trim();
    const number = q && /^#?\d+$/.test(q) ? Number(q.replace('#', '')) : null;
    return {
      status: query.status && (COD_STATUSES as readonly string[]).includes(query.status) ? query.status : { not: 'DRAFT' },
      ...(query.brand_id ? { brand_id: query.brand_id } : {}),
      ...(q
        ? {
            OR: [
              ...(number ? [{ number }] : []),
              { customer_name: { contains: q, mode: 'insensitive' as const } },
              { phone: { contains: q.replace(/\D/g, '') || q } },
              { city: { contains: q, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
  }

  async list(query: OrderQuery) {
    const rows = await this.prisma.codOrder.findMany({ where: this.where(query), orderBy: { created_at: 'desc' }, take: 300, include: this.include });
    const counts = await this.prisma.codOrder.groupBy({
      by: ['status'],
      where: { status: { not: 'DRAFT' }, ...(query.brand_id ? { brand_id: query.brand_id } : {}) },
      _count: { _all: true },
    });
    return { orders: rows.map((row) => this.view(row)), counts: Object.fromEntries(counts.map((row) => [row.status, row._count._all])) };
  }

  async setStatus(id: string, input: { status: CodStatus; tracking?: string | null; reason?: string | null; notify: boolean }, actorId: string) {
    const row = await this.prisma.codOrder.findUnique({ where: { id }, include: { ...this.include, brand: { select: { id: true, name: true, color: true } } } });
    if (!row) throw new NotFoundException('Order not found.');
    const allowed = NEXT_STATUS[row.status as CodStatus] ?? [];
    if (!allowed.includes(input.status)) throw new ConflictException(`A ${row.status.toLowerCase()} order cannot be marked ${input.status.toLowerCase()}.`);
    if (input.status === 'CANCELLED' && !input.reason?.trim()) throw new BadRequestException('Write why the order is cancelled.');
    const now = new Date();
    const stamp =
      input.status === 'CONFIRMED' ? { confirmed_at: now }
      : input.status === 'SHIPPED' ? { shipped_at: now, tracking: input.tracking?.trim() || null }
      : input.status === 'DELIVERED' ? { delivered_at: now }
      : { cancelled_at: now, cancel_reason: input.reason?.trim().slice(0, 300) ?? null };
    const updated = await this.prisma.codOrder.update({ where: { id }, data: { status: input.status, ...stamp }, include: this.include });
    await this.audit.record({ actorId, action: `cod_order.${input.status.toLowerCase()}`, entityType: 'cod_order', entityId: id, details: { number: row.number, from: row.status } });
    let notice: string | null = null;
    if (input.notify && updated.lead_id && input.status !== 'DRAFT' && input.status !== 'PLACED') {
      notice = await this.tellClient(updated.lead_id, input.status, updated.number, row.brand?.name ?? 'us', updated.tracking, updated.cancel_reason);
    }
    return { order: this.view(updated), notified: notice === null && input.notify, notice };
  }

  /** Sends the status message. Returns why it was not sent, or null. */
  private async tellClient(leadId: string, status: 'CONFIRMED' | 'SHIPPED' | 'DELIVERED' | 'CANCELLED', number: number | null, brand: string, tracking: string | null, reason: string | null): Promise<string | null> {
    const lead = await this.prisma.lead.findUnique({ where: { id: leadId } });
    if (!lead) return 'The chat was deleted.';
    const language: Lang = lead.language === 'ur' || lead.language === 'ur-Latn' ? lead.language : 'en';
    const text = STATUS_TEXT[status][language]
      .replace('{number}', String(number))
      .replace('{brand}', brand)
      .replace('{tracking}', tracking ? ` Tracking: ${tracking}.` : '')
      .replace('{reason}', reason ? ` ${reason}` : '');
    const plan = await this.channels.plan(lead, false);
    if (!plan.can_reply || plan.route === 'hand' || (plan.route === 'whatsapp' && plan.needs_template)) return plan.reason || 'The client cannot get a message right now (the 24 hour window is closed).';
    const message = await this.prisma.leadMessage.create({
      data: { lead_id: lead.id, channel: lead.channel, direction: MessageDirection.OUT, sender: MessageSender.BOT, text, delivery_state: DeliveryState.QUEUED },
    });
    try {
      const sent = await this.channels.send(plan, lead.channel, { kind: 'text', text }, false);
      await this.prisma.leadMessage.update({ where: { id: message.id }, data: { delivery_state: DeliveryState.SENT, channel_message_id: sent.channel_message_id } });
      await this.prisma.lead.update({ where: { id: lead.id }, data: { last_message_at: message.sent_at, last_message_preview: preview(text) } });
      return null;
    } catch (error) {
      await this.prisma.leadMessage.update({ where: { id: message.id }, data: { delivery_state: DeliveryState.FAILED } });
      return error instanceof Error ? error.message.slice(0, 200) : 'The message was not sent.';
    } finally {
      this.realtime.leadChanged(lead.id);
    }
  }

  /** Spreadsheet of orders for the courier or accounts. */
  async csv(query: OrderQuery) {
    const rows = await this.prisma.codOrder.findMany({ where: this.where(query), orderBy: { created_at: 'asc' }, include: this.include, take: 5000 });
    const cell = (value: unknown) => {
      const text = String(value ?? '').replace(/\r?\n/g, ' ');
      const safe = /^[=@\t\r]|^[+-](?![\d\s]+$)/.test(text) ? `'${text}` : text;
      return /[",]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const head = ['Order', 'Status', 'Brand', 'Date', 'Name', 'Phone', 'City', 'Address', 'Items', 'Subtotal', 'Delivery', 'Total', 'Currency', 'Tracking', 'Notes'];
    const lines = rows.map((row) =>
      [
        row.number,
        row.status,
        row.brand?.name ?? '',
        (row.placed_at ?? row.created_at).toISOString().slice(0, 10),
        row.customer_name,
        `+${row.phone}`,
        row.city,
        row.address,
        (row.items as { quantity: number; name: string; option: string | null }[]).map((item) => `${item.quantity} x ${item.name}${item.option ? ` (${item.option})` : ''}`).join('; '),
        Number(row.subtotal),
        Number(row.delivery_fee),
        Number(row.total),
        row.currency,
        row.tracking ?? '',
        row.notes ?? '',
      ]
        .map(cell)
        .join(','),
    );
    return `﻿${[head.join(','), ...lines].join('\r\n')}\r\n`;
  }
}
