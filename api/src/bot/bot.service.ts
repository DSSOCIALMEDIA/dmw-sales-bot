import { readFileSync } from 'fs';
import { join } from 'path';
import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import {
  Channel,
  DeliveryState,
  LeadStage,
  MessageDirection,
  MessageSender,
  Prisma,
  PromptStatus,
  Role,
  Temperature,
  WebhookStatus,
} from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { RealtimeGateway } from '../channels/realtime.gateway';
import { CampaignsService } from '../campaigns/campaigns.service';
import { CatalogService } from '../catalog/catalog.service';
import { CodOrdersService } from '../catalog/cod-orders.service';
import { catalogPrompt, isCancel, isYes, orderText, pictureCodes } from '../catalog/order-rules';
import { ChannelRegistry } from '../channels/channel-registry.service';
import { preview } from '../common/contact';
import { DesignAnalystService, designDecision } from '../design-analyst/design-analyst.service';
import { PrismaService } from '../prisma/prisma.service';
import { AiService, BotOutput, ChatTurn } from './ai.service';
import { botText, checkHardRules, HANDOVER_RULES, HandoverKind, replyProblem, TASK_KINDS, WANTS_BOT } from './bot-rules';
import { BrandBrain, brainLanguage, brainOf, brandBlock, goodsPrompt, languageRule, toneRule, writtenPrices } from './brand-brain';
import { KnowledgeService } from './knowledge.service';
import { missingFields, scoreLead, ScoreBrief, ScoreRateType } from './scoring';
import { TransitionFacts, transitionError } from './state-machine';

const MAX_ATTEMPTS = 3;
/** After a person (Instagram app or dashboard) has chatted, the bot waits this long for them before it answers. Bot settings can change it (human_wait_minutes). */
const HUMAN_WAIT_MINUTES = 5;
const BOT_STAGES: LeadStage[] = [
  LeadStage.NEW,
  LeadStage.QUALIFYING,
  LeadStage.ANALYSING,
  LeadStage.QUOTED,
  LeadStage.AWAITING_PAYMENT,
  LeadStage.NURTURE,
];
/** Stages after the brief is complete: the bot keeps the client company but never moves the stage. */
const AFTER_BRIEF: LeadStage[] = [LeadStage.ANALYSING, LeadStage.QUOTED, LeadStage.AWAITING_PAYMENT];
const LEAD_FOR_BOT = { brief: true, partner: { select: { name: true, affiliate_percent: true } } } satisfies Prisma.LeadInclude;
type BotLead = Prisma.LeadGetPayload<{ include: typeof LEAD_FOR_BOT }>;

const PHASE_RULES = `

CURRENT SYSTEM LIMITS
- Today is {{today}}.
- Do not state any price, amount or discount. Say the team shares the exact price after the design check.
- Put every answer the client has given into "extracted". Use null for anything unknown. Never guess.
- deadline must be YYYY-MM-DD. budget_tier must be basic, standard or premium.
- Never decide that a payment, booking or stage is complete. The system decides.
- If an item in the design report has "new_this_turn": true, start the reply with its plain_reading in one short sentence and ask the client to confirm it is right.`;

const ANALYSING_RULES = `

THIS STAGE: DESIGN CHECK
- All brief answers are already known. Do not ask for them again.
- The team is checking the references and will share the exact price. Do not give or guess a price.
- Answer the client's message in 1 or 2 short sentences.
- If the client adds or changes something, say you have noted it for the team, and put the change in extracted.notes.
- Fill other extracted fields only if the client clearly changes that answer. Otherwise use null.`;

const QUOTE_RULES = `

THIS STAGE: QUOTE SENT
- The team has sent this quote: {{quote}}
- You may repeat the quote amounts exactly as written. Never change, round, discount or invent an amount.
- To accept, the client replies AGREE or presses I agree on the quote page: {{link}}
- If the client wants a change or a lower price, say the team will send an updated quote, and put the request in extracted.notes. A lower tier is a different scope, never a discount on the same work.
- Do not ask for the brief again.`;

const PAYMENT_RULES = `

THIS STAGE: WAITING FOR PAYMENT
- The client agreed to this quote: {{quote}}
- Ask the client to pay with this link, or to send the payment screenshot in this chat: {{link}}
- Never say that a payment is received, paid, confirmed or booked. The system says that when it is checked.
- Do not ask for the brief again.`;

/**
 * The public https address. On a host it comes from PUBLIC_WEB_URL. On your own computer, start-live
 * writes the tunnel address (ngrok or Cloudflare) to .tunnel-url in the project folder.
 */
let tunnelCache: { at: number; url: string | null } = { at: 0, url: null };
export function publicBaseUrl() {
  if (process.env.PUBLIC_WEB_URL) return process.env.PUBLIC_WEB_URL.trim().replace(/\/$/, '');
  if (Date.now() - tunnelCache.at > 30_000) {
    let url: string | null = null;
    for (const file of [join(process.cwd(), '..', '.tunnel-url'), join(process.cwd(), '.tunnel-url')]) {
      try {
        const text = readFileSync(file, 'utf8').trim();
        if (/^https:\/\/[a-z0-9-]+\.(trycloudflare\.com|ngrok-free\.app|ngrok-free\.dev|ngrok\.app|ngrok\.dev|ngrok\.io)$/.test(text)) {
          url = text;
          break;
        }
      } catch {
        // No tunnel running.
      }
    }
    tunnelCache = { at: Date.now(), url };
  }
  return (tunnelCache.url ?? process.env.CORS_ORIGIN?.split(',')[0] ?? 'http://localhost:4200').trim().replace(/\/$/, '');
}

/** Public page where the client reads the quote, agrees and pays. */
export function portalLink(token: string) {
  return `${publicBaseUrl()}/pay/${token}`;
}

/** Adds new client notes without repeating what is already saved. */
export function mergeNotes(existing: string | null | undefined, added: string | null | undefined): string | undefined {
  const next = added?.trim();
  if (!next) return undefined;
  if (!existing?.trim()) return next;
  if (existing.toLowerCase().includes(next.toLowerCase())) return undefined;
  return `${existing.trim()}\n${next}`.slice(-2000);
}

export interface RunOptions {
  promptVersion?: number;
}

@Injectable()
export class BotService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(BotService.name);
  private running = false;
  private again = false;
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
    private readonly knowledge: KnowledgeService,
    private readonly channels: ChannelRegistry,
    private readonly realtime: RealtimeGateway,
    private readonly audit: AuditService,
    private readonly design: DesignAnalystService,
    private readonly campaigns: CampaignsService,
    private readonly catalog: CatalogService,
    private readonly codOrders: CodOrdersService,
  ) {}

  onApplicationBootstrap() {
    this.kick();
  }

  onModuleDestroy() {
    clearTimeout(this.timer);
  }

  async enqueue(leadId: string, messageId: string) {
    const config = await this.ai.config();
    if (!this.ai.isReady(config)) return;
    await this.prisma.botJob.createMany({
      data: [{ lead_id: leadId, trigger_message_id: messageId }],
      skipDuplicates: true,
    });
    this.kick();
  }

  kick() {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    void this.drain()
      .catch((error: unknown) => this.logger.error(error instanceof Error ? error.message : 'Bot worker failed'))
      .finally(() => {
        this.running = false;
        if (this.again) {
          this.again = false;
          this.kick();
        }
      });
  }

  private async claim() {
    const rows = await this.prisma.$queryRaw<{ id: string; lead_id: string; attempts: number; outbound_message_id: string | null }[]>`
      UPDATE bot_jobs SET status = 'PROCESSING', attempts = attempts + 1, next_attempt_at = now() + interval '5 minutes'
      WHERE id = (
        SELECT j.id FROM bot_jobs j
        WHERE j.status IN ('PENDING', 'PROCESSING') AND j.next_attempt_at <= now()
          AND NOT EXISTS (
            SELECT 1 FROM bot_jobs o
            WHERE o.lead_id = j.lead_id AND o.id <> j.id AND o.status = 'PROCESSING' AND o.next_attempt_at > now()
          )
        ORDER BY j.created_at
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING id, lead_id, attempts, outbound_message_id`;
    return rows[0];
  }

  private async drain() {
    for (let job = await this.claim(); job; job = await this.claim()) {
      try {
        // Several quick messages get one answer.
        await this.prisma.botJob.updateMany({
          where: { lead_id: job.lead_id, status: WebhookStatus.PENDING, id: { not: job.id } },
          data: { status: WebhookStatus.DONE, finished_at: new Date() },
        });
        const later = await this.process(job);
        if (later instanceof Date) {
          // A person may still answer: try again later, and count this as no attempt.
          await this.prisma.botJob.update({
            where: { id: job.id },
            data: { status: WebhookStatus.PENDING, next_attempt_at: later, attempts: { decrement: 1 } },
          });
          continue;
        }
        await this.prisma.botJob.update({
          where: { id: job.id },
          data: { status: WebhookStatus.DONE, finished_at: new Date(), last_error: null },
        });
      } catch (error) {
        await this.fail(job, error);
      }
    }
    await this.scheduleNext();
  }

  private async fail(job: { id: string; lead_id: string; attempts: number }, error: unknown) {
    const message = error instanceof Error ? error.message.slice(0, 500) : 'Unknown error';
    this.logger.error(`Bot job ${job.id} failed: ${message}`);
    await this.ai.recordFailure(error);
    const finished = job.attempts >= MAX_ATTEMPTS;
    await this.prisma.botJob.update({
      where: { id: job.id },
      data: {
        status: finished ? WebhookStatus.FAILED : WebhookStatus.PENDING,
        last_error: message,
        next_attempt_at: new Date(Date.now() + 2 ** job.attempts * 1000),
      },
    });
    if (!finished) return;
    const lead = await this.prisma.lead.findUnique({ where: { id: job.lead_id }, include: LEAD_FOR_BOT });
    if (lead && !lead.bot_paused) {
      await this.handover(lead, 'bot_failed', `The bot could not answer (${message.slice(0, 200)}). Please reply to the client, and check Settings, Bot AI.`).catch(() => undefined);
    }
  }

  private async scheduleNext() {
    clearTimeout(this.timer);
    const next = await this.prisma.botJob.findFirst({
      where: { status: { in: [WebhookStatus.PENDING, WebhookStatus.PROCESSING] } },
      orderBy: { next_attempt_at: 'asc' },
      select: { next_attempt_at: true },
    });
    if (next) this.timer = setTimeout(() => this.kick(), Math.min(Math.max(next.next_attempt_at.getTime() - Date.now(), 250), 300_000));
  }

  private async process(job: { id: string; lead_id: string; outbound_message_id: string | null }, options: RunOptions = {}): Promise<Date | void> {
    if (job.outbound_message_id) return this.deliver(job.outbound_message_id);
    let lead = await this.prisma.lead.findUnique({ where: { id: job.lead_id }, include: LEAD_FOR_BOT });
    const config = await this.ai.config();
    if (!lead || !this.ai.isReady(config)) return;
    // Phase 12: the brand of this chat decides the name, language, tone and the kind of sale.
    const brain = await this.brain(lead.brand_id);
    lead.language = brainLanguage(brain, lead.language);
    if (lead.bot_paused) {
      // Waiting for a person. The bot either steps back in (the client asked for it) or says once that the team has it.
      if (!(await this.whilePaused(lead, job.id, brain.name))) return;
      lead = await this.prisma.lead.findUniqueOrThrow({ where: { id: job.lead_id }, include: LEAD_FOR_BOT });
      lead.language = brainLanguage(brain, lead.language);
    }
    if (!BOT_STAGES.includes(lead.stage)) return;
    if (!options.promptVersion) {
      const wait = await this.waitForPerson(lead.id);
      if (wait === 'person_answered') return;
      if (wait) return wait;
    }

    const messages = await this.prisma.leadMessage.findMany({ where: { lead_id: lead.id }, orderBy: { sent_at: 'asc' }, take: 200 });
    const lastOut = messages.filter((m) => m.direction === MessageDirection.OUT).at(-1);
    const fresh = messages.filter((m) => m.direction === MessageDirection.IN && (!lastOut || m.sent_at >= lastOut.sent_at));
    const text = fresh.map((m) => m.text ?? '').join('\n').trim();
    const hasGreeted = messages.some((m) => m.sender === MessageSender.BOT);
    const language = lead.language;

    const rule = checkHardRules(text);
    if (rule?.type === 'decline') {
      await this.finish(job.id, lead, botText('decline', language), hasGreeted, brain.name, { stage: LeadStage.DECLINED, lost_reason: rule.reason });
      return;
    }
    if (rule?.type === 'stop') {
      // A stop request turns follow-ups off for this client.
      await this.prisma.lead.update({ where: { id: lead.id }, data: { opted_out: true } });
      await this.prisma.followup.updateMany({ where: { lead_id: lead.id, sent_at: null, cancelled_at: null }, data: { cancelled_at: new Date(), cancel_reason: 'Client asked to stop' } });
      await this.finish(job.id, lead, botText('stop', language), hasGreeted, brain.name, { stage: LeadStage.NURTURE });
      return;
    }
    if (rule?.type === 'handover') {
      await this.handover(lead, rule.kind, rule.reason, job.id);
      return;
    }
    if (brain.sells === 'GOODS') {
      await this.processGoods(job.id, lead, messages, text, hasGreeted, brain, options);
      return;
    }

    // Design Analyst: every new reference image is read before the bot answers.
    // While waiting for payment, client images are payment proofs, handled before the bot runs.
    const newReports = lead.stage === LeadStage.AWAITING_PAYMENT ? [] : await this.design.analysePending(lead.id, language);
    const verdict = designDecision(newReports);
    if (verdict === 'decline') {
      await this.finish(job.id, lead, botText('decline', language), hasGreeted, brain.name, {
        stage: LeadStage.DECLINED,
        lost_reason: 'Reference image breaks the content policy',
      });
      return;
    }
    if (verdict === 'human') {
      await this.handover(lead, 'ip', 'A reference image may show a copyrighted character, a brand or another artist\'s work. Please review before any quote.', job.id, 'ip_review');
      return;
    }
    const newIds = new Set(newReports.map((report) => report.id));
    const reports = await this.design.list(lead.id);

    const artTypes = await this.artTypes();
    const notesBefore = lead.brief?.notes ?? null;
    const output = await this.generate(lead, messages, artTypes, text, brain.name, newIds, options);
    const brief = await this.saveExtraction(lead, output, messages);
    const replyMinutes = this.replyMinutes(messages, fresh[0]?.sent_at);
    const repeat = Boolean(lead.partner_id) || (await this.prisma.order.count({ where: { lead_id: lead.id } })) > 0;
    const riskFlag = reports.some((report) => !report.error && report.policy_flag !== 'CLEAR');
    const result = scoreLead({ brief, artTypes, replyMinutes, sourceTag: lead.source_tag, isRepeatOrPartner: repeat, riskFlag });
    await this.prisma.lead.update({
      where: { id: lead.id },
      data: { score: result.score, temperature: result.temperature as Temperature, score_breakdown: result.breakdown },
    });

    if (output.handover_reason || output.next_stage === 'Handover') {
      // The AI is unsure: the team gets a task, the client still gets an answer.
      await this.openHandover(lead, 'unsure', output.handover_reason ?? 'The bot asked for help.');
      const fallback = botText('handover', language, { hours: HANDOVER_RULES.unsure.hours });
      const reply = output.reply?.trim() && !replyProblem(output.reply, []) ? output.reply : fallback;
      await this.finish(job.id, lead, reply, hasGreeted, brain.name, {});
      return;
    }
    if (AFTER_BRIEF.includes(lead.stage)) {
      // The brief is complete. The bot keeps the client company and notes changes for the team.
      if ((lead.brief?.notes ?? null) !== notesBefore) {
        await this.audit.record({ actorId: null, action: 'brief.client_update', entityType: 'lead', entityId: lead.id, details: { notes: lead.brief?.notes } });
      }
      await this.finish(job.id, lead, output.reply, hasGreeted, brain.name, {});
      return;
    }
    if (result.qualified) {
      const readings = newReports
        .map((report) => (report.report_json as { plain_reading?: string }).plain_reading)
        .filter((reading): reading is string => Boolean(reading));
      const closing = readings.length
        ? `${readings.join(' ')} ${botText('qualified_after_reading', language)}`
        : botText('qualified', language);
      await this.finish(job.id, lead, closing, hasGreeted, brain.name, { stage: LeadStage.ANALYSING, mustHavesComplete: true });
      const updated = await this.prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, include: LEAD_FOR_BOT });
      await this.openHandover(updated, 'qualified', `Qualified lead, score ${result.score}. Please check references and send the quote.`);
      // Phase 10: a campaign with auto quote sends the quote and payment link at once.
      await this.campaigns.onQualified(lead.id);
      return;
    }
    if (result.missing.length === 0) {
      const stage = result.score >= 40 ? LeadStage.NURTURE : LeadStage.LOST;
      await this.finish(job.id, lead, output.reply, hasGreeted, brain.name, {
        stage,
        lost_reason: stage === LeadStage.LOST ? 'Low qualification score' : undefined,
      });
      return;
    }
    if (output.next_stage === 'Lost' && output.lost_reason) {
      await this.finish(job.id, lead, output.reply, hasGreeted, brain.name, { stage: LeadStage.LOST, lost_reason: output.lost_reason });
      return;
    }
    await this.finish(job.id, lead, output.reply, hasGreeted, brain.name, {
      stage: lead.stage === LeadStage.QUALIFYING ? undefined : LeadStage.QUALIFYING,
    });
  }

  /** Phase 12: the brand of a chat. Chats without a brand use the bot name from Settings. */
  async brain(brandId: string | null | undefined, fallbackName?: string): Promise<BrandBrain> {
    const row = brandId ? await this.prisma.brand.findUnique({ where: { id: brandId } }) : null;
    return brainOf(row, fallbackName ?? (await this.ai.config()).brand_name);
  }

  /** Phase 12: a GOODS brand may repeat prices the team wrote in its notes and knowledge. ART brands get none. */
  private async goodsPrices(brandId: string | null | undefined): Promise<number[]> {
    if (!brandId) return [];
    const row = await this.prisma.brand.findUnique({ where: { id: brandId }, select: { sells: true, bot_notes: true, greeting: true } });
    if (row?.sells !== 'GOODS') return [];
    const docs = await this.prisma.kbDocument.findMany({ where: { OR: [{ brand_id: brandId }, { brand_id: null }] }, select: { body: true }, take: 200 });
    const lines = await this.catalog.lines(brandId);
    const delivery = await this.catalog.delivery(brandId);
    return [
      ...writtenPrices([row.bot_notes, row.greeting, ...docs.map((doc) => doc.body)]),
      ...lines.map((line) => line.price),
      delivery.delivery_fee,
      ...(delivery.free_delivery_over ? [delivery.free_delivery_over] : []),
    ];
  }

  /**
   * Phase 12: products or services. The bot answers from the brand knowledge and collects the order
   * details. When the client says yes, the order goes to the team as a task. No art brief, no design check.
   */
  private async processGoods(
    jobId: string,
    lead: BotLead,
    messages: Parameters<BotService['briefFor']>[1],
    text: string,
    hasGreeted: boolean,
    brain: BrandBrain,
    options: RunOptions,
  ) {
    const firstReply = (reply: string) => (!hasGreeted && brain.greeting ? `${brain.greeting} ${reply}` : reply);
    // Phase 13: with a catalog the bot takes cash on delivery orders itself.
    const catalog = await this.catalog.lines(brain.id);
    if (catalog.length) {
      const draft = await this.codOrders.pendingDraft(lead.id);
      if (draft && isYes(text)) {
        const order = await this.codOrders.place(draft.id);
        const fresh = await this.prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, select: { id: true, stage: true, assigned_seller_id: true } });
        await this.openHandover(fresh, 'qualified', this.codOrders.taskText(order));
        const total = `${order.currency} ${Number(order.total).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
        await this.finish(jobId, lead, firstReply(orderText('placed', lead.language, { number: order.number ?? '', phone: order.phone, total })), hasGreeted, brain.name, {
          stage: lead.stage === LeadStage.NEW || lead.stage === LeadStage.NURTURE ? LeadStage.QUALIFYING : undefined,
        });
        return;
      }
      if (draft && isCancel(text)) {
        await this.codOrders.cancelDraft(draft.id);
        await this.finish(jobId, lead, firstReply(orderText('cancelled', lead.language)), hasGreeted, brain.name, {});
        return;
      }
    }
    const output = await this.generate(lead, messages, [], text, brain.name, new Set(), options);
    await this.saveExtraction(lead, output, messages);
    const toQualifying = lead.stage === LeadStage.NEW || lead.stage === LeadStage.NURTURE ? LeadStage.QUALIFYING : undefined;
    if (output.handover_reason || output.next_stage === 'Handover') {
      await this.openHandover(lead, 'unsure', output.handover_reason ?? 'The bot asked for help.');
      const fallback = botText('handover', lead.language, { hours: HANDOVER_RULES.unsure.hours });
      const reply = output.reply?.trim() && !replyProblem(output.reply, []) ? output.reply : fallback;
      await this.finish(jobId, lead, firstReply(reply), hasGreeted, brain.name, {});
      return;
    }
    if (output.next_stage === 'Lost' && output.lost_reason) {
      await this.finish(jobId, lead, firstReply(output.reply), hasGreeted, brain.name, { stage: LeadStage.LOST, lost_reason: output.lost_reason });
      return;
    }
    if (catalog.length) {
      if (output.next_stage === 'Analysing') {
        // The order summary and its total come from the catalog, never from the AI.
        const result = await this.codOrders.draftFrom(lead, this.turns(messages), catalog, await this.catalog.delivery(brain.id));
        await this.finish(jobId, lead, firstReply(result.ok ? result.summary : result.message || output.reply), hasGreeted, brain.name, { stage: toQualifying });
        return;
      }
      const { text: reply, codes } = pictureCodes(output.reply);
      await this.finish(jobId, lead, firstReply(reply || output.reply), hasGreeted, brain.name, { stage: toQualifying });
      if (codes.length) await this.catalog.sendPictures(lead.id, brain.id, codes).catch((error: unknown) => this.logger.warn(`Product pictures failed: ${error instanceof Error ? error.message : 'unknown'}`));
      return;
    }
    await this.finish(jobId, lead, firstReply(output.reply), hasGreeted, brain.name, { stage: toQualifying });
    if (output.next_stage === 'Analysing') {
      // The client said yes to the order: one task for the team, not one per message.
      const open = await this.prisma.handover.count({ where: { lead_id: lead.id, kind: 'qualified', closed_at: null } });
      if (!open) {
        const brief = await this.prisma.brief.findUnique({ where: { lead_id: lead.id }, select: { art_type: true, notes: true } });
        const fresh = await this.prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, select: { id: true, stage: true, assigned_seller_id: true, phone: true } });
        const summary = [`Order ready for ${brain.name}`, brief?.art_type, brief?.notes, fresh.phone ? `phone +${fresh.phone}` : null].filter(Boolean).join('. ');
        await this.openHandover(fresh, 'qualified', `${summary.slice(0, 280)}. Please confirm the order with the client.`);
      }
    }
  }

  /**
   * A person (Lily in the Instagram app, or the team in the dashboard) may be talking to this client.
   * - The person already answered the client's last message: the bot stays quiet.
   * - The person chatted in the last 24 hours: the bot gives them a few minutes, then answers if they did not.
   */
  private async waitForPerson(leadId: string): Promise<Date | 'person_answered' | null> {
    const [lastClient, lastPerson] = await Promise.all([
      this.prisma.leadMessage.findFirst({ where: { lead_id: leadId, direction: MessageDirection.IN }, orderBy: { sent_at: 'desc' } }),
      this.prisma.leadMessage.findFirst({ where: { lead_id: leadId, sender: MessageSender.HUMAN }, orderBy: { sent_at: 'desc' } }),
    ]);
    if (!lastClient || !lastPerson) return null;
    if (lastPerson.sent_at > lastClient.sent_at) return 'person_answered';
    if (Date.now() - lastPerson.sent_at.getTime() > 24 * 3_600_000) return null;
    const settings = await this.prisma.botSettings.findUnique({ where: { id: 1 } });
    const minutes = Number((settings?.data as { human_wait_minutes?: number } | undefined)?.human_wait_minutes ?? HUMAN_WAIT_MINUTES);
    const due = new Date(lastClient.sent_at.getTime() + Math.max(0, minutes) * 60_000);
    return due.getTime() > Date.now() ? due : null;
  }

  private async artTypes(): Promise<ScoreRateType[]> {
    const card = await this.prisma.rateCard.findFirst({ orderBy: { version: 'desc' } });
    return (card?.data as { art_types?: ScoreRateType[] } | undefined)?.art_types ?? [];
  }

  private replyMinutes(messages: { direction: MessageDirection; sent_at: Date }[], clientAt?: Date) {
    if (!clientAt) return null;
    const previous = messages.filter((m) => m.direction === MessageDirection.OUT && m.sent_at <= clientAt).at(-1);
    return previous ? (clientAt.getTime() - previous.sent_at.getTime()) / 60_000 : null;
  }

  private briefFor(lead: BotLead, messages: { attachments: Prisma.JsonValue; text: string | null; direction: MessageDirection }[]): ScoreBrief {
    const b = lead.brief;
    const clientMessages = messages.filter((m) => m.direction === MessageDirection.IN);
    const has_references =
      ((b?.references as unknown[] | undefined)?.length ?? 0) > 0 ||
      clientMessages.some((m) => (m.attachments as unknown[]).length > 0 || /https?:\/\//i.test(m.text ?? ''));
    return {
      art_type: b?.art_type,
      purpose: b?.purpose,
      style: b?.style,
      deadline: b?.deadline,
      budget_tier: b?.budget_tier,
      budget_amount: b?.budget_amount == null ? null : Number(b.budget_amount),
      budget_currency: b?.budget_currency,
      commercial_use: b?.commercial_use,
      has_references,
    };
  }

  private async system(
    lead: BotLead,
    artTypes: ScoreRateType[],
    text: string,
    brand: string,
    messages: Parameters<BotService['briefFor']>[1],
    newIds: Set<string>,
    options: RunOptions = {},
  ) {
    // The Bot Training test set runs a draft prompt. Live chats use the newest published one.
    const prompt =
      (options.promptVersion ? await this.prisma.promptVersion.findUnique({ where: { version: options.promptVersion } }) : null) ??
      (await this.prisma.promptVersion.findFirst({ where: { status: PromptStatus.PUBLISHED }, orderBy: { version: 'desc' } })) ??
      (await this.prisma.promptVersion.findFirst({ orderBy: { version: 'asc' } }));
    const settings = await this.prisma.botSettings.findUnique({ where: { id: 1 } });
    const policy = await this.prisma.policy.findFirst({ orderBy: { version: 'desc' } });
    const memory = lead.shopify_customer_id
      ? await this.prisma.clientMemory.findUnique({ where: { customer_id: lead.shopify_customer_id } })
      : null;
    const brain = await this.brain(lead.brand_id, brand);
    brand = brain.name;
    const snippets = await this.knowledge.search(`${text} ${lead.brief?.art_type ?? ''} ${lead.brief?.style ?? ''}`, 5, brain.id);
    const brief = this.briefFor(lead, messages);
    const items = (policy?.data as { items?: { title: string; body: string }[] } | undefined)?.items ?? [];
    const limits = (settings?.data as { max_bot_total?: unknown } | undefined)?.max_bot_total ?? {};
    // Phase 11 and 12: the brand name, website, tone, language and team notes.
    const brandNotes = brandBlock(brain);
    // Phase 10: what the campaign sells and its website.
    const campaign = await this.campaigns.promptFor(lead.id).catch(() => '');
    if (brain.sells === 'GOODS') {
      // Phase 12: products or services. Its own short prompt, no art brief.
      return (
        goodsPrompt({
          brand_name: brand,
          tone: toneRule(brain),
          language: languageRule(brain),
          order_fields: brain.order_fields,
          client_memory_json: JSON.stringify(memory?.facts_json ?? {}),
          kb_snippets: snippets.join('\n---\n') || 'none',
          today: new Date().toISOString().slice(0, 10),
        }) +
        brandNotes +
        // Phase 13: the products and prices the bot may offer, and how it takes the order.
        catalogPrompt(await this.catalog.lines(brain.id), await this.catalog.delivery(brain.id)) +
        campaign
      );
    }
    const values: Record<string, string> = {
      brand_name: brand,
      stage: lead.stage,
      brief_json: JSON.stringify(brief),
      missing_fields: missingFields(brief).join(', ') || 'none',
      design_report_json: this.design.promptSummary(await this.design.list(lead.id), newIds),
      rate_card_json: JSON.stringify(artTypes.map(({ key, label, production_days }) => ({ key, label, production_days, tiers: ['basic', 'standard', 'premium'] }))),
      policy_summary: items.map((item) => `${item.title}: ${item.body}`).join('\n'),
      language: lead.language ?? 'same as the client',
      client_memory_json: JSON.stringify(memory?.facts_json ?? {}),
      partner_name: lead.partner?.name ?? 'none',
      affiliate_price: 'not available in chat',
      kb_snippets: snippets.join('\n---\n') || 'none',
      max_bot_total: JSON.stringify(limits),
    };
    const body = (prompt?.body ?? '').replace(/\{\{(\w+)\}\}/g, (match, key: string) => values[key] ?? match);
    const quote = await this.activeQuote(lead.id);
    const quoteText = quote
      ? `Total ${quote.currency} ${Number(quote.total)}, to pay now ${quote.currency} ${Number(quote.upfront_amount)}, valid until ${quote.valid_until.toISOString().slice(0, 16).replace('T', ' ')} UTC`
      : 'not available';
    const link = quote?.invoice_url && lead.stage === LeadStage.AWAITING_PAYMENT ? quote.invoice_url : quote?.public_token ? portalLink(quote.public_token) : 'not available';
    const stageRules =
      lead.stage === LeadStage.ANALYSING ? ANALYSING_RULES
      : lead.stage === LeadStage.QUOTED ? QUOTE_RULES.replace('{{quote}}', quoteText).replace('{{link}}', link)
      : lead.stage === LeadStage.AWAITING_PAYMENT ? PAYMENT_RULES.replace('{{quote}}', quoteText).replace('{{link}}', link)
      : '';
    return body + PHASE_RULES.replace('{{today}}', new Date().toISOString().slice(0, 10)) + brandNotes + campaign + stageRules;
  }

  private turns(messages: { direction: MessageDirection; text: string | null; attachments: Prisma.JsonValue }[]): ChatTurn[] {
    const turns: ChatTurn[] = [];
    for (const message of messages.slice(-24)) {
      const count = (message.attachments as unknown[]).length;
      const note = !count ? '' : message.direction === MessageDirection.IN ? `[client sent ${count} image(s)]` : '[sample picture sent]';
      const content = [message.text, note].filter(Boolean).join('\n');
      if (!content) continue;
      const role = message.direction === MessageDirection.IN ? 'user' : 'assistant';
      const last = turns.at(-1);
      if (last?.role === role) last.content += `\n${content}`;
      else turns.push({ role, content });
    }
    while (turns[0]?.role === 'assistant') turns.shift();
    if (turns.at(-1)?.role === 'assistant') turns.push({ role: 'user', content: '(no new message)' });
    return turns;
  }

  private async generate(
    lead: BotLead,
    messages: Parameters<BotService['briefFor']>[1],
    artTypes: ScoreRateType[],
    text: string,
    brand: string,
    newIds: Set<string> = new Set(),
    options: RunOptions = {},
  ) {
    const system = await this.system(lead, artTypes, text, brand, messages, newIds, options);
    const turns = this.turns(messages);
    const quote = await this.activeQuote(lead.id);
    const allowed = [
      ...(quote ? [Number(quote.total), Number(quote.upfront_amount)] : []),
      ...(await this.campaigns.allowedPrices(lead.id).catch(() => [])),
      ...(await this.goodsPrices(lead.brand_id)),
    ];
    let output = await this.ai.reply(system, turns);
    const problem = replyProblem(output.reply, allowed);
    if (problem) {
      const first = output.extracted;
      output = await this.ai.reply(system, turns, problem);
      // The rewrite must not lose what the client already told us.
      output.extracted = Object.fromEntries(
        Object.entries(output.extracted).map(([key, value]) => [key, value ?? first[key as keyof typeof first]]),
      ) as BotOutput['extracted'];
      if (replyProblem(output.reply, allowed)) {
        if ((await this.brain(lead.brand_id, brand)).sells === 'GOODS') {
          // Phase 12: no art questions for a products brand.
          output = { ...output, reply: botText('team_will_check', lead.language) };
        } else {
          const brief = this.briefFor(lead, messages);
          const next = missingFields(brief)[0] ?? 'art_type';
          output = { ...output, reply: botText(`ask_${next}`, lead.language) };
        }
      }
    }
    return output;
  }

  private async saveExtraction(lead: BotLead, output: BotOutput, messages: Parameters<BotService['briefFor']>[1]): Promise<ScoreBrief> {
    const x = output.extracted;
    if (!lead.brief?.locked_at) {
      const data = {
        art_type: x.art_type ?? undefined,
        purpose: x.purpose ?? undefined,
        style: x.style ?? undefined,
        deadline: x.deadline ? new Date(`${x.deadline}T00:00:00Z`) : undefined,
        budget_tier: x.budget_tier ?? undefined,
        budget_amount: x.budget_amount ?? undefined,
        budget_currency: x.budget_currency ?? undefined,
        recipient: x.recipient ?? undefined,
        occasion: x.occasion ?? undefined,
        commercial_use: x.commercial_use ?? undefined,
        notes: mergeNotes(lead.brief?.notes, x.notes),
      };
      lead.brief = await this.prisma.brief.upsert({ where: { lead_id: lead.id }, create: { lead_id: lead.id, ...data }, update: data });
    }
    return this.briefFor(lead, messages);
  }

  async facts(leadId: string, extra: Partial<TransitionFacts> = {}): Promise<TransitionFacts> {
    const lead = await this.prisma.lead.findUniqueOrThrow({
      where: { id: leadId },
      include: {
        brief: true,
        quotes: { orderBy: { created_at: 'desc' }, take: 1, include: { payments: true } },
        orders: { include: { qc_checks: true } },
      },
    });
    const messages = await this.prisma.leadMessage.findMany({ where: { lead_id: leadId } });
    const quote = lead.quotes[0];
    const brief = this.briefFor({ ...lead, partner: null } as BotLead, messages);
    const gates = new Set(lead.orders.flatMap((order) => order.qc_checks.filter((check) => check.passed).map((check) => check.gate)));
    return {
      mustHavesComplete: missingFields(brief).length === 0,
      designCleared: await this.design.cleared(leadId),
      termsAgreed: Boolean(quote?.agreed_at),
      paymentVerified: Boolean(quote?.payments.some((payment) => payment.status === 'VERIFIED')),
      briefLocked: Boolean(lead.brief?.locked_at),
      qcPassed: [1, 2, 3, 4].every((gate) => gates.has(gate)),
      previousStage: lead.stage_before_handover,
      ...extra,
    };
  }

  /** Saves the reply and stage together, then sends. A retry never writes twice. */
  private async finish(
    jobId: string,
    lead: BotLead,
    reply: string,
    hasGreeted: boolean,
    brand: string,
    change: { stage?: LeadStage; lost_reason?: string; mustHavesComplete?: boolean },
  ) {
    let stage = change.stage;
    if (stage === LeadStage.ANALYSING && lead.stage === LeadStage.NEW) {
      await this.moveStage(lead.id, LeadStage.NEW, LeadStage.QUALIFYING, {});
      lead.stage = LeadStage.QUALIFYING;
    }
    if (stage && stage !== lead.stage) {
      const error = transitionError(lead.stage, stage, await this.facts(lead.id, { reason: change.lost_reason, mustHavesComplete: change.mustHavesComplete }));
      if (error) {
        this.logger.warn(`Stage move refused: ${error}`);
        stage = undefined;
      }
    } else {
      stage = undefined;
    }
    const text = hasGreeted ? reply : `${botText('disclosure', lead.language, { brand })} ${reply}`;
    const message = await this.prisma.$transaction(async (tx) => {
      const row = await this.createBotMessage(tx, lead, text);
      await tx.botJob.update({ where: { id: jobId }, data: { outbound_message_id: row.id } });
      if (stage) {
        await tx.lead.update({ where: { id: lead.id }, data: { stage, lost_reason: change.lost_reason } });
        await this.audit.record({ actorId: null, action: 'lead.stage_changed', entityType: 'lead', entityId: lead.id, details: { from: lead.stage, to: stage, by: 'bot' } }, tx);
      }
      return row;
    });
    await this.deliver(message.id);
    // Phase 10: sample pictures for campaign clients, after the text reply.
    await this.campaigns.afterBotReply(lead.id).catch((error: unknown) => this.logger.warn(`Sample pictures failed: ${error instanceof Error ? error.message : 'unknown'}`));
  }

  private createBotMessage(tx: Prisma.TransactionClient, lead: { id: string; channel: Channel }, text: string) {
    return tx.leadMessage
      .create({
        data: { lead_id: lead.id, channel: lead.channel, direction: MessageDirection.OUT, sender: MessageSender.BOT, text, delivery_state: DeliveryState.QUEUED },
      })
      .then(async (row) => {
        await tx.lead.update({ where: { id: lead.id }, data: { last_message_at: row.sent_at, last_message_preview: preview(text) } });
        return row;
      });
  }

  private async deliver(messageId: string) {
    const message = await this.prisma.leadMessage.findUniqueOrThrow({ where: { id: messageId }, include: { lead: true } });
    if (message.delivery_state !== DeliveryState.QUEUED) return;
    // The bot is never a person: no HUMAN_AGENT tag, no message outside the 24 hour window.
    const plan = await this.channels.plan(message.lead, false);
    if (plan.route === 'hand') return; // Stays queued: a person copies it into TikTok or the other app.
    if (!plan.can_reply || (plan.route === 'whatsapp' && plan.needs_template)) {
      await this.prisma.leadMessage.update({ where: { id: messageId }, data: { delivery_state: DeliveryState.FAILED } });
      this.realtime.leadChanged(message.lead_id);
      return;
    }
    const sent = await this.channels.send(plan, message.lead.channel, { kind: 'text', text: message.text ?? '' }, false);
    await this.prisma.leadMessage.update({ where: { id: messageId }, data: { delivery_state: DeliveryState.SENT, channel_message_id: sent.channel_message_id } });
    this.realtime.leadChanged(message.lead_id);
  }

  /**
   * The bot is paused for a person. Returns true when the bot should answer this message after all.
   * Silent if a person already replied or paused the bot by hand.
   */
  private async whilePaused(lead: BotLead, jobId: string, brand: string): Promise<boolean> {
    const open = await this.prisma.handover.findFirst({
      where: { lead_id: lead.id, closed_at: null, kind: { notIn: TASK_KINDS } },
      orderBy: { opened_at: 'desc' },
    });
    if (!open) return false;
    const personReplied = await this.prisma.leadMessage.count({ where: { lead_id: lead.id, sender: MessageSender.HUMAN, sent_at: { gte: open.opened_at } } });
    if (personReplied) return false;
    // Every client message since the handover counts, so "tum se baat karni hai" followed by "hi" still works.
    const sinceHandover = await this.prisma.leadMessage.findMany({
      where: { lead_id: lead.id, direction: MessageDirection.IN, sent_at: { gte: open.opened_at } },
      orderBy: { sent_at: 'desc' },
      take: 20,
    });
    const wantsBot = sinceHandover.some((message) => WANTS_BOT.test(message.text ?? ''));
    // Only a simple "I want a person" or a failed bot can be undone by the client. Angry, refund, legal and IP stay with the team.
    if (['human', 'bot_failed'].includes(open.kind) && wantsBot) {
      await this.prisma.$transaction(async (tx) => {
        await tx.handover.updateMany({ where: { lead_id: lead.id, closed_at: null, kind: { notIn: TASK_KINDS } }, data: { closed_at: new Date() } });
        await tx.lead.update({
          where: { id: lead.id },
          data: {
            bot_paused: false,
            ...(lead.stage === LeadStage.HANDOVER && lead.stage_before_handover ? { stage: lead.stage_before_handover, stage_before_handover: null } : {}),
          },
        });
        await this.audit.record({ actorId: null, action: 'lead.bot_resumed', entityType: 'lead', entityId: lead.id, details: { reason: 'The client asked to keep talking to the assistant' } }, tx);
      });
      this.realtime.leadChanged(lead.id);
      return true;
    }
    const botSince = await this.prisma.leadMessage.count({ where: { lead_id: lead.id, sender: MessageSender.BOT, sent_at: { gt: open.opened_at } } });
    if (botSince <= 1) {
      // One short note so the client knows the message arrived. Never more than one per handover.
      await this.finish(jobId, lead, botText('handover_holding', lead.language), true, brand, {});
    }
    return false;
  }

  async openHandover(lead: Pick<BotLead, 'id' | 'stage' | 'assigned_seller_id'>, kind: HandoverKind, reason: string) {
    const rule = HANDOVER_RULES[kind];
    await this.prisma.$transaction(async (tx) => {
      await tx.handover.create({
        data: {
          lead_id: lead.id,
          kind,
          reason,
          target_role: rule.role as Role,
          due_at: new Date(Date.now() + rule.hours * 3_600_000),
          assigned_to: rule.role === 'SELLER' ? lead.assigned_seller_id : null,
        },
      });
      const task = TASK_KINDS.includes(kind);
      const moveToHandover = !task && lead.stage !== LeadStage.HANDOVER;
      await tx.lead.update({
        where: { id: lead.id },
        // A qualified lead is a task for the seller. The bot keeps answering until a person replies.
        data: { bot_paused: !task, ...(moveToHandover ? { stage: LeadStage.HANDOVER, stage_before_handover: lead.stage } : {}) },
      });
      await this.audit.record({ actorId: null, action: 'lead.handover_opened', entityType: 'lead', entityId: lead.id, details: { kind, reason } }, tx);
    });
    this.realtime.leadChanged(lead.id);
  }

  async handover(lead: BotLead, kind: HandoverKind, reason: string, jobId?: string, textKey = 'handover') {
    const brain = await this.brain(lead.brand_id);
    const settings = await this.prisma.botSettings.findUnique({ where: { id: 1 } });
    const hours = (settings?.data as { handover_reply_hours?: number } | undefined)?.handover_reply_hours ?? HANDOVER_RULES[kind].hours;
    await this.openHandover(lead, kind, reason);
    const greeted = (await this.prisma.leadMessage.count({ where: { lead_id: lead.id, sender: MessageSender.BOT } })) > 0;
    const text = botText(textKey, lead.language, { hours });
    const message = await this.prisma.$transaction(async (tx) => {
      const row = await this.createBotMessage(tx, lead, greeted ? text : `${botText('disclosure', lead.language, { brand: brain.name })} ${text}`);
      if (jobId) await tx.botJob.update({ where: { id: jobId }, data: { outbound_message_id: row.id } });
      return row;
    });
    await this.deliver(message.id);
  }

  /** Used by Pipeline drags. Every move goes through the state machine. */
  async moveStage(leadId: string, from: LeadStage, to: LeadStage, extra: Partial<TransitionFacts>, actorId: string | null = null) {
    const facts = await this.facts(leadId, extra);
    const error = transitionError(from, to, facts);
    if (error) return error;
    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.lead.updateMany({
        where: { id: leadId, stage: from },
        data: {
          stage: to,
          lost_reason: to === LeadStage.LOST || to === LeadStage.DECLINED ? extra.reason : undefined,
          stage_before_handover: from === LeadStage.HANDOVER ? null : undefined,
        },
      });
      if (!moved.count) throw new Error('The lead has changed. Reload and try again.');
      await this.audit.record({ actorId, action: 'lead.stage_changed', entityType: 'lead', entityId: leadId, details: { from, to } }, tx);
    });
    this.realtime.leadChanged(leadId);
    return null;
  }

  /** The quote the client is looking at now, if any. */
  async activeQuote(leadId: string) {
    return this.prisma.quote.findFirst({
      where: { lead_id: leadId, status: { in: ['SENT', 'AGREED', 'PAID'] } },
      orderBy: { created_at: 'desc' },
    });
  }

  /** A message written by the system (quote, payment status). It is not checked by the AI rules. */
  async sendSystemMessage(leadId: string, text: string) {
    const lead = await this.prisma.lead.findUniqueOrThrow({ where: { id: leadId } });
    const message = await this.prisma.$transaction((tx) => this.createBotMessage(tx, lead, text));
    await this.deliver(message.id);
    return message;
  }

  /**
   * Bot Training: answers one test message now, with the prompt version under test.
   * The job is created as already claimed so the background worker never picks it up.
   */
  async runTestTurn(leadId: string, messageId: string, promptVersion: number) {
    const job = await this.prisma.botJob.create({
      data: { lead_id: leadId, trigger_message_id: messageId, status: WebhookStatus.PROCESSING, attempts: 1, next_attempt_at: new Date(Date.now() + 3_600_000) },
    });
    try {
      await this.process(job, { promptVersion });
    } finally {
      await this.prisma.botJob.update({ where: { id: job.id }, data: { status: WebhookStatus.DONE, finished_at: new Date() } }).catch(() => undefined);
    }
  }

  async draft(leadId: string) {
    const lead = await this.prisma.lead.findUniqueOrThrow({ where: { id: leadId }, include: LEAD_FOR_BOT });
    const config = await this.ai.config();
    const messages = await this.prisma.leadMessage.findMany({ where: { lead_id: leadId }, orderBy: { sent_at: 'asc' }, take: 200 });
    const text = messages.filter((m) => m.direction === MessageDirection.IN).at(-1)?.text ?? '';
    const brain = await this.brain(lead.brand_id, config.brand_name);
    lead.language = brainLanguage(brain, lead.language);
    const output = await this.generate(lead, messages, await this.artTypes(), text, brain.name);
    return { text: output.reply };
  }
}
