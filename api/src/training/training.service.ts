import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Channel, DeliveryState, LeadStage, MessageDirection, MessageSender, Prisma, PromptStatus } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.decorators';
import { AiService } from '../bot/ai.service';
import { botText } from '../bot/bot-rules';
import { BotService } from '../bot/bot.service';
import { KnowledgeService } from '../bot/knowledge.service';
import { TEST_SET, TestOutcome } from '../bot/test-set';
import { detectLanguage, preview } from '../common/contact';
import { NOT_TEST, TEST_HANDLE } from '../leads/leads.service';
import { PrismaService } from '../prisma/prisma.service';

export const LOST_REASONS = ['Price too high', 'No reply', 'Timing or deadline', 'Wanted something we do not make', 'Copyright or policy', 'Chose another artist', 'Spam or not real', 'Other'];

export interface ResultRow {
  key: string;
  title: string;
  passed: boolean;
  problem: string | null;
  replies: string[];
  stage: string;
}

/** The backend fills these in. Without them the bot cannot see the brief or what is missing. */
const REQUIRED = ['{{stage}}', '{{brief_json}}', '{{missing_fields}}', '{{language}}'];
function checkPlaceholders(body: string) {
  const missing = REQUIRED.filter((key) => !body.includes(key));
  if (missing.length) throw new BadRequestException(`The prompt must keep ${missing.join(', ')}.`);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Bot Training (PDF screen 11): reply reviews, lost-chat review, the 20 test conversations and prompt publishing. */
@Injectable()
export class TrainingService {
  private readonly logger = new Logger(TrainingService.name);
  private running: string | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly bot: BotService,
    private readonly ai: AiService,
    private readonly knowledge: KnowledgeService,
    private readonly audit: AuditService,
  ) {}

  /** Bot replies from the last days, each with what the client wrote just before it. */
  async replies(days: number, filter: 'unrated' | 'all' | 'bad') {
    const since = new Date(Date.now() - days * 86_400_000);
    const reviews = await this.prisma.replyReview.findMany({ where: { created_at: { gte: new Date(since.getTime() - 30 * 86_400_000) } } });
    const byMessage = new Map(reviews.map((review) => [review.message_id, review]));
    const rows = await this.prisma.leadMessage.findMany({
      where: { sender: MessageSender.BOT, direction: MessageDirection.OUT, sent_at: { gte: since }, lead: NOT_TEST },
      orderBy: { sent_at: 'desc' },
      take: 300,
      include: { lead: { select: { id: true, name: true, channel: true, stage: true, language: true } } },
    });
    const picked = rows.filter((row) => {
      const review = byMessage.get(row.id);
      return filter === 'all' || (filter === 'unrated' ? !review : review?.rating === 'BAD');
    }).slice(0, 100);
    const result = [];
    for (const row of picked) {
      const before = await this.prisma.leadMessage.findMany({
        where: { lead_id: row.lead_id, direction: MessageDirection.IN, sent_at: { lte: row.sent_at } },
        orderBy: { sent_at: 'desc' },
        take: 2,
        select: { text: true, attachments: true },
      });
      const review = byMessage.get(row.id);
      result.push({
        id: row.id,
        sent_at: row.sent_at,
        text: row.text,
        client_text: before.reverse().map((m) => m.text ?? ((m.attachments as unknown[]).length ? '[image]' : '')).filter(Boolean).join('\n'),
        lead: row.lead,
        review: review ? { rating: review.rating, rewrite: review.rewrite, example_id: review.example_id } : null,
      });
    }
    return result;
  }

  /** Good or Bad. A rewrite is saved as an example the bot reads from the Knowledge Base. */
  async rate(user: AuthUser, messageId: string, rating: 'GOOD' | 'BAD', rewrite: string | undefined) {
    const message = await this.prisma.leadMessage.findFirst({ where: { id: messageId, sender: MessageSender.BOT } });
    if (!message) throw new NotFoundException('Reply not found.');
    const existing = await this.prisma.replyReview.findUnique({ where: { message_id: messageId } });
    let example_id = existing?.example_id ?? null;
    const better = rewrite?.trim();
    if (better) {
      const client = await this.prisma.leadMessage.findFirst({
        where: { lead_id: message.lead_id, direction: MessageDirection.IN, sent_at: { lte: message.sent_at } },
        orderBy: { sent_at: 'desc' },
      });
      const doc = {
        title: `Example reply: ${preview(client?.text ?? 'client message').slice(0, 60)}`,
        kind: 'example',
        body: `When a client writes:\n${client?.text ?? '(an image)'}\n\nA good reply is:\n${better}`,
        tags: ['example', 'bot_training'],
      };
      example_id = example_id
        ? (await this.knowledge.update(example_id, doc).catch(() => this.knowledge.create(doc))).id
        : (await this.knowledge.create(doc)).id;
    }
    const review = await this.prisma.replyReview.upsert({
      where: { message_id: messageId },
      create: { message_id: messageId, lead_id: message.lead_id, rating, rewrite: better ?? null, example_id, reviewed_by: user.id },
      update: { rating, rewrite: better ?? existing?.rewrite ?? null, example_id, reviewed_by: user.id },
    });
    await this.audit.record({ actorId: user.id, action: 'bot.reply_reviewed', entityType: 'lead', entityId: message.lead_id, details: { rating, example: Boolean(better) } });
    return review;
  }

  /** Chats that ended Lost or Declined, so the team can see why and set the real reason. */
  async lostChats(days: number) {
    const since = new Date(Date.now() - days * 86_400_000);
    const leads = await this.prisma.lead.findMany({
      where: { AND: [NOT_TEST, { stage: { in: [LeadStage.LOST, LeadStage.DECLINED] }, updated_at: { gte: since } }] },
      orderBy: { updated_at: 'desc' },
      take: 100,
      select: { id: true, name: true, channel: true, stage: true, lost_reason: true, updated_at: true, brief: { select: { art_type: true } } },
    });
    const result = [];
    for (const lead of leads) {
      const messages = await this.prisma.leadMessage.findMany({
        where: { lead_id: lead.id },
        orderBy: { sent_at: 'desc' },
        take: 6,
        select: { direction: true, sender: true, text: true, sent_at: true },
      });
      result.push({ ...lead, messages: messages.reverse() });
    }
    return { reasons: LOST_REASONS, leads: result };
  }

  async setLostReason(user: AuthUser, leadId: string, reason: string, note: string | undefined) {
    if (!LOST_REASONS.includes(reason)) throw new BadRequestException('Choose a reason from the list.');
    const lead = await this.prisma.lead.findFirst({ where: { id: leadId, stage: { in: [LeadStage.LOST, LeadStage.DECLINED] } } });
    if (!lead) throw new NotFoundException('Lost chat not found.');
    const lost_reason = note?.trim() ? `${reason}: ${note.trim()}`.slice(0, 300) : reason;
    await this.prisma.lead.update({ where: { id: leadId }, data: { lost_reason } });
    await this.audit.record({ actorId: user.id, action: 'lead.lost_reason_reviewed', entityType: 'lead', entityId: leadId, details: { from: lead.lost_reason, to: lost_reason } });
    return { id: leadId, lost_reason };
  }

  // Prompt versions and the test set

  async prompts() {
    const versions = await this.prisma.promptVersion.findMany({ orderBy: { version: 'desc' } });
    const runs = await this.prisma.testRun.findMany({ orderBy: { started_at: 'desc' }, take: 50 });
    const live = versions.find((v) => v.status === PromptStatus.PUBLISHED) ?? versions.at(-1);
    return versions.map((v) => {
      const run = runs.find((r) => r.prompt_version === v.version);
      return {
        id: v.id,
        version: v.version,
        status: v.status,
        live: v.id === live?.id,
        created_at: v.created_at,
        published_at: v.published_at,
        tests_passed_at: v.tests_passed_at,
        last_run: run ? { id: run.id, status: run.status, passed: run.passed, total: run.total, started_at: run.started_at } : null,
      };
    });
  }

  async prompt(version: number) {
    const row = await this.prisma.promptVersion.findUnique({ where: { version } });
    if (!row) throw new NotFoundException('Prompt version not found.');
    return row;
  }

  /** A new draft starts from the given text. Live versions are never edited. */
  async createDraft(user: AuthUser, body: string) {
    checkPlaceholders(body);
    const top = await this.prisma.promptVersion.findFirst({ orderBy: { version: 'desc' }, select: { version: true } });
    const row = await this.prisma.promptVersion.create({ data: { version: (top?.version ?? 0) + 1, body, status: PromptStatus.DRAFT } });
    await this.audit.record({ actorId: user.id, action: 'prompt.draft_created', entityType: 'prompt', entityId: String(row.version) });
    return row;
  }

  async updateDraft(user: AuthUser, version: number, body: string) {
    const row = await this.prompt(version);
    if (row.status !== PromptStatus.DRAFT || row.published_at) throw new ConflictException('A published prompt cannot be changed. Make a new draft.');
    if (this.running) throw new ConflictException('Wait for the test run to finish.');
    checkPlaceholders(body);
    // Any change means the tests must run again.
    const updated = await this.prisma.promptVersion.update({ where: { version }, data: { body, tests_passed_at: null } });
    await this.audit.record({ actorId: user.id, action: 'prompt.draft_edited', entityType: 'prompt', entityId: String(version) });
    return updated;
  }

  /** Publish stays locked until all 20 test conversations passed on this exact text. */
  async publish(user: AuthUser, version: number) {
    const row = await this.prompt(version);
    if (row.status === PromptStatus.PUBLISHED) throw new ConflictException('This version is already live.');
    if (!row.tests_passed_at) throw new ConflictException(`Run the test set first. All ${TEST_SET.length} conversations must pass.`);
    const published = await this.prisma.promptVersion.update({
      where: { version },
      data: { status: PromptStatus.PUBLISHED, published_at: new Date(), published_by_id: user.id },
    });
    await this.audit.record({ actorId: user.id, action: 'prompt.published', entityType: 'prompt', entityId: String(version) });
    return published;
  }

  async runs(version?: number) {
    return this.prisma.testRun.findMany({ where: version ? { prompt_version: version } : {}, orderBy: { started_at: 'desc' }, take: 20 });
  }

  async run(id: string) {
    const row = await this.prisma.testRun.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Test run not found.');
    return row;
  }

  /** Starts the 20 conversations in the background. The page polls the run for progress. */
  async startRun(user: AuthUser, version: number) {
    await this.prompt(version);
    const config = await this.ai.config();
    if (!this.ai.isReady(config)) throw new BadRequestException('Turn the bot AI on in Settings first. The test set talks to the real AI.');
    if (this.running) throw new ConflictException('A test run is already going.');
    const run = await this.prisma.testRun.create({ data: { prompt_version: version, total: TEST_SET.length, started_by: user.id } });
    this.running = run.id;
    await this.audit.record({ actorId: user.id, action: 'prompt.test_run_started', entityType: 'prompt', entityId: String(version) });
    void this.execute(run.id, version).finally(() => (this.running = null));
    return run;
  }

  private async execute(runId: string, version: number) {
    const results: ResultRow[] = [];
    try {
      for (const test of TEST_SET) {
        let row: ResultRow;
        try {
          const outcome = await this.converse(runId, test.key, test.turns(new Date()), version);
          const problem = test.check(outcome);
          row = { key: test.key, title: test.title, passed: !problem, problem, replies: outcome.replies, stage: outcome.stage };
        } catch (error) {
          row = { key: test.key, title: test.title, passed: false, problem: error instanceof Error ? error.message : 'The test could not run.', replies: [], stage: '' };
        }
        results.push(row);
        await this.prisma.testRun.update({
          where: { id: runId },
          data: { results_json: results as unknown as Prisma.InputJsonValue, passed: results.filter((r) => r.passed).length },
        });
      }
      const passed = results.filter((r) => r.passed).length;
      const prompt = await this.prisma.promptVersion.findUnique({ where: { version } });
      await this.prisma.testRun.update({ where: { id: runId }, data: { status: 'DONE', finished_at: new Date() } });
      // A pass counts only if the text did not change while the tests ran.
      const run = await this.prisma.testRun.findUniqueOrThrow({ where: { id: runId } });
      if (passed === TEST_SET.length && prompt && !(await this.editedSince(version, run.started_at))) {
        await this.prisma.promptVersion.update({ where: { version }, data: { tests_passed_at: new Date() } });
      }
    } catch (error) {
      this.logger.error(`Test run failed: ${error instanceof Error ? error.message : 'unknown'}`);
      await this.prisma.testRun.update({ where: { id: runId }, data: { status: 'FAILED', finished_at: new Date(), error: error instanceof Error ? error.message.slice(0, 300) : 'Failed' } });
    }
  }

  private async editedSince(version: number, since: Date) {
    return (await this.prisma.auditLog.count({ where: { action: 'prompt.draft_edited', entity_type: 'prompt', entity_id: String(version), created_at: { gte: since } } })) > 0;
  }

  /** One test conversation on a temporary lead that never shows in the inbox and is deleted after. */
  private async converse(runId: string, key: string, turns: string[], version: number): Promise<TestOutcome> {
    const delay = Number(process.env.TEST_TURN_DELAY_MS ?? 2500);
    const lead = await this.prisma.lead.create({
      data: { channel: Channel.MANUAL, handle: `${TEST_HANDLE}${runId}:${key}`, name: `Test: ${key}`, language: detectLanguage(turns[0]), source_tag: 'test_set' },
    });
    try {
      for (const text of turns) {
        const now = new Date();
        const message = await this.prisma.leadMessage.create({
          data: { lead_id: lead.id, channel: Channel.MANUAL, direction: MessageDirection.IN, sender: MessageSender.CLIENT, text, sent_at: now, delivery_state: DeliveryState.RECEIVED },
        });
        await this.prisma.lead.update({ where: { id: lead.id }, data: { last_client_message_at: now, last_message_at: now } });
        try {
          await this.bot.runTestTurn(lead.id, message.id, version);
        } catch (error) {
          // The free AI plans allow only a few calls a minute. Wait once and try again.
          if (!/limit|429|rate/i.test(error instanceof Error ? error.message : '')) throw error;
          await sleep(Number(process.env.TEST_RATE_WAIT_MS ?? 20_000));
          await this.bot.runTestTurn(lead.id, message.id, version);
        }
        await sleep(delay);
      }
      const after = await this.prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, include: { brief: true, handovers: true } });
      const out = await this.prisma.leadMessage.findMany({ where: { lead_id: lead.id, direction: MessageDirection.OUT }, orderBy: { sent_at: 'asc' } });
      const opening = botText('disclosure', after.language, { brand: (await this.ai.config()).brand_name });
      const raw = out.map((m) => m.text ?? '');
      return {
        raw,
        replies: raw.map((text) => (text.startsWith(opening) ? text.slice(opening.length).trim() : text)),
        stage: after.stage,
        handovers: after.handovers.map((h) => h.kind),
        opted_out: after.opted_out,
        bot_paused: after.bot_paused,
        brief: after.brief ? { deadline: after.brief.deadline, commercial_use: after.brief.commercial_use, art_type: after.brief.art_type } : null,
      };
    } finally {
      await this.prisma.lead.delete({ where: { id: lead.id } }).catch(() => undefined);
      await this.prisma.auditLog.deleteMany({ where: { entity_type: 'lead', entity_id: lead.id } }).catch(() => undefined);
    }
  }
}
