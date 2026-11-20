import { Injectable } from '@nestjs/common';
import { LeadStage, MessageDirection, PaymentStatus } from '@prisma/client';
import { NOT_TEST } from '../leads/leads.service';
import { PrismaService } from '../prisma/prisma.service';

const DAY = 86_400_000;
const QUALIFIED_STAGES: LeadStage[] = [
  LeadStage.ANALYSING,
  LeadStage.QUOTED,
  LeadStage.AWAITING_PAYMENT,
  LeadStage.BOOKED,
  LeadStage.IN_PRODUCTION,
  LeadStage.QC,
  LeadStage.DELIVERED,
];

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function pct(part: number, whole: number): number | null {
  return whole ? Math.round((part / whole) * 1000) / 10 : null;
}

/** Monday 00:00 UTC of the week that holds this time. */
export function weekStart(time: Date): Date {
  const day = new Date(Date.UTC(time.getUTCFullYear(), time.getUTCMonth(), time.getUTCDate()));
  const shift = (day.getUTCDay() + 6) % 7;
  return new Date(day.getTime() - shift * DAY);
}

/** A first reply counts from the client's first message to the first message from us after it. */
export function firstReplySeconds(messages: { direction: MessageDirection; sent_at: Date }[]): number | null {
  const sorted = [...messages].sort((a, b) => a.sent_at.getTime() - b.sent_at.getTime());
  const firstIn = sorted.find((m) => m.direction === MessageDirection.IN);
  if (!firstIn) return null;
  const reply = sorted.find((m) => m.direction === MessageDirection.OUT && m.sent_at >= firstIn.sent_at);
  return reply ? Math.max(0, (reply.sent_at.getTime() - firstIn.sent_at.getTime()) / 1000) : null;
}

/** Weekly KPIs from PDF Section 12. Everything is computed from the database, nothing is typed in. */
@Injectable()
export class AnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  async report(weeks: number) {
    const to = new Date();
    const from = new Date(weekStart(to).getTime() - (weeks - 1) * 7 * DAY);
    const starts = Array.from({ length: weeks }, (_, i) => new Date(from.getTime() + i * 7 * DAY));
    const bucket = (time: Date) => Math.floor((time.getTime() - from.getTime()) / (7 * DAY));

    const leads = await this.prisma.lead.findMany({
      where: { AND: [NOT_TEST, { created_at: { gte: from } }] },
      select: {
        id: true,
        created_at: true,
        channel: true,
        stage: true,
        lost_reason: true,
        handovers: { where: { kind: 'qualified' }, select: { id: true } },
        quotes: { select: { id: true } },
        orders: { select: { id: true } },
        messages: { select: { direction: true, sent_at: true }, orderBy: { sent_at: 'asc' }, take: 30 },
      },
    });
    const qualified = (lead: (typeof leads)[number]) => QUALIFIED_STAGES.includes(lead.stage) || lead.handovers.length > 0 || lead.quotes.length > 0 || lead.orders.length > 0;

    const orders = await this.prisma.order.findMany({
      where: { created_at: { gte: from }, lead: NOT_TEST },
      select: {
        id: true,
        created_at: true,
        lead_id: true,
        quote: { select: { total: true, currency: true, inputs_json: true } },
        lead: { select: { brief: { select: { art_type: true } } } },
      },
    });
    const payments = await this.prisma.payment.findMany({
      where: { status: PaymentStatus.VERIFIED, verified_at: { gte: from } },
      select: { amount: true, currency: true, verified_at: true, quote_id: true, quote: { select: { currency: true, agreed_at: true, created_at: true } } },
    });
    const firstPayments = await this.prisma.payment.groupBy({
      by: ['quote_id'],
      where: { status: PaymentStatus.VERIFIED, quote_id: { in: [...new Set(payments.map((p) => p.quote_id))] } },
      _min: { verified_at: true },
    });
    const touches = await this.prisma.followup.findMany({
      where: { sent_at: { gte: from }, cancelled_at: null },
      select: { lead_id: true, sent_at: true },
    });
    const replies = touches.length
      ? await this.prisma.leadMessage.findMany({
          where: { direction: MessageDirection.IN, lead_id: { in: [...new Set(touches.map((t) => t.lead_id))] }, sent_at: { gte: from } },
          select: { lead_id: true, sent_at: true },
        })
      : [];
    const checks = await this.prisma.qcCheck.findMany({ where: { created_at: { gte: from } }, orderBy: { created_at: 'asc' }, select: { order_id: true, gate: true, passed: true } });
    const delivered = await this.prisma.order.findMany({
      where: { delivered_at: { gte: from } },
      select: { delivered_at: true, sketch_revisions: true, colour_revisions: true, late_reason: true, quote: { select: { delivery_date: true } } },
    });
    const allOrders = await this.prisma.order.groupBy({ by: ['lead_id'], _count: { _all: true } });

    // Weekly rows
    const rows = starts.map((start) => ({
      start,
      leads: 0,
      qualified: 0,
      paid: 0,
      reply_seconds: [] as number[],
      revenue: {} as Record<string, number>,
    }));
    for (const lead of leads) {
      const row = rows[bucket(lead.created_at)];
      if (!row) continue;
      row.leads++;
      if (qualified(lead)) row.qualified++;
      if (lead.orders.length) row.paid++;
      const seconds = firstReplySeconds(lead.messages);
      if (seconds !== null) row.reply_seconds.push(seconds);
    }
    for (const payment of payments) {
      const row = payment.verified_at ? rows[bucket(payment.verified_at)] : undefined;
      if (!row) continue;
      const currency = payment.currency ?? payment.quote.currency;
      row.revenue[currency] = Math.round(((row.revenue[currency] ?? 0) + Number(payment.amount)) * 100) / 100;
    }

    // KPI cards
    const replySeconds = rows.flatMap((r) => r.reply_seconds);
    const qualifiedLeads = leads.filter(qualified);
    const paidLeads = qualifiedLeads.filter((lead) => lead.orders.length > 0);

    const aov = new Map<string, { art_type: string; currency: string; sum: number; orders: number }>();
    for (const order of orders) {
      const key = `${order.lead.brief?.art_type ?? 'Other'}|${order.quote.currency}`;
      const item = aov.get(key) ?? { art_type: order.lead.brief?.art_type ?? 'Other', currency: order.quote.currency, sum: 0, orders: 0 };
      item.sum += Number(order.quote.total);
      item.orders++;
      aov.set(key, item);
    }

    const wins = touches.filter((touch) =>
      replies.some((reply) => reply.lead_id === touch.lead_id && touch.sent_at && reply.sent_at > touch.sent_at && reply.sent_at.getTime() - touch.sent_at.getTime() < 3 * DAY),
    ).length;

    const lost = new Map<string, number>();
    for (const lead of leads.filter((l) => l.stage === LeadStage.LOST || l.stage === LeadStage.DECLINED)) {
      const reason = (lead.lost_reason ?? 'No reason given').split(':')[0].trim();
      lost.set(reason, (lost.get(reason) ?? 0) + 1);
    }

    const collectHours = firstPayments
      .map((group) => {
        const quote = payments.find((p) => p.quote_id === group.quote_id)?.quote;
        const start = quote?.agreed_at ?? quote?.created_at;
        return start && group._min.verified_at ? (group._min.verified_at.getTime() - start.getTime()) / 3_600_000 : null;
      })
      .filter((hours): hours is number => hours !== null && hours >= 0);

    const firstCheck = new Map<string, boolean>();
    for (const check of checks) {
      const key = `${check.order_id}:${check.gate}`;
      if (!firstCheck.has(key)) firstCheck.set(key, check.passed);
    }
    const firstPassed = [...firstCheck.values()].filter(Boolean).length;

    const onTime = delivered.filter((order) => {
      const due = order.quote.delivery_date;
      return !due || (order.delivered_at as Date).getTime() <= due.getTime() + DAY;
    }).length;

    const buyers = allOrders.length;
    const repeatBuyers = allOrders.filter((group) => group._count._all > 1).length;

    const upsold = orders.filter((order) => {
      const input = order.quote.inputs_json as { source_file?: boolean; commercial_percent?: number; rush_percent?: number; tier?: string };
      return Boolean(input.source_file) || (input.commercial_percent ?? 0) > 0 || (input.rush_percent ?? 0) > 0 || input.tier === 'premium';
    }).length;

    const byChannel = new Map<string, { channel: string; leads: number; paid: number }>();
    for (const lead of leads) {
      const item = byChannel.get(lead.channel) ?? { channel: lead.channel, leads: 0, paid: 0 };
      item.leads++;
      if (lead.orders.length) item.paid++;
      byChannel.set(lead.channel, item);
    }

    return {
      range: { from, to, weeks },
      weeks: rows.map((row) => ({
        start: row.start,
        leads: row.leads,
        qualified: row.qualified,
        paid: row.paid,
        first_reply_median_seconds: median(row.reply_seconds),
        revenue: row.revenue,
      })),
      kpis: {
        first_reply: { median_seconds: median(replySeconds), under_minute_pct: pct(replySeconds.filter((s) => s < 60).length, replySeconds.length), n: replySeconds.length },
        lead_to_qualified: { pct: pct(qualifiedLeads.length, leads.length), part: qualifiedLeads.length, whole: leads.length },
        qualified_to_paid: { pct: pct(paidLeads.length, qualifiedLeads.length), part: paidLeads.length, whole: qualifiedLeads.length },
        average_order_value: [...aov.values()].map((item) => ({ art_type: item.art_type, currency: item.currency, average: Math.round((item.sum / item.orders) * 100) / 100, orders: item.orders })),
        followup_win: { pct: pct(wins, touches.length), part: wins, whole: touches.length },
        lost_reasons: [...lost.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
        upfront_collection_hours: { median: median(collectHours), n: collectHours.length },
        qc_first_pass: { pct: pct(firstPassed, firstCheck.size), part: firstPassed, whole: firstCheck.size },
        revisions_per_order: { average: delivered.length ? Math.round((delivered.reduce((sum, o) => sum + o.sketch_revisions + o.colour_revisions, 0) / delivered.length) * 10) / 10 : null, n: delivered.length },
        on_time_delivery: { pct: pct(onTime, delivered.length), part: onTime, whole: delivered.length },
        repeat_rate: { pct: pct(repeatBuyers, buyers), part: repeatBuyers, whole: buyers },
        upsell_rate: { pct: pct(upsold, orders.length), part: upsold, whole: orders.length },
        // Refunds and reviews are handled outside this app for now, so they are shown as not tracked.
        refund_rate: null,
        review_score: null,
      },
      by_channel: [...byChannel.values()].sort((a, b) => b.leads - a.leads),
    };
  }
}
