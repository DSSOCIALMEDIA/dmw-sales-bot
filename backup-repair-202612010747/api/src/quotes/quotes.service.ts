import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { LeadStage, MessageDirection, PaymentMethod, PaymentStatus, Prisma, Role } from '@prisma/client';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { isSimilar, proofHash } from './proof-hash';
import type { BotSettingsData, PoliciesData, RateCardData } from '../admin-settings/settings.schemas';
import { AuditService } from '../audit/audit.service';
import { GrowthService } from '../growth/growth.service';
import { AiService, PaymentReading } from '../bot/ai.service';
import { botText, isAgreement } from '../bot/bot-rules';
import { BotService, portalLink } from '../bot/bot.service';
import { RealtimeGateway } from '../channels/realtime.gateway';
import { WhatsAppAdapter } from '../channels/whatsapp.adapter';
import { PrismaService } from '../prisma/prisma.service';
import { Background, calculateQuote, currencyFor, formatMoney, Framing, QuoteError, QuoteInput, QuoteResult, Tier } from './quote-math';
import { ShopifyError, ShopifyService } from './shopify.service';
import { ProductionService } from '../production/production.service';

export interface SendQuoteInput extends QuoteInput {
  summary: string;
  size_format: string;
  delivery_date: string;
}

export interface ProofInput {
  method: PaymentMethod;
  amount: number | null;
  reference: string | null;
  paid_on: string | null;
}

export interface PaymentCheck {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
}

const OPEN_QUOTE = ['SENT', 'AGREED'];
const DEFAULT_INSTRUCTIONS =
  'Bank transfer or Easypaisa: ask the team for the account details in this chat, then send the payment screenshot here.';
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/** Pure rule, unit tested: the checks shown as green or red rows on the verify screen (PDF section 10). */
export function paymentChecks(
  payment: { amount: number | null; currency: string | null; paid_on: string | null; reference: string | null },
  expected: { amount: number; currency: string },
  today: string,
  duplicates: { screenshot: boolean; reference: boolean; similar?: boolean },
): PaymentCheck[] {
  const tolerance = Math.max(1, expected.amount * 0.005);
  const amountOk = payment.amount !== null && Math.abs(payment.amount - expected.amount) <= tolerance && (!payment.currency || payment.currency === expected.currency);
  const checks: PaymentCheck[] = [
    {
      key: 'amount',
      label: 'Amount matches',
      ok: amountOk,
      detail: payment.amount === null ? 'No amount given' : `${payment.currency ?? expected.currency} ${payment.amount} (expected ${expected.currency} ${expected.amount})`,
    },
    { key: 'date', label: 'Paid today', ok: payment.paid_on === today, detail: payment.paid_on ?? 'No date given' },
    { key: 'reference', label: 'Reference present', ok: Boolean(payment.reference?.trim()), detail: payment.reference?.trim() || 'No reference given' },
    { key: 'screenshot', label: 'New screenshot', ok: !duplicates.screenshot, detail: duplicates.screenshot ? 'This exact image was sent before' : 'Not seen before' },
    { key: 'duplicate_reference', label: 'New reference', ok: !duplicates.reference, detail: duplicates.reference ? 'This reference was used before' : 'Not used before' },
  ];
  // A hint only (PROOF_SIMILARITY=on). Two real receipts from one bank app can look alike, so a person decides.
  if (duplicates.similar !== undefined) {
    checks.push({ key: 'similar_screenshot', label: 'Not like an older screenshot', ok: !duplicates.similar, detail: duplicates.similar ? 'Looks like a screenshot from another order (hint, please compare)' : 'No close match' });
  }
  return checks;
}

/** Today's date in a time zone, as YYYY-MM-DD. */
export function localDate(timeZone: string | null | undefined, at = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  }
}

@Injectable()
export class QuotesService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(QuotesService.name);
  private poller?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly bot: BotService,
    private readonly shopify: ShopifyService,
    private readonly ai: AiService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeGateway,
    private readonly whatsapp: WhatsAppAdapter,
    private readonly production: ProductionService,
    private readonly growth: GrowthService,
  ) {}

  onApplicationBootstrap() {
    // Works without a public webhook address: ask Shopify every 2 minutes about open payment links.
    this.poller = setInterval(() => void this.pollShopify().catch(() => undefined), 120_000);
  }

  onModuleDestroy() {
    clearInterval(this.poller);
  }

  private async settings() {
    const [card, policy, bot] = await Promise.all([
      this.prisma.rateCard.findFirst({ orderBy: { version: 'desc' } }),
      this.prisma.policy.findFirst({ orderBy: { version: 'desc' } }),
      this.prisma.botSettings.findUnique({ where: { id: 1 } }),
    ]);
    if (!card) throw new BadRequestException('Publish a rate card first.');
    return {
      card: card.data as unknown as RateCardData,
      policy: policy ? { version: policy.version, data: policy.data as unknown as PoliciesData } : null,
      limits: (bot?.data ?? {}) as Partial<BotSettingsData> & { payment_instructions?: string },
    };
  }

  private upfrontOptions(limits: Partial<BotSettingsData>, currency: string, total: number) {
    const normal = limits.upfront_default_percent ?? 100;
    const above = limits.split_payment_above?.[currency];
    const split = limits.split_payment_percent ?? 50;
    return above !== undefined && total > above && split !== normal ? [normal, split] : [normal];
  }

  /** Values the quote builder starts with, from the brief and the design report. */
  async builder(leadId: string) {
    const lead = await this.prisma.lead.findUnique({
      where: { id: leadId },
      include: { brief: { include: { design_reports: { orderBy: { created_at: 'asc' } } } }, partner: true },
    });
    if (!lead) throw new NotFoundException('Lead not found.');
    const { card, limits, policy } = await this.settings();
    const brief = lead.brief;
    const reading = (brief?.design_reports.find((report) => !report.error)?.report_json ?? {}) as {
      framing?: Framing; background?: Background; subject_count?: number; suggested_tier?: Tier;
    };
    const wanted = (brief?.art_type ?? '').toLowerCase();
    const type = card.art_types.find((item) => item.key === wanted || item.label.toLowerCase() === wanted) ?? card.art_types.find((item) => wanted.includes(item.label.toLowerCase())) ?? card.art_types[0];
    const tier = (['basic', 'standard', 'premium'].includes(brief?.budget_tier ?? '') ? brief?.budget_tier : reading.suggested_tier ?? 'standard') as Tier;
    const partnerPercent = lead.partner?.is_active ? Number(lead.partner.affiliate_percent ?? card.partner_affiliate_percent) : 0;
    const input: QuoteInput = {
      art_type: type.key,
      tier,
      currency: currencyFor(card, lead.country),
      framing: reading.framing ?? 'headshot',
      extra_characters: Math.max(0, (reading.subject_count ?? 1) - 1),
      background: reading.background ?? 'none',
      source_file: false,
      commercial_percent: brief?.commercial_use ? card.commercial_license_percent.min : 0,
      rush_percent: 0,
      partner_percent: partnerPercent,
      referral_percent: 0,
      upfront_percent: limits.upfront_default_percent ?? 100,
    };
    // Phase 9: a referred friend's discount, or the referrer's earned reward.
    const referral = await this.growth.quoteOffer(leadId);
    if (referral) input.referral_percent = referral.percent;
    const delivery = new Date(Date.now() + (type.production_days + 1) * 86_400_000);
    const shopify = await this.shopify.config();
    return {
      input,
      summary: [brief?.art_type || type.label, brief?.style, brief?.recipient ? `for ${brief.recipient}` : brief?.purpose].filter(Boolean).join(', '),
      size_format: 'Digital file, high resolution (PNG and JPG)',
      delivery_date: delivery.toISOString().slice(0, 10),
      client_deadline: brief?.deadline?.toISOString().slice(0, 10) ?? null,
      art_types: card.art_types.map(({ key, label, production_days }) => ({ key, label, production_days })),
      currencies: card.currencies,
      framing: card.framing,
      background_percent: card.background_percent,
      commercial_range: card.commercial_license_percent,
      rush_range: card.rush_percent,
      partner: lead.partner ? { name: lead.partner.name, percent: partnerPercent } : null,
      referral,
      policy_version: policy?.version ?? 0,
      shopify_ready: this.shopify.isReady(shopify),
      design_cleared: (await this.bot.facts(leadId)).designCleared,
      stage: lead.stage,
    };
  }

  /** The live total in the builder. Same math as the sent quote. */
  async preview(input: QuoteInput, role: Role) {
    const { card, limits } = await this.settings();
    let result: QuoteResult;
    try {
      result = calculateQuote(card, { ...input, upfront_percent: 100 });
    } catch (error) {
      if (error instanceof QuoteError) throw new BadRequestException(error.message);
      throw error;
    }
    const options = this.upfrontOptions(limits, result.currency, result.total);
    const upfront = options.includes(input.upfront_percent) && (input.upfront_percent === options[0] || role === Role.SUPER_ADMIN) ? input.upfront_percent : options[0];
    result = calculateQuote(card, { ...input, upfront_percent: upfront });
    const limit = limits.max_bot_total?.[result.currency];
    const warnings: string[] = [];
    if (limit !== undefined && result.total > limit) warnings.push(`Above the bot limit of ${formatMoney(limit, result.currency)}. Only a person may send this quote.`);
    if (options.length > 1 && role !== Role.SUPER_ADMIN) warnings.push('Split payment is possible on this total. Only the super admin can switch it on.');
    return { ...result, upfront_options: role === Role.SUPER_ADMIN ? options : [options[0]], warnings, total_text: formatMoney(result.total, result.currency), upfront_text: formatMoney(result.upfront_amount, result.currency) };
  }

  async list(leadId: string) {
    return this.prisma.quote.findMany({
      where: { lead_id: leadId },
      orderBy: { created_at: 'desc' },
      take: 20,
      include: { payments: { orderBy: { created_at: 'desc' } }, order: true },
    });
  }

  /** Builds, prices and sends a quote. Moves the lead to Quoted through the state machine. */
  /** Phase 10: actor id is null when a campaign sends the quote by itself. */
  async send(leadId: string, input: SendQuoteInput, actor: { id: string | null; role: Role }) {
    const lead = await this.prisma.lead.findUnique({ where: { id: leadId }, include: { brief: true } });
    if (!lead) throw new NotFoundException('Lead not found.');
    const allowed: LeadStage[] = [LeadStage.ANALYSING, LeadStage.QUOTED, LeadStage.AWAITING_PAYMENT];
    if (!allowed.includes(lead.stage)) throw new BadRequestException('A quote can be sent in the Design check, Quoted or Awaiting payment stage.');
    if (!(await this.bot.facts(leadId)).designCleared) throw new BadRequestException('The design check must be clear first.');
    const paid = await this.prisma.payment.count({ where: { quote: { lead_id: leadId }, status: PaymentStatus.VERIFIED } });
    if (paid) throw new ConflictException('This lead already has a verified payment.');

    const priced = await this.preview(input, actor.role);
    const delivery = new Date(`${input.delivery_date}T12:00:00Z`);
    if (Number.isNaN(delivery.getTime()) || delivery.getTime() < Date.now()) throw new BadRequestException('Choose a delivery date in the future.');
    const { card, policy } = await this.settings();
    const revisions = policy?.data.items.find((item) => item.key === 'revisions')?.body ?? null;
    const quoteId = randomUUID();
    const token = randomBytes(24).toString('base64url');
    const validUntil = new Date(Date.now() + card.quote_valid_hours * 3_600_000);
    const summary = input.summary.trim() || `${priced.art_label}, ${input.tier}`;

    // The payment link is made before anything is saved, so a Shopify problem changes nothing.
    let draft: { id: string; invoiceUrl: string } | null = null;
    const shop = await this.shopify.config();
    if (this.shopify.isReady(shop)) {
      try {
        draft = await this.shopify.createDraftOrder({
          quoteId,
          title: `Custom artwork: ${summary}${priced.upfront_percent < 100 ? ` (first payment ${priced.upfront_percent}%)` : ''}`,
          amount: priced.upfront_amount,
          currency: priced.currency,
          email: lead.email,
          note: `DMW Sales Bot quote ${quoteId}`,
        });
      } catch (error) {
        throw new BadGatewayException(error instanceof ShopifyError ? error.message : 'Shopify could not make the payment link.');
      }
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.quote.updateMany({ where: { lead_id: leadId, status: { in: OPEN_QUOTE } }, data: { status: 'CANCELLED', cancelled_at: new Date() } });
      await tx.quote.create({
        data: {
          id: quoteId,
          lead_id: leadId,
          line_items_json: priced.lines as unknown as Prisma.InputJsonValue,
          total: priced.total,
          currency: priced.currency,
          upfront_percent: priced.upfront_percent,
          upfront_amount: priced.upfront_amount,
          valid_until: validUntil,
          policy_version: policy?.version ?? 0,
          public_token: token,
          status: 'SENT',
          summary,
          size_format: input.size_format.trim() || null,
          delivery_date: delivery,
          revisions,
          license: input.commercial_percent > 0 ? 'commercial' : 'personal',
          inputs_json: { ...input, upfront_percent: priced.upfront_percent } as unknown as Prisma.InputJsonValue,
          shopify_draft_order_id: draft?.id,
          invoice_url: draft?.invoiceUrl,
          created_by: actor.id,
        },
      });
      // Whoever sends the quote takes care of the lead from here, unless someone already does.
      if (!lead.assigned_seller_id && actor.id) await tx.lead.update({ where: { id: leadId }, data: { assigned_seller_id: actor.id } });
      // The seller has done the qualified task.
      await tx.handover.updateMany({ where: { lead_id: leadId, kind: 'qualified', closed_at: null }, data: { closed_at: new Date(), ...(actor.id ? { assigned_to: actor.id } : {}) } });
      await this.audit.record(
        { actorId: actor.id, action: 'quote.sent', entityType: 'lead', entityId: leadId, details: { quote: quoteId, total: priced.total, currency: priced.currency, shopify: Boolean(draft), auto: !actor.id } },
        tx,
      );
    });

    if (lead.stage !== LeadStage.QUOTED) {
      const error = await this.bot.moveStage(leadId, lead.stage, LeadStage.QUOTED, {}, actor.id);
      if (error) this.logger.warn(`Quote sent but stage not moved: ${error}`);
    }
    await this.bot.sendSystemMessage(
      leadId,
      botText('quote_sent', lead.language, {
        summary,
        total: priced.total_text,
        upfront: priced.upfront_text,
        date: delivery.toISOString().slice(0, 10),
        valid: `${validUntil.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
        link: portalLink(token),
      }),
    );
    this.realtime.leadChanged(leadId);
    return this.list(leadId);
  }

  async cancel(quoteId: string, actorId: string) {
    const quote = await this.prisma.quote.findUnique({ where: { id: quoteId } });
    if (!quote || !OPEN_QUOTE.includes(quote.status)) throw new NotFoundException('Open quote not found.');
    await this.prisma.quote.update({ where: { id: quoteId }, data: { status: 'CANCELLED', cancelled_at: new Date() } });
    await this.audit.record({ actorId, action: 'quote.cancelled', entityType: 'lead', entityId: quote.lead_id, details: { quote: quoteId } });
    this.realtime.leadChanged(quote.lead_id);
  }

  private expired(quote: { valid_until: Date; status: string }) {
    return quote.status === 'SENT' && quote.valid_until.getTime() < Date.now();
  }

  /** The client accepts the terms on the quote page or by replying AGREE. */
  async agree(quoteId: string, via: 'portal' | 'chat' | 'staff', actorId: string | null = null) {
    const quote = await this.prisma.quote.findUnique({ where: { id: quoteId }, include: { lead: true } });
    if (!quote) throw new NotFoundException('Quote not found.');
    if (quote.status === 'AGREED' || quote.status === 'PAID') return quote;
    if (quote.status !== 'SENT') throw new ConflictException('This quote is no longer open. Ask the team for a new quote.');
    if (this.expired(quote)) throw new ConflictException('This quote has expired. The team will send a new one.');
    const updated = await this.prisma.quote.updateMany({ where: { id: quoteId, status: 'SENT' }, data: { status: 'AGREED', agreed_at: new Date(), agreed_via: via } });
    if (!updated.count) return quote;
    await this.audit.record({ actorId, action: 'quote.agreed', entityType: 'lead', entityId: quote.lead_id, details: { quote: quoteId, via, policy_version: quote.policy_version } });
    if (quote.lead.stage === LeadStage.QUOTED) {
      const error = await this.bot.moveStage(quote.lead_id, LeadStage.QUOTED, LeadStage.AWAITING_PAYMENT, {}, actorId);
      if (error) this.logger.warn(`Agreed but stage not moved: ${error}`);
    }
    await this.bot.sendSystemMessage(
      quote.lead_id,
      botText('agreed_pay', quote.lead.language, {
        upfront: formatMoney(Number(quote.upfront_amount), quote.currency),
        link: quote.invoice_url ?? portalLink(quote.public_token ?? ''),
      }),
    );
    this.realtime.leadChanged(quote.lead_id);
    return this.prisma.quote.findUniqueOrThrow({ where: { id: quoteId } });
  }

  /**
   * Runs before the bot for every client message. Handles AGREE and payment screenshots,
   * even when the bot is paused or switched off. Returns true when the message is handled.
   */
  async handleClientMessage(leadId: string, messageId: string) {
    const [lead, message] = await Promise.all([
      this.prisma.lead.findUnique({ where: { id: leadId } }),
      this.prisma.leadMessage.findUnique({ where: { id: messageId } }),
    ]);
    if (!lead || !message || message.direction !== MessageDirection.IN) return false;
    const quote = await this.bot.activeQuote(leadId);
    if (!quote) return false;
    if (lead.stage === LeadStage.QUOTED && quote.status === 'SENT' && isAgreement(message.text ?? '')) {
      if (this.expired(quote)) {
        await this.bot.sendSystemMessage(leadId, botText('quote_expired', lead.language));
        await this.bot.handover(lead as never, 'general', 'The quote expired before the client agreed. Please send a new quote.').catch(() => undefined);
        return true;
      }
      await this.agree(quote.id, 'chat');
      return true;
    }
    const images = (message.attachments as { kind?: string; file_id?: string; media_id?: string; mime_type?: string }[]).filter(
      (file) => file.kind === 'image' || (file.mime_type ?? '').startsWith('image/'),
    );
    const balanceDue = quote.status === 'PAID' && lead.stage === LeadStage.QC && (await this.production.portalView(quote.id))?.balance;
    if (((lead.stage === LeadStage.AWAITING_PAYMENT && quote.status === 'AGREED') || balanceDue) && images.length) {
      const image = await this.loadImage(leadId, images[0]);
      await this.recordProof(quote.id, image, { method: PaymentMethod.OTHER, amount: null, reference: null, paid_on: null }, 'chat');
      await this.bot.sendSystemMessage(leadId, botText('proof_received', lead.language));
      return true;
    }
    return false;
  }

  private async loadImage(leadId: string, file: { file_id?: string; media_id?: string }) {
    if (file.file_id) {
      const row = await this.prisma.leadFile.findFirst({ where: { id: file.file_id, lead_id: leadId } });
      if (!row) throw new NotFoundException('File not found.');
      return { id: row.id, mime_type: row.mime_type, data: Buffer.from(row.data), stored: true };
    }
    const media = await this.whatsapp.downloadMedia(file.media_id ?? '');
    return { id: null, mime_type: media.mime_type.split(';')[0].trim(), data: media.data, stored: false };
  }

  /** Saves a payment screenshot as Pending and runs the checks. Only a person can verify it. */
  async recordProof(
    quoteId: string,
    image: { id: string | null; mime_type: string; data: Buffer; stored: boolean; filename?: string },
    input: ProofInput,
    via: 'chat' | 'portal',
  ) {
    const quote = await this.prisma.quote.findUnique({ where: { id: quoteId }, include: { lead: true, payments: true } });
    if (!quote) throw new NotFoundException('Quote not found.');
    // Before booking the client pays the upfront amount. After booking, what is left (50/50 orders).
    const verified = quote.payments.filter((p) => p.status === PaymentStatus.VERIFIED).reduce((sum, p) => sum + Number(p.amount), 0);
    const expectedAmount = quote.status === 'PAID' ? Math.max(0, Math.round((Number(quote.total) - verified) * 100) / 100) : Number(quote.upfront_amount);
    if (quote.status === 'PAID' && expectedAmount <= 0) throw new ConflictException('This order is fully paid.');
    if (!IMAGE_TYPES.includes(image.mime_type)) throw new BadRequestException('Please upload a JPG, PNG or WebP screenshot.');
    const hash = createHash('sha256').update(image.data).digest('hex');
    // Always saved, so the history is there when the hint is switched on. A bad image must never block a payment.
    const phash = await proofHash(image.data).catch(() => null);

    // The AI reads the screenshot only to help the person checking it.
    let reading: PaymentReading | null = null;
    const ai = await this.ai.config();
    if (this.ai.hasKey(ai)) {
      try {
        reading = await this.ai.readPaymentProof({ mime_type: image.mime_type, data: image.data });
      } catch (error) {
        this.logger.warn(`Payment screenshot not read: ${error instanceof Error ? error.message : 'unknown'}`);
      }
    }
    const amount = input.amount ?? reading?.amount ?? null;
    const reference = input.reference?.trim() || reading?.reference || null;
    const paidOn = input.paid_on || reading?.date || null;
    const currency = reading?.currency ?? quote.currency;
    const [sameImage, sameReference] = await Promise.all([
      this.prisma.payment.count({ where: { proof_hash: hash } }),
      reference ? this.prisma.payment.count({ where: { reference: { equals: reference, mode: 'insensitive' } } }) : Promise.resolve(0),
    ]);
    const similar = phash && process.env.PROOF_SIMILARITY === 'on' ? await this.similarScreenshot(quoteId, phash) : undefined;
    const checks = paymentChecks(
      { amount, currency, paid_on: paidOn, reference },
      { amount: expectedAmount, currency: quote.currency },
      localDate(quote.lead.timezone),
      { screenshot: sameImage > 0, reference: sameReference > 0, similar },
    );
    if (reading && !reading.looks_like_payment) {
      checks.push({ key: 'looks_like_payment', label: 'Looks like a payment', ok: false, detail: 'The AI could not see a payment in this image' });
    }

    const fileId = image.stored && image.id ? image.id : randomUUID();
    const payment = await this.prisma.$transaction(async (tx) => {
      if (!image.stored) {
        await tx.leadFile.create({
          data: { id: fileId, lead_id: quote.lead_id, filename: image.filename ?? 'payment-proof', mime_type: image.mime_type, size: image.data.length, data: new Uint8Array(image.data) },
        });
      }
      const row = await tx.payment.create({
        data: {
          quote_id: quoteId,
          method: input.method,
          amount: amount ?? 0,
          currency,
          reference,
          paid_on: paidOn ? new Date(`${paidOn}T00:00:00Z`) : null,
          proof_file_id: fileId,
          proof_url: `/api/payments/{id}/proof`,
          proof_hash: hash,
          proof_phash: phash,
          checks_json: { checks, ai: reading } as unknown as Prisma.InputJsonValue,
          submitted_via: via,
        },
      });
      await this.audit.record({ actorId: null, action: 'payment.submitted', entityType: 'lead', entityId: quote.lead_id, details: { payment: row.id, via, failed_checks: checks.filter((c) => !c.ok).map((c) => c.key) } }, tx);
      return tx.payment.update({ where: { id: row.id }, data: { proof_url: `/api/payments/${row.id}/proof` } });
    });
    this.realtime.leadChanged(quote.lead_id);
    return payment;
  }

  /** True when a screenshot on another quote looks like this one. The same quote may be sent again, so it is skipped. */
  private async similarScreenshot(quoteId: string, phash: string) {
    const older = await this.prisma.payment.findMany({
      where: { proof_phash: { not: null }, quote_id: { not: quoteId } },
      select: { proof_phash: true },
      orderBy: { created_at: 'desc' },
      take: 2000,
    });
    return older.some((row) => row.proof_phash !== null && isSimilar(phash, row.proof_phash));
  }

  async pendingPayments() {
    return this.prisma.payment.findMany({
      where: { status: PaymentStatus.PENDING },
      orderBy: { created_at: 'asc' },
      include: { quote: { include: { lead: { select: { id: true, name: true, handle: true, channel: true, stage: true } } } } },
    });
  }

  async recentQuotes(sellerId: string | null) {
    return this.prisma.quote.findMany({
      where: sellerId ? { lead: { OR: [{ assigned_seller_id: sellerId }, { assigned_seller_id: null }] } } : {},
      orderBy: { created_at: 'desc' },
      take: 100,
      include: {
        lead: { select: { id: true, name: true, handle: true, channel: true, stage: true } },
        payments: { select: { id: true, status: true, amount: true, method: true } },
      },
    });
  }

  async proof(paymentId: string) {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId }, include: { quote: { select: { lead_id: true } } } });
    if (!payment?.proof_file_id) throw new NotFoundException('No screenshot.');
    const file = await this.prisma.leadFile.findUnique({ where: { id: payment.proof_file_id } });
    if (!file) throw new NotFoundException('No screenshot.');
    return { lead_id: payment.quote.lead_id, mime_type: file.mime_type, data: Buffer.from(file.data) };
  }

  /** Super admin or finance only (golden rule 5). */
  async verify(paymentId: string, actorId: string) {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId }, include: { quote: true } });
    if (!payment) throw new NotFoundException('Payment not found.');
    if (payment.status !== PaymentStatus.PENDING) throw new ConflictException('This payment is already checked.');
    if (payment.quote.status === 'CANCELLED') throw new ConflictException('This quote was cancelled. Send a new quote first.');
    await this.prisma.$transaction(async (tx) => {
      await tx.payment.update({ where: { id: paymentId }, data: { status: PaymentStatus.VERIFIED, verified_by: actorId, verified_at: new Date() } });
      await this.audit.record({ actorId, action: 'payment.verified', entityType: 'lead', entityId: payment.quote.lead_id, details: { payment: paymentId, amount: Number(payment.amount) } }, tx);
    });
    await this.bookIfPaid(payment.quote_id, actorId);
    await this.production.onPaymentVerified(payment.quote_id);
    this.realtime.leadChanged(payment.quote.lead_id);
  }

  async reject(paymentId: string, reason: string, actorId: string) {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId }, include: { quote: { include: { lead: true } } } });
    if (!payment) throw new NotFoundException('Payment not found.');
    if (payment.status !== PaymentStatus.PENDING) throw new ConflictException('This payment is already checked.');
    await this.prisma.$transaction(async (tx) => {
      await tx.payment.update({ where: { id: paymentId }, data: { status: PaymentStatus.REJECTED, verified_by: actorId, verified_at: new Date(), reject_reason: reason } });
      await this.audit.record({ actorId, action: 'payment.rejected', entityType: 'lead', entityId: payment.quote.lead_id, details: { payment: paymentId, reason } }, tx);
    });
    await this.bot.sendSystemMessage(payment.quote.lead_id, botText('payment_rejected', payment.quote.lead.language, { reason }));
    this.realtime.leadChanged(payment.quote.lead_id);
  }

  /** When verified money covers the upfront amount: Booked, brief locked, order created. */
  private async bookIfPaid(quoteId: string, actorId: string | null) {
    const quote = await this.prisma.quote.findUnique({
      where: { id: quoteId },
      include: { payments: { where: { status: PaymentStatus.VERIFIED } }, lead: { include: { partner: true } }, order: true },
    });
    if (!quote || quote.order) return;
    const received = quote.payments.reduce((sum, payment) => sum + Number(payment.amount), 0);
    if (received + 0.009 < Number(quote.upfront_amount)) return;
    const lead = quote.lead;
    const commissionPercent = lead.partner?.is_active && lead.partner.commission_percent ? Number(lead.partner.commission_percent) : 0;
    await this.prisma.$transaction(async (tx) => {
      await tx.quote.update({ where: { id: quoteId }, data: { status: 'PAID', agreed_at: quote.agreed_at ?? new Date() } });
      await tx.brief.updateMany({ where: { lead_id: lead.id, locked_at: null }, data: { locked_at: new Date() } });
      await tx.order.create({
        data: {
          lead_id: lead.id,
          quote_id: quoteId,
          partner_id: commissionPercent ? lead.partner_id : null,
          partner_commission: commissionPercent ? Math.round(Number(quote.total) * commissionPercent) / 100 : null,
        },
      });
      await this.audit.record({ actorId, action: 'order.booked', entityType: 'lead', entityId: lead.id, details: { quote: quoteId, received } }, tx);
    });
    let stage = lead.stage;
    if (stage === LeadStage.QUOTED) {
      // Paid through the link without pressing I agree: paying accepts the quote.
      await this.bot.moveStage(lead.id, LeadStage.QUOTED, LeadStage.AWAITING_PAYMENT, { termsAgreed: true }, actorId);
      stage = LeadStage.AWAITING_PAYMENT;
    }
    if (stage === LeadStage.AWAITING_PAYMENT) {
      const error = await this.bot.moveStage(lead.id, stage, LeadStage.BOOKED, {}, actorId);
      if (error) this.logger.warn(`Paid but not booked: ${error}`);
    }
    await this.bot.sendSystemMessage(lead.id, botText('booked', lead.language, { date: quote.delivery_date?.toISOString().slice(0, 10) ?? 'as agreed' }));
    // Phase 9: the friend's referral is now a sale; the referrer gets a reward. A used reward is marked.
    const referralPercent = Number((quote.inputs_json as { referral_percent?: number } | null)?.referral_percent ?? 0);
    await this.growth.onBooked(lead.id, quoteId, referralPercent).catch((error: unknown) => this.logger.warn(`Referral not updated: ${error instanceof Error ? error.message : 'unknown'}`));
  }

  /** Online payment through the Shopify invoice. Confirmed only by Shopify (golden rule 5). */
  async recordGateway(quoteId: string, orderId: string, amount: number, currency: string) {
    const quote = await this.prisma.quote.findUnique({ where: { id: quoteId } });
    if (!quote) return;
    const exists = await this.prisma.payment.findUnique({ where: { gateway_ref: orderId } });
    if (exists) return;
    await this.prisma.payment.create({
      data: {
        quote_id: quoteId,
        method: PaymentMethod.GATEWAY,
        amount,
        currency,
        gateway_ref: orderId,
        status: PaymentStatus.VERIFIED,
        verified_at: new Date(),
        submitted_via: 'shopify',
        checks_json: { checks: [{ key: 'gateway', label: 'Paid on Shopify', ok: true, detail: orderId }] },
      },
    });
    await this.prisma.order.updateMany({ where: { quote_id: quoteId }, data: { shopify_order_id: orderId } });
    await this.audit.record({ actorId: null, action: 'payment.gateway', entityType: 'lead', entityId: quote.lead_id, details: { quote: quoteId, order: orderId, amount } });
    await this.bookIfPaid(quoteId, null);
    await this.prisma.order.updateMany({ where: { quote_id: quoteId, shopify_order_id: null }, data: { shopify_order_id: orderId } });
    await this.production.onPaymentVerified(quoteId);
    this.realtime.leadChanged(quote.lead_id);
  }

  async checkShopify(quoteId: string) {
    const quote = await this.prisma.quote.findUnique({ where: { id: quoteId } });
    if (!quote?.shopify_draft_order_id) throw new BadRequestException('This quote has no Shopify payment link.');
    try {
      const status = await this.shopify.draftPayment(quote.shopify_draft_order_id);
      if (status.paid && status.orderId) await this.recordGateway(quote.id, status.orderId, status.amount ?? Number(quote.upfront_amount), status.currency ?? quote.currency);
      return { paid: status.paid };
    } catch (error) {
      throw new BadGatewayException(error instanceof Error ? error.message : 'Shopify check failed.');
    }
  }

  private async pollShopify() {
    const shop = await this.shopify.config();
    if (!this.shopify.isReady(shop)) return;
    const open = await this.prisma.quote.findMany({
      where: { status: { in: OPEN_QUOTE }, shopify_draft_order_id: { not: null }, created_at: { gt: new Date(Date.now() - 30 * 86_400_000) } },
      orderBy: { created_at: 'desc' },
      take: 20,
    });
    for (const quote of open) {
      await this.checkShopify(quote.id).catch(() => undefined);
    }
  }

  /** Shopify orders/paid webhook, after the signature is checked. */
  async onShopifyPaid(payload: { id?: number | string; admin_graphql_api_id?: string; note_attributes?: { name: string; value: string }[]; current_total_price?: string; total_price?: string; currency?: string; presentment_currency?: string }) {
    const quoteId = payload.note_attributes?.find((item) => item.name === 'dmw_quote_id')?.value;
    if (!quoteId) return;
    const orderId = payload.admin_graphql_api_id ?? String(payload.id ?? '');
    const amount = Number(payload.current_total_price ?? payload.total_price ?? 0);
    await this.recordGateway(quoteId, orderId, amount, payload.presentment_currency ?? payload.currency ?? 'USD');
  }

  /** Public quote page for the client. Shows nothing internal. */
  async portal(token: string) {
    const quote = await this.prisma.quote.findUnique({
      where: { public_token: token },
      include: { lead: { select: { stage: true, name: true, brand: { select: { name: true } } } }, payments: { orderBy: { created_at: 'desc' }, select: { id: true, status: true, amount: true, currency: true, created_at: true, reject_reason: true, method: true } } },
    });
    if (!quote) throw new NotFoundException('This quote link is not valid.');
    const [policy, bot, ai] = await Promise.all([
      this.prisma.policy.findUnique({ where: { version: quote.policy_version } }),
      this.prisma.botSettings.findUnique({ where: { id: 1 } }),
      this.ai.config(),
    ]);
    const status = this.expired(quote) ? 'EXPIRED' : quote.status;
    const agreed = status === 'AGREED' || status === 'PAID';
    return {
      // Phase 12: the brand of this chat.
      brand: quote.lead.brand?.name || ai.brand_name,
      client_name: quote.lead.name,
      status,
      stage: quote.lead.stage,
      summary: quote.summary,
      lines: quote.line_items_json,
      total: Number(quote.total),
      currency: quote.currency,
      upfront_percent: quote.upfront_percent,
      upfront_amount: Number(quote.upfront_amount),
      valid_until: quote.valid_until,
      delivery_date: quote.delivery_date,
      size_format: quote.size_format,
      revisions: quote.revisions,
      license: quote.license,
      agreed_at: quote.agreed_at,
      policy_version: quote.policy_version,
      policies: ((policy?.data as unknown as PoliciesData | undefined)?.items ?? []).map(({ title, body }) => ({ title, body })),
      pay_online_url: agreed && status !== 'PAID' ? quote.invoice_url : null,
      payment_instructions: agreed ? ((bot?.data as { payment_instructions?: string } | undefined)?.payment_instructions?.trim() || DEFAULT_INSTRUCTIONS) : null,
      payments: quote.payments.map((payment) => ({ ...payment, amount: Number(payment.amount) })),
      production: await this.production.portalView(quote.id),
    };
  }

  async leadIdOf(quoteId: string) {
    const quote = await this.prisma.quote.findUnique({ where: { id: quoteId }, select: { lead_id: true } });
    if (!quote) throw new NotFoundException('Quote not found.');
    return quote.lead_id;
  }

  async portalQuoteId(token: string) {
    const quote = await this.prisma.quote.findUnique({ where: { public_token: token }, select: { id: true, status: true, valid_until: true } });
    if (!quote) throw new NotFoundException('This quote link is not valid.');
    return quote;
  }
}
