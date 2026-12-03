import { BadRequestException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy, UnauthorizedException } from '@nestjs/common';
import { Channel, DeliveryState, MessageDirection, MessageSender, Prisma } from '@prisma/client';
import { timingSafeEqual } from 'crypto';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.decorators';
import { BotService, publicBaseUrl } from '../bot/bot.service';
import { DEFAULT_BRAND_ID } from '../brands/brands.service';
import { RealtimeGateway } from '../channels/realtime.gateway';
import { detectLanguage } from '../common/contact';
import { encryptJson } from '../common/crypto';
import { LeadsService } from '../leads/leads.service';
import { RESERVED_SLUGS } from '../platforms/platform-rules';
import { PrismaService } from '../prisma/prisma.service';
import { fetchText } from '../site-brain/site-fetch';
import { secretsOf, sendViaConnector, telegram } from './connector-sender';
import type { ConnectorSecrets } from './connector-sender';
import {
  catalogEntry,
  isNoise,
  newKey,
  parseFeed,
  PLATFORM_CATALOG,
  readMail,
  readTelegramUpdate,
  scoreFeedItem,
  senderAllowed,
  slugify,
} from './hub-rules';
import type { Kind, MailIn, Mode } from './hub-rules';

export interface ConnectorInput {
  platform: string;
  name: string;
  brand_id: string | null;
  mode: Mode;
  enabled: boolean;
  /** Telegram bot token or mailbox password. Empty keeps the saved one. */
  secret?: string | null;
  config: {
    channel_id?: string | null;
    host?: string | null;
    port?: number | null;
    secure?: boolean;
    user?: string | null;
    folder?: string | null;
    sender_filter?: string | null;
    feed_url?: string | null;
    keywords?: string[];
    exclude?: string[];
    min_score?: number;
    open_url?: string | null;
  };
  style_note?: string | null;
}

interface StoredConfig {
  channel_id?: string | null;
  bot_username?: string | null;
  host?: string | null;
  port?: number | null;
  secure?: boolean;
  user?: string | null;
  folder?: string | null;
  sender_filter?: string | null;
  last_uid?: number;
  uid_validity?: string;
  feed_url?: string | null;
  keywords?: string[];
  exclude?: string[];
  min_score?: number;
  open_url?: string | null;
  webhook_url?: string | null;
}

interface Incoming {
  user_key: string;
  name: string;
  text: string;
  /** Unique id of this message on the platform, so a message is never saved twice. */
  message_key: string | null;
  sent_at: Date;
  open_url: string | null;
  email?: string | null;
}

type ConnectorRow = Awaited<ReturnType<PrismaService['connector']['findUniqueOrThrow']>>;

const preview = (text: string) => text.slice(0, 140);

/**
 * Phase 18: Platform Hub. Every platform is a connector with abilities and a mode.
 * Telegram answers by itself (AUTO) or waits for a person; mailboxes and hand-only sites (LinkedIn, Fiverr ...)
 * become chats with a bot draft that a person sends; feeds fill Client requests.
 */
@Injectable()
export class ConnectorsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(ConnectorsService.name);
  private timers: NodeJS.Timeout[] = [];
  private busy = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly leads: LeadsService,
    private readonly bot: BotService,
    private readonly realtime: RealtimeGateway,
  ) {}

  onApplicationBootstrap() {
    this.timers.push(setInterval(() => void this.pollMail().catch(() => undefined), Number(process.env.EMAIL_POLL_MS ?? 2 * 60_000)));
    this.timers.push(setInterval(() => void this.pollFeeds().catch(() => undefined), Number(process.env.FEED_POLL_MS ?? 30 * 60_000)));
  }

  onModuleDestroy() {
    this.timers.forEach((timer) => clearInterval(timer));
  }

  // ---------- Screens ----------

  catalog() {
    return PLATFORM_CATALOG;
  }

  private view(row: ConnectorRow & { brand?: { id: string; name: string; color: string | null } | null }) {
    const config = (row.config ?? {}) as StoredConfig;
    const entry = catalogEntry(row.platform);
    return {
      id: row.id,
      platform: row.platform,
      slug: row.slug,
      name: row.name,
      kind: row.kind,
      brand_id: row.brand_id,
      brand: row.brand ?? null,
      abilities: row.abilities,
      mode: row.mode,
      modes: entry?.modes ?? ['ASSIST', 'OFF'],
      enabled: row.enabled,
      config: { ...config, last_uid: undefined, uid_validity: undefined },
      has_secret: !!row.secrets_encrypted,
      max_length: row.max_length,
      style_note: row.style_note,
      open_url: config.open_url ?? entry?.open_url ?? null,
      note: entry?.note ?? null,
      icon: entry?.icon ?? 'hub',
      last_in_at: row.last_in_at,
      last_out_at: row.last_out_at,
      last_check_at: row.last_check_at,
      last_error: row.last_error,
      source: 'hub' as const,
    };
  }

  /** Connectors and the phase 16 webhook platforms, in one list. */
  async list(brandId?: string) {
    const rows = await this.prisma.connector.findMany({
      where: brandId ? { brand_id: brandId } : {},
      orderBy: { created_at: 'asc' },
      include: { brand: { select: { id: true, name: true, color: true } } },
    });
    const waiting = await this.prisma.replyDraft.groupBy({ by: ['connector_id'], where: { status: 'WAITING' }, _count: { _all: true } });
    const webhooks = await this.prisma.customPlatform.findMany({
      where: brandId ? { brand_id: brandId } : {},
      orderBy: { created_at: 'asc' },
      include: { brand: { select: { id: true, name: true, color: true } } },
    });
    return [
      ...rows.map((row) => ({ ...this.view(row), drafts_waiting: waiting.find((item) => item.connector_id === row.id)?._count._all ?? 0 })),
      ...webhooks.map((row) => ({
        id: row.id,
        platform: 'webhook',
        slug: row.slug,
        name: row.name,
        kind: 'WEBHOOK',
        brand_id: row.brand_id,
        brand: row.brand,
        abilities: ['INBOX', 'REPLY'],
        mode: row.mode === 'AUTO' ? 'AUTO' : 'ASSIST',
        modes: ['AUTO', 'ASSIST'],
        enabled: row.enabled,
        config: {},
        has_secret: true,
        max_length: 4000,
        style_note: null,
        open_url: null,
        note: 'Webhook platform (phase 16). Change it in Settings, Channels.',
        icon: 'webhook',
        last_in_at: row.last_in_at,
        last_out_at: row.last_out_at,
        last_check_at: null,
        last_error: row.last_error,
        source: 'webhook' as const,
        drafts_waiting: 0,
      })),
    ];
  }

  private async checkBrand(brandId: string | null) {
    if (!brandId) return;
    if (!(await this.prisma.brand.findUnique({ where: { id: brandId }, select: { id: true } }))) throw new BadRequestException('Brand not found.');
  }

  private async freeSlug(name: string, platform: string) {
    const base = slugify(name) || slugify(platform) || 'platform';
    for (let n = 1; n < 50; n++) {
      const slug = n === 1 ? base : `${base}-${n}`;
      if (RESERVED_SLUGS.includes(slug)) continue;
      const [hub, webhook] = await Promise.all([this.prisma.connector.findUnique({ where: { slug } }), this.prisma.customPlatform.findUnique({ where: { slug } })]);
      if (!hub && !webhook) return slug;
    }
    throw new BadRequestException('Choose another name.');
  }

  /** Checks the settings for the connector's kind and returns what is saved. */
  private settings(kind: Kind, input: ConnectorInput, old: StoredConfig = {}): StoredConfig {
    const c = input.config ?? {};
    const url = (value: string | null | undefined, label: string) => {
      if (!value) return null;
      try {
        const parsed = new URL(value.trim());
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error();
        return parsed.toString();
      } catch {
        throw new BadRequestException(`${label} is not a valid link.`);
      }
    };
    switch (kind) {
      case 'TELEGRAM':
        return { ...old, channel_id: c.channel_id?.trim() || null, open_url: url(c.open_url, 'The open link') };
      case 'EMAIL': {
        if (!c.host?.trim() || !c.user?.trim()) throw new BadRequestException('Write the mailbox server (such as imap.gmail.com) and the email address.');
        const same = old.host === c.host.trim() && old.user === c.user.trim();
        return {
          ...(same ? old : {}),
          host: c.host.trim().toLowerCase(),
          port: c.port || 993,
          secure: c.secure ?? true,
          user: c.user.trim(),
          folder: c.folder?.trim() || 'INBOX',
          sender_filter: c.sender_filter?.trim() || catalogEntry(input.platform)?.sender_filter || null,
          open_url: url(c.open_url, 'The open link') ?? catalogEntry(input.platform)?.open_url ?? null,
        };
      }
      case 'FEED': {
        const feed = url(c.feed_url, 'The feed address');
        if (!feed) throw new BadRequestException('Paste the RSS or Atom feed address.');
        if (!input.brand_id) throw new BadRequestException('Choose the brand this feed looks for.');
        const keywords = (c.keywords ?? []).map((word) => word.trim()).filter(Boolean).slice(0, 40);
        return { ...old, feed_url: feed, keywords, exclude: (c.exclude ?? []).map((w) => w.trim()).filter(Boolean).slice(0, 40), min_score: Math.max(0, Math.min(100, c.min_score ?? 40)) };
      }
      default:
        return { ...old, open_url: url(c.open_url, 'The open link') ?? catalogEntry(input.platform)?.open_url ?? null };
    }
  }

  private secretFor(kind: Kind, value: string | null | undefined, old: string | null): string | null {
    if (!value?.trim()) return old;
    const clean = value.trim();
    if (kind === 'TELEGRAM') {
      if (!/^\d{5,15}:[A-Za-z0-9_-]{30,}$/.test(clean)) throw new BadRequestException('This does not look like a Telegram bot token. Copy it again from @BotFather.');
      return encryptJson({ token: clean } satisfies ConnectorSecrets);
    }
    if (kind === 'EMAIL') return encryptJson({ password: clean } satisfies ConnectorSecrets);
    return old;
  }

  async create(input: ConnectorInput, actorId: string) {
    const entry = catalogEntry(input.platform);
    if (!entry || !['TELEGRAM', 'EMAIL', 'FEED', 'MANUAL'].includes(entry.kind)) {
      throw new BadRequestException(entry ? `${entry.title}: ${entry.note}` : 'Unknown platform.');
    }
    const kind = entry.kind as Kind;
    if (!entry.modes.includes(input.mode)) throw new BadRequestException(`${entry.title} allows only: ${entry.modes.join(', ')}.`);
    await this.checkBrand(input.brand_id);
    if (kind === 'TELEGRAM' && !input.secret) throw new BadRequestException('Paste the bot token from @BotFather.');
    if (kind === 'EMAIL' && !input.secret) throw new BadRequestException('Write the mailbox password (for Gmail: an app password).');
    const config = this.settings(kind, input);
    const row = await this.prisma.connector.create({
      data: {
        platform: entry.slug,
        slug: await this.freeSlug(input.name || entry.title, entry.slug),
        name: (input.name || entry.title).trim().slice(0, 60),
        kind,
        brand_id: input.brand_id,
        abilities: entry.abilities,
        mode: input.mode,
        enabled: input.enabled,
        config: config as Prisma.InputJsonValue,
        secrets_encrypted: this.secretFor(kind, input.secret, null),
        inbound_key: newKey(),
        max_length: entry.max_length || 4000,
        style_note: input.style_note?.trim() || null,
      },
      include: { brand: { select: { id: true, name: true, color: true } } },
    });
    await this.audit.record({ actorId, action: 'connector.created', entityType: 'connector', entityId: row.id, details: { platform: row.platform, mode: row.mode } });
    // A new Telegram bot is tested at once, so its webhook is set.
    const test = kind === 'TELEGRAM' || kind === 'FEED' ? await this.test(row.id, actorId).catch((error: unknown) => ({ ok: false, message: error instanceof Error ? error.message : 'Test failed.' })) : null;
    return { ...this.view(await this.row(row.id)), test };
  }

  async update(id: string, input: ConnectorInput, actorId: string) {
    const row = await this.row(id);
    const entry = catalogEntry(row.platform);
    const kind = row.kind as Kind;
    if (entry && !entry.modes.includes(input.mode)) throw new BadRequestException(`${entry.title} allows only: ${entry.modes.join(', ')}.`);
    await this.checkBrand(input.brand_id);
    const updated = await this.prisma.connector.update({
      where: { id },
      data: {
        name: input.name.trim().slice(0, 60) || row.name,
        brand_id: input.brand_id,
        mode: input.mode,
        enabled: input.enabled,
        config: this.settings(kind, { ...input, platform: row.platform }, row.config as StoredConfig) as Prisma.InputJsonValue,
        secrets_encrypted: this.secretFor(kind, input.secret, row.secrets_encrypted),
        style_note: input.style_note === undefined ? undefined : input.style_note?.trim() || null,
      },
    });
    await this.audit.record({ actorId, action: 'connector.updated', entityType: 'connector', entityId: id, details: { mode: updated.mode, enabled: updated.enabled } });
    return this.view(await this.row(id));
  }

  async remove(id: string, actorId: string) {
    const row = await this.row(id);
    if (row.kind === 'TELEGRAM') {
      const token = secretsOf(row.secrets_encrypted).token;
      if (token) await telegram(token, 'deleteWebhook', {}).catch(() => undefined);
    }
    await this.prisma.connector.delete({ where: { id } });
    await this.prisma.prospect.updateMany({ where: { connector_id: id }, data: { connector_id: null } });
    await this.audit.record({ actorId, action: 'connector.removed', entityType: 'connector', entityId: id, details: { platform: row.platform } });
    return { ok: true };
  }

  private async row(id: string) {
    const row = await this.prisma.connector.findUnique({ where: { id }, include: { brand: { select: { id: true, name: true, color: true } } } });
    if (!row) throw new NotFoundException('Platform not found.');
    return row;
  }

  // ---------- Test ----------

  /** Tries the connector once and says exactly what happened. */
  async test(id: string, actorId: string | null): Promise<{ ok: boolean; message: string }> {
    const row = await this.row(id);
    const config = row.config as StoredConfig;
    let result: { ok: boolean; message: string };
    try {
      if (row.kind === 'TELEGRAM') result = await this.testTelegram(row, config);
      else if (row.kind === 'EMAIL') result = await this.testMail(row);
      else if (row.kind === 'FEED') result = await this.testFeed(row);
      else result = { ok: true, message: `Nothing to connect. Use "Paste a message" when a client writes to you on ${row.name}.` };
    } catch (error) {
      result = { ok: false, message: error instanceof Error ? error.message : 'Test failed.' };
    }
    await this.prisma.connector.update({ where: { id }, data: { last_check_at: new Date(), last_error: result.ok ? null : result.message.slice(0, 300) } });
    await this.audit.record({ actorId, action: 'connector.tested', entityType: 'connector', entityId: id, details: result });
    return result;
  }

  private async testTelegram(row: ConnectorRow, config: StoredConfig) {
    const token = secretsOf(row.secrets_encrypted).token;
    if (!token) return { ok: false, message: 'The bot token is missing. Paste it again.' };
    const me = await telegram<{ username?: string; first_name?: string }>(token, 'getMe');
    const base = publicBaseUrl();
    const notes = [`Bot @${me.username ?? me.first_name} works.`];
    let ok = true;
    if (!base) {
      ok = false;
      notes.push('The public address is missing, so Telegram cannot send messages here. Start the tunnel (ngrok) and press Test again.');
    } else {
      const address = `${base}/api/public/connectors/${row.id}/telegram`;
      await telegram(token, 'setWebhook', { url: address, secret_token: row.inbound_key, allowed_updates: ['message'], drop_pending_updates: false });
      notes.push('Messages to the bot now come to the inbox.');
      config.webhook_url = address;
    }
    if (config.channel_id) {
      try {
        const chat = await telegram<{ title?: string }>(token, 'getChat', { chat_id: config.channel_id });
        notes.push(`Channel "${chat.title ?? config.channel_id}" found: listings can be posted there (make the bot an admin of the channel).`);
      } catch (error) {
        ok = false;
        notes.push(`Channel ${config.channel_id}: ${error instanceof Error ? error.message : 'not found'}. Add the bot to the channel as admin.`);
      }
    }
    await this.prisma.connector.update({ where: { id: row.id }, data: { config: { ...config, bot_username: me.username ?? null } as Prisma.InputJsonValue } });
    return { ok, message: notes.join(' ') };
  }

  private async testFeed(row: ConnectorRow) {
    const found = await this.readFeed(row);
    return { ok: true, message: `The feed has ${found.items} posts. ${found.matched} match the brand words, ${found.added} new ones were added to Client requests.` };
  }

  // ---------- Telegram in ----------

  /** POST /api/public/connectors/:id/telegram. Telegram sends the key back in X-Telegram-Bot-Api-Secret-Token. */
  async telegramInbound(id: string, key: string | undefined, update: unknown) {
    const row = await this.prisma.connector.findUnique({ where: { id } });
    if (!row || row.kind !== 'TELEGRAM' || !same(key, row.inbound_key)) throw new UnauthorizedException('Unknown bot or wrong key.');
    // Telegram retries anything that is not 200, so problems answer ok and are only noted.
    if (!row.enabled || row.mode === 'OFF') return { ok: true, ignored: 'off' };
    const message = readTelegramUpdate(update);
    if (!message) return { ok: true, ignored: 'not a private message' };
    const text = message.text || '[The client sent a photo on Telegram. Open Telegram to see it.]';
    await this.receive(row, {
      user_key: message.chat_id,
      name: message.handle ? `${message.user_name} (@${message.handle})` : message.user_name,
      text,
      message_key: `${row.slug}:in:${message.chat_id}:${message.message_id}`,
      sent_at: message.sent_at,
      open_url: message.handle ? `https://t.me/${message.handle}` : null,
    });
    return { ok: true };
  }

  // ---------- Saving a client message ----------

  /** Saves a client message like any chat. AUTO: the bot answers. APPROVE and ASSIST: the bot writes a draft. */
  async receive(row: ConnectorRow, message: Incoming) {
    if (message.message_key && (await this.prisma.leadMessage.findFirst({ where: { channel_message_id: message.message_key }, select: { id: true } }))) {
      return { duplicate: true as const };
    }
    const handle = `${row.slug}:${message.user_key.toLowerCase().slice(0, 150)}`;
    const now = message.sent_at;
    const saved = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.lead.findUnique({ where: { channel_handle: { channel: Channel.MANUAL, handle } } });
      const lead = existing
        ? await tx.lead.update({
            where: { id: existing.id },
            data: { last_message_at: now, last_client_message_at: now, last_message_preview: preview(message.text), name: existing.name ?? message.name, email: existing.email ?? message.email ?? undefined },
          })
        : await tx.lead.create({
            data: {
              channel: Channel.MANUAL,
              handle,
              name: message.name,
              email: message.email ?? null,
              language: detectLanguage(message.text),
              source_tag: row.slug,
              brand_id: row.brand_id ?? DEFAULT_BRAND_ID,
              last_message_at: now,
              last_client_message_at: now,
              last_message_preview: preview(message.text),
            },
          });
      const saved = await tx.leadMessage.create({
        data: {
          lead_id: lead.id,
          channel: Channel.MANUAL,
          direction: MessageDirection.IN,
          sender: MessageSender.CLIENT,
          text: message.text,
          channel_message_id: message.message_key,
          sent_at: now,
          delivery_state: DeliveryState.RECEIVED,
        },
      });
      return { leadId: lead.id, messageId: saved.id, optedOut: lead.opted_out };
    });
    await this.prisma.connector.update({ where: { id: row.id }, data: { last_in_at: new Date() } });
    this.realtime.leadChanged(saved.leadId);
    // Follow-ups, campaigns and quotes as for every chat; AUTO Telegram also gets the bot reply here.
    await this.leads.afterClientMessage(saved.leadId, saved.messageId).catch((error: unknown) => this.log.warn(`After message failed: ${error instanceof Error ? error.message : 'unknown'}`));
    if (row.mode !== 'AUTO' && !saved.optedOut) await this.makeDraft(row, saved.leadId, saved.messageId, message.open_url);
    return { lead_id: saved.leadId };
  }

  /** The bot writes the answer; a person sends it (Send for Telegram, Copy and open for the rest). */
  async makeDraft(row: { id: string; mode: string; config: unknown; platform: string }, leadId: string, messageId: string | null, openUrl: string | null) {
    const config = (row.config ?? {}) as StoredConfig;
    const open = openUrl ?? config.open_url ?? catalogEntry(row.platform)?.open_url ?? null;
    let text = '';
    let error: string | null = null;
    try {
      text = (await this.bot.draft(leadId)).text?.trim() ?? '';
      if (!text) error = 'The bot had nothing to say. Write the reply yourself.';
    } catch (problem) {
      error = problem instanceof Error ? problem.message.slice(0, 200) : 'The bot could not write a draft.';
    }
    // One waiting draft per chat: the newest replaces the older one.
    await this.prisma.replyDraft.updateMany({ where: { lead_id: leadId, status: 'WAITING' }, data: { status: 'DISCARDED', acted_at: new Date() } });
    const draft = await this.prisma.replyDraft.create({ data: { lead_id: leadId, connector_id: row.id, message_id: messageId, text, error, open_url: open } });
    this.realtime.leadChanged(leadId);
    return draft;
  }

  // ---------- Hand-only sites and pasted mails ----------

  /** "Paste a message": what a client wrote on LinkedIn, Fiverr or any site. */
  async pasteMessage(id: string, input: { name: string; handle?: string | null; text: string; open_url?: string | null }, user: AuthUser) {
    const row = await this.row(id);
    if (row.kind === 'FEED') throw new BadRequestException('A feed has no messages. Use Client requests, Add by hand.');
    const result = await this.receive(row, {
      user_key: (input.handle || input.name).replace(/^@/, ''),
      name: input.name,
      text: input.text,
      message_key: null,
      sent_at: new Date(),
      open_url: input.open_url ?? null,
    });
    await this.audit.record({ actorId: user.id, action: 'connector.message_pasted', entityType: 'connector', entityId: id, details: {} });
    return result;
  }

  /** A forwarded or pasted email goes the same way as one read from the mailbox. */
  async pasteMail(id: string, mail: { from: string; subject: string; text: string }, user: AuthUser) {
    const row = await this.row(id);
    if (row.kind !== 'EMAIL') throw new BadRequestException('This platform is not a mailbox.');
    const address = mail.from.match(/[^\s<>"]+@[^\s<>"]+/)?.[0] ?? mail.from;
    const name = mail.from.replace(/<[^>]*>/, '').replace(/"/g, '').trim();
    const result = await this.takeMail(row, { from_address: address, from_name: name && name !== address ? name : null, subject: mail.subject, text: mail.text, message_id: null, date: new Date() }, true);
    await this.audit.record({ actorId: user.id, action: 'connector.mail_pasted', entityType: 'connector', entityId: id, details: { taken: result.taken } });
    return result;
  }

  private async takeMail(row: ConnectorRow, mail: MailIn, force = false) {
    const config = row.config as StoredConfig;
    if (!force && !senderAllowed(mail.from_address, config.sender_filter)) return { taken: false, reason: 'Sender not in the filter.' };
    if (isNoise(mail)) return { taken: false, reason: 'Looks like an automatic mail (code, receipt or newsletter).' };
    const read = readMail(mail);
    const direct = !read.platform;
    const result = await this.receive(row, {
      user_key: direct ? mail.from_address : `${read.platform}-${read.client}`,
      name: read.client,
      text: mail.subject && !read.text.includes(mail.subject) ? `${mail.subject}\n\n${read.text}` : read.text,
      message_key: mail.message_id ? `${row.slug}:mail:${mail.message_id.slice(0, 200)}` : null,
      sent_at: mail.date,
      open_url: read.open_url ?? (direct ? `mailto:${mail.from_address}?subject=${encodeURIComponent(`Re: ${mail.subject}`)}` : null),
      email: direct ? mail.from_address.toLowerCase() : null,
    });
    return { taken: !('duplicate' in result), lead_id: 'lead_id' in result ? result.lead_id : null };
  }

  // ---------- Mailbox reading ----------

  private async imap(): Promise<{ ImapFlow: new (options: Record<string, unknown>) => ImapClient; simpleParser: (source: Buffer) => Promise<ParsedMail> } | null> {
    try {
      const flowName = 'imapflow';
      const parserName = 'mailparser';
      const flow = (await import(flowName)) as { ImapFlow: new (options: Record<string, unknown>) => ImapClient };
      const parser = (await import(parserName)) as { simpleParser: (source: Buffer) => Promise<ParsedMail> };
      return { ImapFlow: flow.ImapFlow, simpleParser: parser.simpleParser };
    } catch {
      return null;
    }
  }

  private async openMailbox(row: ConnectorRow) {
    const lib = await this.imap();
    if (!lib) throw new BadRequestException('The mail helper is not installed. In the api folder run: npm install imapflow mailparser');
    const config = row.config as StoredConfig;
    const password = secretsOf(row.secrets_encrypted).password;
    if (!config.host || !config.user || !password) throw new BadRequestException('The mailbox server, address or password is missing.');
    const client = new lib.ImapFlow({ host: config.host, port: config.port ?? 993, secure: config.secure ?? true, auth: { user: config.user, pass: password }, logger: false, socketTimeout: 30_000 });
    try {
      await client.connect();
    } catch (error) {
      const text = error instanceof Error ? `${error.message} ${(error as { responseText?: string }).responseText ?? ''}` : '';
      throw new BadRequestException(
        /auth|login|credential|password/i.test(text)
          ? 'The mailbox refused the login. For Gmail turn on 2-step verification and use an app password.'
          : `The mailbox server could not be reached (${text.trim().slice(0, 100) || 'no answer'}).`,
      );
    }
    return { client, lib, config };
  }

  private async testMail(row: ConnectorRow) {
    const { client, config } = await this.openMailbox(row);
    try {
      const status = await client.status(config.folder ?? 'INBOX', { messages: true, unseen: true });
      return { ok: true, message: `Mailbox works: ${status.messages ?? 0} mails in ${config.folder ?? 'INBOX'}, ${status.unseen ?? 0} unread. New mails from ${config.sender_filter || 'anyone'} become chats.` };
    } finally {
      await client.logout().catch(() => undefined);
    }
  }

  /** Every 2 minutes: new mails of the last 3 days that match the sender filter become chats with a draft. */
  async pollMail() {
    const rows = await this.prisma.connector.findMany({ where: { kind: 'EMAIL', enabled: true, mode: { not: 'OFF' } } });
    for (const row of rows) {
      if (this.busy.has(row.id)) continue;
      this.busy.add(row.id);
      try {
        await this.readMailbox(row);
      } catch (error) {
        await this.prisma.connector.update({ where: { id: row.id }, data: { last_error: (error instanceof Error ? error.message : 'Mailbox failed.').slice(0, 300), last_check_at: new Date() } });
      } finally {
        this.busy.delete(row.id);
      }
    }
  }

  private async readMailbox(row: ConnectorRow) {
    const { client, lib, config } = await this.openMailbox(row);
    let taken = 0;
    try {
      const lock = await client.getMailboxLock(config.folder ?? 'INBOX');
      try {
        const validity = String((client.mailbox && client.mailbox.uidValidity) ?? '');
        const last = validity && validity === config.uid_validity ? (config.last_uid ?? 0) : 0;
        const found = await client.search({ since: new Date(Date.now() - 3 * 86_400_000) }, { uid: true });
        const uids = (Array.isArray(found) ? found : []).filter((uid) => uid > last).sort((a, b) => a - b).slice(0, 30);
        let highest = last;
        for (const uid of uids) {
          const message = await client.fetchOne(String(uid), { source: true }, { uid: true });
          highest = Math.max(highest, uid);
          if (!message || !message.source) continue;
          const parsed = await lib.simpleParser(message.source);
          const from = parsed.from?.value?.[0];
          if (!from?.address || from.address.toLowerCase() === (config.user ?? '').toLowerCase()) continue;
          const result = await this.takeMail(row, {
            from_address: from.address,
            from_name: from.name || null,
            subject: parsed.subject ?? '',
            text: parsed.text ?? '',
            message_id: parsed.messageId ?? `uid-${validity}-${uid}`,
            date: parsed.date ?? new Date(),
          });
          if (result.taken) taken++;
        }
        await this.prisma.connector.update({ where: { id: row.id }, data: { config: { ...config, last_uid: highest, uid_validity: validity } as Prisma.InputJsonValue, last_check_at: new Date(), last_error: null } });
      } finally {
        lock.release();
      }
    } finally {
      await client.logout().catch(() => undefined);
    }
    return taken;
  }

  // ---------- Feeds ----------

  async pollFeeds() {
    const rows = await this.prisma.connector.findMany({ where: { kind: 'FEED', enabled: true, mode: 'WATCH' } });
    for (const row of rows) {
      await this.readFeed(row).catch(async (error: unknown) => {
        await this.prisma.connector.update({ where: { id: row.id }, data: { last_error: (error instanceof Error ? error.message : 'Feed failed.').slice(0, 300), last_check_at: new Date() } });
      });
    }
  }

  /** Reads the feed once and adds matching posts to Client requests (the same list as the radar). */
  async readFeed(row: ConnectorRow) {
    const config = row.config as StoredConfig;
    if (!config.feed_url) throw new BadRequestException('The feed address is missing.');
    if (!row.brand_id) throw new BadRequestException('Choose the brand this feed looks for.');
    const page = await fetchText(config.feed_url, 'application/rss+xml,application/atom+xml,application/xml,text/xml');
    const items = parseFeed(page.text);
    if (!items.length) throw new BadRequestException('No posts found. Is this an RSS or Atom feed address?');
    let keywords = config.keywords ?? [];
    if (!keywords.length) {
      const profile = await this.prisma.prospectProfile.findUnique({ where: { brand_id: row.brand_id }, select: { keywords: true } });
      keywords = profile?.keywords ?? [];
    }
    if (!keywords.length) throw new BadRequestException('Add the words to look for (or fill the brand words in Interested People).');
    const rules = { keywords, exclude: config.exclude ?? [], countries: [], min_score: config.min_score ?? 40 };
    const rows: Prisma.ProspectCreateManyInput[] = [];
    for (const item of items) {
      const scored = scoreFeedItem(item, rules);
      if (!scored) continue;
      rows.push({
        brand_id: row.brand_id,
        source: 'FEED',
        external_id: `${row.id}:${item.id}`.slice(0, 300),
        author: (item.author || row.name).slice(0, 120),
        author_url: null,
        title: item.title || null,
        text: item.text || item.title,
        url: item.url.slice(0, 500),
        community: row.name.slice(0, 120),
        budget_text: scored.budget_text,
        budget_min: scored.budget_min,
        countries: scored.countries,
        matched: scored.matched,
        score: scored.score,
        posted_at: item.posted_at,
        connector_id: row.id,
      });
    }
    const added = rows.length ? (await this.prisma.prospect.createMany({ data: rows, skipDuplicates: true })).count : 0;
    await this.prisma.connector.update({ where: { id: row.id }, data: { last_check_at: new Date(), last_error: null, ...(added ? { last_in_at: new Date() } : {}) } });
    return { items: items.length, matched: rows.length, added };
  }

  // ---------- Drafts ----------

  async drafts(query: { connector_id?: string; brand_id?: string; status?: string }) {
    const rows = await this.prisma.replyDraft.findMany({
      where: {
        status: query.status ?? 'WAITING',
        ...(query.connector_id ? { connector_id: query.connector_id } : {}),
        ...(query.brand_id ? { lead: { brand_id: query.brand_id } } : {}),
      },
      orderBy: { created_at: 'desc' },
      take: 100,
      include: {
        lead: { select: { id: true, name: true, handle: true, brand_id: true, last_message_preview: true } },
        connector: { select: { id: true, name: true, platform: true, kind: true, mode: true } },
      },
    });
    const ids = rows.map((row) => row.message_id).filter((id): id is string => !!id);
    const messages = ids.length ? await this.prisma.leadMessage.findMany({ where: { id: { in: ids } }, select: { id: true, text: true } }) : [];
    return rows.map((row) => ({
      ...row,
      client_text: messages.find((message) => message.id === row.message_id)?.text ?? row.lead.last_message_preview,
      stale: Date.now() - row.created_at.getTime() > 24 * 3_600_000,
      can_send: row.connector?.kind === 'TELEGRAM',
    }));
  }

  /** Send (Telegram) or mark as sent by hand (Copy and open). The chat keeps a record either way. */
  async actOnDraft(id: string, action: 'send' | 'copied' | 'discard', text: string | undefined, user: AuthUser) {
    const draft = await this.prisma.replyDraft.findUnique({ where: { id }, include: { lead: true, connector: true } });
    if (!draft) throw new NotFoundException('Draft not found.');
    if (draft.status !== 'WAITING') throw new BadRequestException('This draft was already handled.');
    const body = (text ?? draft.text).trim();
    if (action === 'discard') {
      await this.prisma.replyDraft.update({ where: { id }, data: { status: 'DISCARDED', acted_by: user.id, acted_at: new Date() } });
      return { ok: true };
    }
    if (!body) throw new BadRequestException('Write the reply first.');
    if (draft.lead.opted_out) throw new BadRequestException('This client asked not to be contacted.');
    let channelMessageId: string | undefined;
    if (action === 'send') {
      if (draft.connector?.kind !== 'TELEGRAM') throw new BadRequestException('This platform does not allow sending from here. Copy the reply and send it there.');
      const to = (draft.lead.handle ?? '').slice((draft.connector.slug ?? '').length + 1);
      channelMessageId = (await sendViaConnector(this.prisma, draft.connector.id, to, { kind: 'text', text: body })).channel_message_id;
    }
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.leadMessage.create({
        data: {
          lead_id: draft.lead_id,
          channel: draft.lead.channel,
          direction: MessageDirection.OUT,
          sender: MessageSender.HUMAN,
          text: body,
          channel_message_id: channelMessageId,
          sent_at: now,
          delivery_state: action === 'send' ? DeliveryState.SENT : DeliveryState.QUEUED,
        },
      }),
      this.prisma.lead.update({ where: { id: draft.lead_id }, data: { last_message_at: now, last_message_preview: preview(body) } }),
      this.prisma.replyDraft.update({ where: { id }, data: { status: action === 'send' ? 'SENT' : 'COPIED', text: body, acted_by: user.id, acted_at: now } }),
    ]);
    await this.audit.record({ actorId: user.id, action: action === 'send' ? 'connector.draft_sent' : 'connector.draft_copied', entityType: 'lead', entityId: draft.lead_id, details: { draft_id: id } });
    this.realtime.leadChanged(draft.lead_id);
    return { ok: true };
  }

  async redraft(id: string) {
    const draft = await this.prisma.replyDraft.findUnique({ where: { id }, include: { connector: true } });
    if (!draft || draft.status !== 'WAITING') throw new NotFoundException('Draft not found.');
    const fresh = await this.bot.draft(draft.lead_id).catch((error: unknown) => {
      throw new BadRequestException(error instanceof Error ? error.message : 'The bot could not write a draft.');
    });
    return this.prisma.replyDraft.update({ where: { id }, data: { text: fresh.text ?? '', error: null } });
  }
}

function same(given: string | undefined, expected: string) {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

interface ImapClient {
  connect(): Promise<void>;
  logout(): Promise<void>;
  status(path: string, query: Record<string, boolean>): Promise<{ messages?: number; unseen?: number }>;
  getMailboxLock(path: string): Promise<{ release(): void }>;
  mailbox?: { uidValidity?: bigint | number | string } | false;
  search(query: Record<string, unknown>, options: { uid: boolean }): Promise<number[] | false>;
  fetchOne(range: string, query: Record<string, boolean>, options: { uid: boolean }): Promise<{ source?: Buffer } | false>;
}

interface ParsedMail {
  from?: { value?: { address?: string; name?: string }[] };
  subject?: string;
  text?: string;
  messageId?: string;
  date?: Date;
}
