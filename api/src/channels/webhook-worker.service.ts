import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Channel, Prisma, WebhookStatus } from '@prisma/client';
import { createHash } from 'crypto';
import { LeadsService } from '../leads/leads.service';
import { PrismaService } from '../prisma/prisma.service';
import { ChannelRegistry } from './channel-registry.service';

const MAX_ATTEMPTS = 5;
const STALE_MS = 5 * 60 * 1000;
// Raw payloads hold client message text, so they are not kept for ever (PDF section 14: PII minimisation).
export const DONE_KEEP_DAYS = 14;
export const FAILED_KEEP_DAYS = 30;
const PURGE_EVERY_MS = 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Saves first, answers Meta at once, then works outside the request.
 * It wakes only when there is work, so an idle Neon database can sleep.
 */
@Injectable()
export class WebhookWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(WebhookWorker.name);
  private running = false;
  private again = false;
  private timer?: NodeJS.Timeout;
  private lastPurge = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly channels: ChannelRegistry,
    private readonly leads: LeadsService,
  ) {}

  onApplicationBootstrap() {
    this.kick();
  }

  onModuleDestroy() {
    clearTimeout(this.timer);
  }

  async enqueue(channel: Channel, rawBody: Buffer, payload: unknown) {
    const dedupe_key = `${channel}:${createHash('sha256').update(rawBody).digest('hex')}`;
    await this.prisma.webhookEvent.createMany({
      data: [{ channel, dedupe_key, payload: payload as Prisma.InputJsonValue }],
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
      .catch((error: unknown) => this.logger.error(error instanceof Error ? error.message : 'Worker failed'))
      .finally(() => {
        this.running = false;
        if (this.again) {
          this.again = false;
          this.kick();
        }
      });
  }

  private async claim() {
    const rows = await this.prisma.$queryRaw<{ id: string; channel: Channel; payload: unknown; attempts: number }[]>`
      UPDATE webhook_events SET status = 'PROCESSING', attempts = attempts + 1, next_attempt_at = now() + interval '5 minutes'
      WHERE id = (
        SELECT id FROM webhook_events
        WHERE (status = 'PENDING' AND next_attempt_at <= now())
           OR (status = 'PROCESSING' AND next_attempt_at <= now())
        ORDER BY received_at
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING id, channel, payload, attempts`;
    return rows[0];
  }

  private async drain() {
    for (let event = await this.claim(); event; event = await this.claim()) {
      try {
        await this.process(event.channel, event.payload);
        await this.prisma.webhookEvent.update({
          where: { id: event.id },
          data: { status: WebhookStatus.DONE, processed_at: new Date(), last_error: null },
        });
        await this.adapter(event.channel).markWebhook();
      } catch (error) {
        await this.fail(event.id, event.channel, event.attempts, error);
      }
    }
    await this.purgeOld().catch((error: unknown) => this.logger.warn(`Webhook clean-up failed: ${error instanceof Error ? error.message : 'unknown'}`));
    await this.scheduleNext();
  }

  /**
   * Deletes old finished events, at most once a day. It runs only after real work,
   * so it never wakes an idle Neon database by itself.
   */
  private async purgeOld(now = Date.now()) {
    if (now - this.lastPurge < PURGE_EVERY_MS) return;
    this.lastPurge = now;
    const { count } = await this.prisma.webhookEvent.deleteMany({
      where: {
        OR: [
          { status: WebhookStatus.DONE, processed_at: { lt: new Date(now - DONE_KEEP_DAYS * DAY_MS) } },
          { status: WebhookStatus.FAILED, received_at: { lt: new Date(now - FAILED_KEEP_DAYS * DAY_MS) } },
        ],
      },
    });
    if (count) this.logger.log(`Removed ${count} old webhook events.`);
  }

  private adapter(channel: Channel) {
    return channel === Channel.WHATSAPP ? this.channels.whatsapp : this.channels.meta(channel);
  }

  private async process(channel: Channel, payload: unknown) {
    if (channel === Channel.WHATSAPP) {
      for (const item of this.channels.whatsapp.receive(payload)) {
        if (item.type === 'message') await this.leads.ingestWhatsApp(item);
        else if (item.type === 'status') await this.leads.applyStatus(item);
      }
      return;
    }
    for (const item of this.channels.meta(channel).receive(payload)) {
      if (item.type === 'message') await this.leads.ingestSocial(channel, item);
      else if (item.type === 'status') await this.leads.applyStatus(item, channel);
      else await this.leads.applyReadAll(channel, item);
    }
  }

  private async fail(id: string, channel: Channel, attempts: number, error: unknown) {
    const message = error instanceof Error ? error.message.slice(0, 500) : 'Unknown error';
    const finished = attempts >= MAX_ATTEMPTS;
    await this.prisma.webhookEvent.update({
      where: { id },
      data: {
        status: finished ? WebhookStatus.FAILED : WebhookStatus.PENDING,
        last_error: message,
        next_attempt_at: new Date(Date.now() + 2 ** attempts * 1000),
      },
    });
    if (finished) await this.adapter(channel).markWebhook('A webhook could not be processed.');
    this.logger.error(`Webhook ${id} failed: ${message}`);
  }

  private async scheduleNext() {
    clearTimeout(this.timer);
    const next = await this.prisma.webhookEvent.findFirst({
      where: { status: { in: [WebhookStatus.PENDING, WebhookStatus.PROCESSING] } },
      orderBy: { next_attempt_at: 'asc' },
      select: { next_attempt_at: true },
    });
    if (!next) return;
    const delay = Math.min(Math.max(next.next_attempt_at.getTime() - Date.now(), 250), STALE_MS);
    this.timer = setTimeout(() => this.kick(), delay);
  }
}
