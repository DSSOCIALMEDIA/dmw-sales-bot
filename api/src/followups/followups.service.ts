import { ConflictException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Channel, FollowupMode, LeadStage, MessageDirection, PaymentStatus } from '@prisma/client';
import type { BotSettingsData } from '../admin-settings/settings.schemas';
import { AuditService } from '../audit/audit.service';
import { checkHardRules } from '../bot/bot-rules';
import { BotService, portalLink } from '../bot/bot.service';
import { missingFields } from '../bot/scoring';
import { RealtimeGateway } from '../channels/realtime.gateway';
import { PrismaService } from '../prisma/prisma.service';
import { ProductionService } from '../production/production.service';
import { formatMoney } from '../quotes/quote-math';
import { GrowthService } from '../growth/growth.service';
import { GROWTH_STAGES, inWindow, intoWindow, planTouches, referralCode, safeZone, SEQUENCES, TOUCH_LABEL, touchText } from './followup-plan';

const WINDOW_MS = 24 * 3_600_000;
const CLOSING = ['close', 'close_offers'];
/** Channels where a message reaches the client only inside 24 hours of their last message. */
const WINDOWED: Channel[] = [Channel.WHATSAPP, Channel.INSTAGRAM, Channel.MESSENGER];

type Settings = Partial<BotSettingsData>;

/**
 * Follow-up engine (PDF section 11). Every minute it plans touches for chats that are waiting
 * for the client, and sends the ones that are due. A touch is checked again right before it is
 * sent, so a client reply, payment or stop request always wins.
 */
@Injectable()
export class FollowupsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(FollowupsService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly bot: BotService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeGateway,
    private readonly production: ProductionService,
    private readonly growth: GrowthService,
  ) {}

  onApplicationBootstrap() {
    const every = Number(process.env.FOLLOWUP_TICK_MS ?? 60_000);
    this.timer = setInterval(() => void this.tick(), every);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const settings = await this.settings();
      await this.plan(settings);
      await this.paymentAlerts();
      await this.sendDue(settings);
    } catch (error) {
      this.logger.error(`Follow-up run failed: ${error instanceof Error ? error.message : 'unknown'}`);
    } finally {
      this.running = false;
    }
  }

  private async settings(): Promise<Settings> {
    const row = await this.prisma.botSettings.findUnique({ where: { id: 1 } });
    return (row?.data ?? {}) as Settings;
  }

  /** The last message we sent that is not itself a follow-up: the start of the waiting period. */
  private async anchor(leadId: string) {
    const touches = await this.prisma.followup.findMany({ where: { lead_id: leadId, message_id: { not: null } }, select: { message_id: true } });
    const last = await this.prisma.leadMessage.findFirst({
      where: { lead_id: leadId, direction: MessageDirection.OUT, id: { notIn: touches.map((t) => t.message_id as string) } },
      orderBy: { sent_at: 'desc' },
      select: { sent_at: true },
    });
    return last?.sent_at ?? null;
  }

  private waitingOnClient(lead: { last_client_message_at: Date | null }, anchor: Date | null): anchor is Date {
    return Boolean(anchor) && (!lead.last_client_message_at || lead.last_client_message_at.getTime() < (anchor as Date).getTime());
  }

  private async plan(settings: Settings) {
    const leads = await this.prisma.lead.findMany({
      where: {
        stage: { in: Object.keys(SEQUENCES) as LeadStage[] },
        opted_out: false,
        last_message_at: { gt: new Date(Date.now() - 120 * 24 * 3_600_000) },
      },
      orderBy: { last_message_at: 'desc' },
      take: 500,
      select: { id: true, stage: true, timezone: true, country: true, last_client_message_at: true },
    });
    for (const lead of leads) {
      // In production, reminders run only while a preview waits for the client.
      if (lead.stage === LeadStage.IN_PRODUCTION && !(await this.production.awaiting(lead.id))) continue;
      const anchor = await this.anchor(lead.id);
      if (!this.waitingOnClient(lead, anchor)) continue;
      const exists = await this.prisma.followup.count({ where: { lead_id: lead.id, stage: lead.stage, anchor_at: anchor } });
      if (exists) continue;
      const quote = lead.stage === LeadStage.QUOTED ? await this.bot.activeQuote(lead.id) : null;
      const planned = planTouches(lead.stage, anchor, {
        timeZone: safeZone(lead.timezone, lead.country),
        start: settings.send_window_start ?? '10:00',
        end: settings.send_window_end ?? '21:00',
        maxTouches: settings.max_touches_per_stage ?? 5,
        quoteValidUntil: quote?.status === 'SENT' ? quote.valid_until : null,
        links: { portfolio: settings.portfolio_url, reviews: settings.reviews_url, shop: settings.shop_url ?? 'https://digitalmaker.world' },
      });
      if (!planned.length) continue;
      await this.prisma.$transaction(async (tx) => {
        await tx.followup.updateMany({
          where: { lead_id: lead.id, sent_at: null, cancelled_at: null, stage: { notIn: GROWTH_STAGES } },
          data: { cancelled_at: new Date(), cancel_reason: 'A newer message started a new plan' },
        });
        await tx.followup.createMany({
          data: planned.map((touch) => ({
            lead_id: lead.id,
            stage: lead.stage,
            touch_no: touch.touch_no,
            template_key: touch.key,
            scheduled_at: touch.scheduled_at,
            anchor_at: anchor,
          })),
        });
      });
      this.realtime.leadChanged(lead.id);
    }
  }

  /** Payment screenshot waiting: 30 minutes alerts the team, 2 hours goes to the super admin. */
  private async paymentAlerts() {
    const pending = await this.prisma.payment.findMany({
      where: { status: PaymentStatus.PENDING, created_at: { lt: new Date(Date.now() - 30 * 60_000) } },
      include: { quote: { include: { lead: true } } },
    });
    for (const payment of pending) {
      const lead = payment.quote.lead;
      const late = payment.created_at.getTime() < Date.now() - 2 * 3_600_000;
      const kind = late ? 'payment_late' : 'payment';
      const open = await this.prisma.handover.count({ where: { lead_id: lead.id, kind, closed_at: null } });
      const alreadyFor = await this.prisma.handover.count({ where: { lead_id: lead.id, kind, reason: { contains: payment.id } } });
      if (open || alreadyFor) continue;
      const minutes = Math.round((Date.now() - payment.created_at.getTime()) / 60_000);
      await this.bot.openHandover(lead, kind, `Payment screenshot waiting ${minutes} minutes. Check it on Quotes and Payments. Payment ${payment.id}`);
    }
  }

  private async values(lead: { id: string; channel: Channel; stage: LeadStage; timezone: string | null; country: string | null }, settings: Settings) {
    const [brief, quote, refs] = await Promise.all([
      this.prisma.brief.findUnique({ where: { lead_id: lead.id } }),
      this.bot.activeQuote(lead.id),
      this.prisma.leadMessage.count({ where: { lead_id: lead.id, direction: MessageDirection.IN, NOT: { attachments: { equals: [] } } } }),
    ]);
    const missing = missingFields({
      art_type: brief?.art_type,
      purpose: brief?.purpose,
      style: brief?.style,
      deadline: brief?.deadline,
      budget_tier: brief?.budget_tier,
      budget_amount: brief?.budget_amount ? Number(brief.budget_amount) : null,
      has_references: refs > 0 || (Array.isArray(brief?.references) && brief.references.length > 0),
    });
    const zone = safeZone(lead.timezone, lead.country);
    const payLink = quote?.invoice_url && lead.stage === LeadStage.AWAITING_PAYMENT ? quote.invoice_url : quote?.public_token ? portalLink(quote.public_token) : '';
    return {
      portfolio: settings.portfolio_url ?? '',
      reviews: settings.reviews_url ?? '',
      shop: settings.shop_url ?? 'https://digitalmaker.world',
      link: payLink,
      upfront: quote ? formatMoney(Number(quote.upfront_amount), quote.currency) : '',
      valid: quote ? new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' }).format(quote.valid_until) : '',
      art: brief?.art_type || 'artwork',
      missing_field: missing[0] ?? '',
      ref: referralCode(lead.id),
      ref_discount: settings.referral_discount_percent === 0 ? '' : `${settings.referral_discount_percent ?? 10}%`,
      ref_reward: settings.referral_reward_percent === 0 ? '' : `${settings.referral_reward_percent ?? 10}%`,
      merch: (await this.growth.merchLink(lead.id)) || (settings.shop_url ?? 'https://digitalmaker.world'),
      kind: { sketch: 'sketch', colour: 'colour version', final: 'final artwork' }[(await this.production.awaiting(lead.id))?.kind ?? 'sketch'] ?? 'preview',
    };
  }

  /** Why a touch must be sent by a person instead of automatically, or null. */
  private manualReason(lead: { channel: Channel; handle: string | null; bot_paused: boolean; last_client_message_at: Date | null }, settings: Settings) {
    if (settings.followups_auto === false) return 'Automatic follow-ups are off in Settings.';
    if (lead.bot_paused) return 'A person is handling this chat.';
    if (lead.channel === Channel.WEB_FORM) return 'This lead came from the web form. Contact the client by phone or email.';
    if (lead.channel === Channel.TIKTOK || lead.channel === Channel.MANUAL) return 'Send this in the app the client used, then log it in the chat.';
    if (WINDOWED.includes(lead.channel)) {
      if (!lead.handle) return 'No contact handle on this lead.';
      if (!lead.last_client_message_at || Date.now() - lead.last_client_message_at.getTime() > WINDOW_MS) {
        return lead.channel === Channel.WHATSAPP
          ? 'The 24 hour WhatsApp window is closed. Send an approved template.'
          : 'The 24 hour window is closed. Only a person may reply now.';
      }
    }
    return null;
  }

  private async sendDue(settings: Settings) {
    const due = await this.prisma.followup.findMany({
      where: { mode: FollowupMode.AUTO, sent_at: null, cancelled_at: null, scheduled_at: { lte: new Date() }, lead: { followups_paused: false } },
      orderBy: { scheduled_at: 'asc' },
      take: 50,
      include: { lead: true },
    });
    const handled = new Set<string>();
    for (const touch of due) {
      const lead = touch.lead;
      // One touch per client at a time, at least an hour apart, even after the server was off.
      if (handled.has(lead.id)) continue;
      handled.add(lead.id);
      const recent = await this.prisma.followup.count({ where: { lead_id: lead.id, sent_at: { gt: new Date(Date.now() - 50 * 60_000) }, done_by: null } });
      if (recent) {
        await this.prisma.followup.update({ where: { id: touch.id }, data: { scheduled_at: new Date(Date.now() + 60 * 60_000) } });
        continue;
      }
      const cancel = (reason: string) =>
        this.prisma.followup.updateMany({ where: { id: touch.id, sent_at: null }, data: { cancelled_at: new Date(), cancel_reason: reason } });
      if (lead.opted_out) { await cancel('Client asked to stop'); continue; }
      // Growth touches (cart, occasion, referral) are not tied to the lead's stage or waiting period.
      const growth = GROWTH_STAGES.includes(touch.stage);
      if (growth) {
        const invalid = await this.growth.stillValid(touch);
        if (invalid) { await cancel(invalid); continue; }
      } else {
        if (lead.stage !== touch.stage) { await cancel('The stage changed'); continue; }
        const anchor = await this.anchor(lead.id);
        if (!anchor || !touch.anchor_at || anchor.getTime() !== touch.anchor_at.getTime() || !this.waitingOnClient(lead, anchor)) {
          await cancel('The client replied or a newer message was sent');
          continue;
        }
      }
      const zone = safeZone(lead.timezone, lead.country);
      const start = settings.send_window_start ?? '10:00';
      const end = settings.send_window_end ?? '21:00';
      if (!inWindow(new Date(), zone, start, end)) {
        await this.prisma.followup.update({ where: { id: touch.id }, data: { scheduled_at: intoWindow(new Date(), zone, start, end) } });
        continue;
      }
      if (touch.template_key === 'auto_approve') {
        // 48 hours of silence after 3 reminders counts as approved (policy). Never by hand.
        const claimedApprove = await this.prisma.followup.updateMany({ where: { id: touch.id, sent_at: null, cancelled_at: null }, data: { sent_at: new Date() } });
        if (claimedApprove.count && !(await this.production.autoApprove(lead.id))) await cancel('Nothing was waiting for approval');
        continue;
      }
      if (!growth && lead.stage === LeadStage.IN_PRODUCTION && !(await this.production.awaiting(lead.id))) { await cancel('The preview was answered'); continue; }
      const values = { ...(await this.values(lead, settings)), ...(growth ? await this.growth.touchValues(touch, settings) : {}) };
      const key = touch.template_key === 'referral' && !values.ref_discount ? 'referral_plain' : touch.template_key;
      const text = touchText(key, lead.language, values);
      if (!text) { await cancel('Nothing to say for this touch'); continue; }
      const manual = this.manualReason(lead, settings);
      if (manual) {
        await this.prisma.followup.update({ where: { id: touch.id }, data: { mode: FollowupMode.MANUAL_TASK, text, cancel_reason: manual } });
        this.realtime.leadChanged(lead.id);
        continue;
      }
      // Claim it first so a touch is never sent twice.
      const claimed = await this.prisma.followup.updateMany({ where: { id: touch.id, sent_at: null, cancelled_at: null }, data: { sent_at: new Date(), text } });
      if (!claimed.count) continue;
      try {
        const message = await this.bot.sendSystemMessage(lead.id, text);
        await this.prisma.followup.update({ where: { id: touch.id }, data: { message_id: message.id } });
        await this.audit.record({ actorId: null, action: 'followup.sent', entityType: 'lead', entityId: lead.id, details: { touch: touch.touch_no, key: touch.template_key, stage: touch.stage } });
        if (CLOSING.includes(touch.template_key)) await this.closeLead(lead.id, lead.stage, null);
      } catch (error) {
        this.logger.warn(`Follow-up not sent: ${error instanceof Error ? error.message : 'unknown'}`);
        await this.prisma.followup.update({ where: { id: touch.id }, data: { sent_at: null, cancelled_at: new Date(), cancel_reason: 'Sending failed' } });
      }
    }
  }

  /** After the last touch: Lost with a saved reason. */
  private async closeLead(leadId: string, stage: LeadStage, actorId: string | null) {
    const error = await this.bot.moveStage(leadId, stage, LeadStage.LOST, { reason: 'No reply after follow-ups' }, actorId);
    if (error) this.logger.warn(`Follow-ups ended but the lead was not closed: ${error}`);
    await this.prisma.followup.updateMany({ where: { lead_id: leadId, sent_at: null, cancelled_at: null }, data: { cancelled_at: new Date(), cancel_reason: 'Lead closed' } });
  }

  /** Runs for every client message: follow-ups stop the moment the client replies. */
  async onClientMessage(leadId: string, messageId: string) {
    // A reply stops the waiting-period touches. Occasion and referral messages are about other dates, so they stay.
    await this.prisma.followup.updateMany({
      where: { lead_id: leadId, sent_at: null, cancelled_at: null, stage: { notIn: ['OCCASION', 'REFERRAL'] } },
      data: { cancelled_at: new Date(), cancel_reason: 'The client replied' },
    });
    const message = await this.prisma.leadMessage.findUnique({ where: { id: messageId }, select: { text: true } });
    await this.growth.onClientText(leadId, message?.text).catch((error: unknown) => this.logger.warn(`Referral check failed: ${error instanceof Error ? error.message : 'unknown'}`));
    // A stop request turns follow-ups off even when the bot is switched off.
    // Writing anything else after a stop request means the client is back.
    const stop = checkHardRules(message?.text ?? '')?.type === 'stop';
    await this.prisma.lead.update({ where: { id: leadId }, data: { opted_out: stop } });
  }

  private sellerScope(sellerId: string | null) {
    return sellerId ? { lead: { OR: [{ assigned_seller_id: sellerId }, { assigned_seller_id: null }] } } : {};
  }

  private readonly listInclude = { lead: { select: { id: true, name: true, handle: true, channel: true, stage: true, timezone: true, country: true, followups_paused: true } } };

  async manualTasks(sellerId: string | null = null) {
    const rows = await this.prisma.followup.findMany({
      where: {
        ...this.sellerScope(sellerId), mode: FollowupMode.MANUAL_TASK, sent_at: null, cancelled_at: null },
      orderBy: { scheduled_at: 'asc' },
      take: 200,
      include: this.listInclude,
    });
    return rows.map((row) => this.view(row));
  }

  async scheduled(sellerId: string | null = null) {
    const rows = await this.prisma.followup.findMany({
      where: {
        ...this.sellerScope(sellerId), mode: FollowupMode.AUTO, sent_at: null, cancelled_at: null },
      orderBy: { scheduled_at: 'asc' },
      take: 200,
      include: this.listInclude,
    });
    return rows.map((row) => this.view(row));
  }

  async recent(sellerId: string | null = null) {
    const rows = await this.prisma.followup.findMany({
      where: {
        ...this.sellerScope(sellerId), OR: [{ sent_at: { gt: new Date(Date.now() - 14 * 24 * 3_600_000) } }, { cancelled_at: { gt: new Date(Date.now() - 3 * 24 * 3_600_000) } }] },
      orderBy: { created_at: 'desc' },
      take: 200,
      include: this.listInclude,
    });
    return rows.map((row) => this.view(row));
  }

  async forLead(leadId: string) {
    const [rows, lead] = await Promise.all([
      this.prisma.followup.findMany({ where: { lead_id: leadId }, orderBy: [{ created_at: 'desc' }, { touch_no: 'asc' }], take: 30 }),
      this.prisma.lead.findUnique({ where: { id: leadId }, select: { followups_paused: true, opted_out: true } }),
    ]);
    return { paused: lead?.followups_paused ?? false, opted_out: lead?.opted_out ?? false, touches: rows.map((row) => this.view(row)) };
  }

  private view<T extends { template_key: string; sent_at: Date | null; cancelled_at: Date | null; mode: FollowupMode }>(row: T) {
    const status = row.cancelled_at ? 'cancelled' : row.sent_at ? 'sent' : row.mode === FollowupMode.MANUAL_TASK ? 'manual' : 'scheduled';
    return { ...row, label: TOUCH_LABEL[row.template_key] ?? row.template_key, status };
  }

  async leadIdOf(id: string) {
    const row = await this.prisma.followup.findUnique({ where: { id }, select: { lead_id: true } });
    if (!row) throw new NotFoundException('Follow-up not found.');
    return row.lead_id;
  }

  /** The seller sent a manual task by hand. */
  async markDone(id: string, actorId: string) {
    const row = await this.prisma.followup.findUnique({ where: { id }, include: { lead: true } });
    if (!row || row.sent_at || row.cancelled_at) throw new ConflictException('This task is already done or cancelled.');
    await this.prisma.followup.update({ where: { id }, data: { sent_at: new Date(), done_by: actorId } });
    await this.audit.record({ actorId, action: 'followup.done_by_hand', entityType: 'lead', entityId: row.lead_id, details: { key: row.template_key } });
    if (CLOSING.includes(row.template_key) && row.lead.stage === row.stage) await this.closeLead(row.lead_id, row.lead.stage, actorId);
    this.realtime.leadChanged(row.lead_id);
  }

  async cancel(id: string, actorId: string) {
    const row = await this.prisma.followup.findUnique({ where: { id } });
    if (!row || row.sent_at || row.cancelled_at) throw new ConflictException('This touch is already sent or cancelled.');
    await this.prisma.followup.update({ where: { id }, data: { cancelled_at: new Date(), cancel_reason: 'Cancelled by staff' } });
    await this.audit.record({ actorId, action: 'followup.cancelled', entityType: 'lead', entityId: row.lead_id, details: { key: row.template_key } });
    this.realtime.leadChanged(row.lead_id);
  }

  async pause(leadId: string, paused: boolean, actorId: string) {
    await this.prisma.lead.update({ where: { id: leadId }, data: { followups_paused: paused } });
    await this.audit.record({ actorId, action: paused ? 'followup.paused' : 'followup.resumed', entityType: 'lead', entityId: leadId });
    this.realtime.leadChanged(leadId);
    return this.forLead(leadId);
  }
}
