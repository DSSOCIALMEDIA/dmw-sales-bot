import { BadGatewayException, BadRequestException, ConflictException, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Channel, Prisma } from '@prisma/client';
import { createHmac, timingSafeEqual } from 'crypto';
import { decryptJson, encryptJson } from '../common/crypto';
import { PrismaService } from '../prisma/prisma.service';
import { ChannelAdapter, InboundAttachment, InboundEvent, OutboundMessage, SendOptions, WindowState } from './channel.types';

export const META_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Meta allows a person (never the bot) to answer for 7 days with the HUMAN_AGENT tag, once Meta approves it. */
export const HUMAN_AGENT_MS = 7 * 24 * 60 * 60 * 1000;
export const COMMENT_REPLY_MS = 7 * 24 * 60 * 60 * 1000;
const REFRESH_BEFORE_MS = 10 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface MetaPublic {
  account_id?: string;
  graph_version?: string;
  human_agent_approved?: boolean;
  token_expires_at?: string | null;
  token_saved_at?: string | null;
}

export interface MetaSecrets {
  access_token?: string;
  app_secret?: string;
  verify_token?: string;
}

export interface MetaSettingsInput {
  enabled: boolean;
  account_id: string;
  graph_version: string;
  human_agent_approved: boolean;
  access_token?: string;
  app_secret?: string;
  verify_token?: string;
}

interface MetaMessaging {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: {
    mid?: string;
    text?: string;
    is_echo?: boolean;
    is_deleted?: boolean;
    attachments?: { type?: string; payload?: { url?: string } }[];
  };
  postback?: { mid?: string; title?: string; payload?: string };
  delivery?: { mids?: string[]; watermark?: number };
  read?: { mid?: string; watermark?: number };
}

interface MetaPayload {
  object?: string;
  entry?: {
    id?: string;
    time?: number;
    messaging?: MetaMessaging[];
    changes?: { field?: string; value?: { id?: string; text?: string; from?: { id?: string; username?: string }; media?: { id?: string } } }[];
  }[];
}

/** Instagram and Messenger share almost everything: one base, two small adapters. */
@Injectable()
abstract class MetaAdapter implements ChannelAdapter {
  abstract readonly channel: Channel;
  abstract readonly label: string;
  protected abstract readonly defaultVersion: string;
  protected abstract readonly object: string;
  /** The Graph host for this token. */
  protected abstract hostFor(token: string): string;
  /** Instagram user tokens last 60 days and must be refreshed. Page and system user tokens do not. */
  protected abstract isRefreshable(token: string | undefined): boolean;
  /** Unified Login tokens need each account subscribed to the app's webhooks once. */
  protected needsSubscribe(_token: string): boolean {
    return false;
  }

  constructor(protected readonly prisma: PrismaService) {}

  protected async connection() {
    const row = await this.prisma.channelConnection.findUnique({ where: { channel: this.channel } });
    return {
      row,
      config: (row?.public_config ?? {}) as MetaPublic,
      secrets: row?.secrets_encrypted ? decryptJson<MetaSecrets>(row.secrets_encrypted) : ({} as MetaSecrets),
    };
  }

  /**
   * Phase 11: the account to send from. A connected account (Brands page) has its own token and ID.
   * Without one, the main account from Settings, Channels is used, as before.
   */
  protected async credentials(accountId?: string | null) {
    const { row, config, secrets } = await this.connection();
    const version = config.graph_version || this.defaultVersion;
    if (!accountId) {
      return { enabled: Boolean(row?.enabled), external_id: config.account_id ?? '', token: secrets.access_token ?? '', version, label: this.label };
    }
    const account = await this.prisma.channelAccount.findUnique({ where: { id: accountId } });
    if (!account || account.channel !== this.channel) throw new BadRequestException('This account is no longer connected.');
    const accountSecrets = decryptJson<{ access_token?: string }>(account.secrets_encrypted);
    return { enabled: account.enabled && Boolean(row?.enabled), external_id: account.external_id, token: accountSecrets.access_token ?? '', version, label: `${this.label} (${account.label})` };
  }

  /** Phase 11: checks a new account's token, and turns on its messages for Unified Login tokens. */
  async checkAccount(externalId: string, token: string) {
    const { config } = await this.connection();
    const fields = this.channel === Channel.INSTAGRAM ? 'id,username,name' : 'id,name';
    const account = await this.graph<{ id?: string; name?: string; username?: string }>(`${encodeURIComponent(externalId)}?fields=${fields}`, token, config.graph_version);
    if (this.channel === Channel.INSTAGRAM && this.needsSubscribe(token)) {
      await this.graph(`${encodeURIComponent(externalId)}/subscribed_apps?subscribed_fields=messages,comments`, token, config.graph_version, { method: 'POST' });
    }
    if (this.channel === Channel.MESSENGER) {
      await this.graph(`${encodeURIComponent(externalId)}/subscribed_apps?subscribed_fields=messages,messaging_postbacks,message_reads,message_deliveries`, token, config.graph_version, { method: 'POST' });
    }
    return account;
  }

  /** Phase 11: Graph calls for the Brands page (connect with Instagram). */
  async graphCall<T>(path: string, token: string, init?: RequestInit) {
    const { config } = await this.connection();
    return this.graph<T>(path, token, config.graph_version, init);
  }

  async status() {
    const { row, config, secrets } = await this.connection();
    const expires = config.token_expires_at ? new Date(config.token_expires_at) : null;
    return {
      channel: this.channel,
      enabled: row?.enabled ?? false,
      account_id: config.account_id ?? '',
      graph_version: config.graph_version ?? this.defaultVersion,
      human_agent_approved: config.human_agent_approved ?? false,
      has_access_token: Boolean(secrets.access_token),
      has_app_secret: Boolean(secrets.app_secret),
      has_verify_token: Boolean(secrets.verify_token),
      token_refreshable: this.isRefreshable(secrets.access_token),
      token_expires_at: expires,
      token_days_left: expires ? Math.floor((expires.getTime() - Date.now()) / DAY_MS) : null,
      last_webhook_at: row?.last_webhook_at ?? null,
      last_error: row?.last_error ?? null,
      webhook_path: `/api/webhooks/${this.channel === Channel.INSTAGRAM ? 'instagram' : 'messenger'}`,
    };
  }

  /** Blank secret fields keep the saved value. */
  async save(input: MetaSettingsInput, actorId: string) {
    const { config, secrets } = await this.connection();
    const newToken = Boolean(input.access_token) && input.access_token !== secrets.access_token;
    const merged: MetaSecrets = {
      access_token: input.access_token || secrets.access_token,
      app_secret: input.app_secret || secrets.app_secret,
      verify_token: input.verify_token || secrets.verify_token,
    };
    const public_config: MetaPublic = {
      account_id: input.account_id,
      graph_version: input.graph_version || this.defaultVersion,
      human_agent_approved: input.human_agent_approved,
      // A pasted token has an unknown age. It is refreshed after one day, which also tells us its expiry.
      token_saved_at: newToken ? new Date().toISOString() : (config.token_saved_at ?? null),
      token_expires_at: newToken ? null : (config.token_expires_at ?? null),
    };
    const data = {
      enabled: input.enabled,
      public_config: public_config as Prisma.InputJsonObject,
      secrets_encrypted: encryptJson(merged),
      updated_by_id: actorId,
      last_error: null,
    };
    await this.prisma.channelConnection.upsert({ where: { channel: this.channel }, create: { channel: this.channel, ...data }, update: data });
  }

  async verifyChallenge(mode?: string, token?: string): Promise<boolean> {
    const { secrets } = await this.connection();
    return mode === 'subscribe' && Boolean(token) && safeEqual(token ?? '', secrets.verify_token ?? '');
  }

  async verifySignature(rawBody: Buffer | undefined, header: string | undefined): Promise<boolean> {
    const { secrets } = await this.connection();
    if (!rawBody || !header?.startsWith('sha256=') || !secrets.app_secret) return false;
    const expected = createHmac('sha256', secrets.app_secret).update(rawBody).digest('hex');
    return safeEqual(header.slice(7), expected);
  }

  receive(payload: unknown): InboundEvent[] {
    const body = payload as MetaPayload;
    if (body.object && body.object !== this.object) return [];
    const events: InboundEvent[] = [];
    for (const entry of body.entry ?? []) {
      const own = entry.id;
      for (const item of entry.messaging ?? []) {
        const at = toDate(item.timestamp ?? entry.time);
        const message = item.message;
        if (message?.mid && !message.is_deleted) {
          const echo = Boolean(message.is_echo) || (Boolean(own) && item.sender?.id === own);
          const client = echo ? item.recipient?.id : item.sender?.id;
          if (!client) continue;
          events.push({
            type: 'message',
            account: own,
            channel_message_id: message.mid,
            from: client,
            text: message.text,
            attachments: (message.attachments ?? []).flatMap((file): InboundAttachment[] =>
              file.payload?.url ? [{ kind: file.type ?? 'file', url: file.payload.url }] : [],
            ),
            sent_at: at,
            echo,
          });
          continue;
        }
        if (item.postback && item.sender?.id) {
          events.push({
            type: 'message',
            account: own,
            channel_message_id: item.postback.mid ?? `postback:${item.sender.id}:${at.getTime()}`,
            from: item.sender.id,
            text: item.postback.title ?? item.postback.payload,
            attachments: [],
            sent_at: at,
          });
        }
        for (const mid of item.delivery?.mids ?? []) events.push({ type: 'status', channel_message_id: mid, state: 'DELIVERED' });
        if (item.read?.mid) events.push({ type: 'status', channel_message_id: item.read.mid, state: 'READ' });
        else if (item.read?.watermark && item.sender?.id) events.push({ type: 'read_all', from: item.sender.id, until: new Date(item.read.watermark) });
      }
      for (const change of entry.changes ?? []) {
        const value = change.value;
        // Comments by the account itself (our own replies) are not leads.
        if (change.field !== 'comments' || !value?.id || !value.from?.id || value.from.id === own) continue;
        events.push({
          type: 'message',
          account: own,
          channel_message_id: `comment:${value.id}`,
          from: value.from.id,
          name: value.from.username,
          text: value.text,
          attachments: [],
          sent_at: toDate(entry.time),
          comment: { id: value.id, media_id: value.media?.id },
        });
      }
    }
    return events;
  }

  /**
   * Free replies only within 24 hours of the client's last message. After that only a person may reply,
   * with the HUMAN_AGENT tag, for 7 days, and only if Meta approved the tag. The bot never uses it.
   */
  windowState(lastClientMessageAt: Date | null, human = false, humanAgentApproved = false): WindowState {
    const age = lastClientMessageAt ? Date.now() - lastClientMessageAt.getTime() : Infinity;
    if (age < META_WINDOW_MS) {
      return { can_reply: true, needs_template: false, expires_at: new Date(Date.now() - age + META_WINDOW_MS), reason: null };
    }
    if (human && humanAgentApproved && age < HUMAN_AGENT_MS) {
      return {
        can_reply: true,
        needs_template: false,
        expires_at: new Date(Date.now() - age + HUMAN_AGENT_MS),
        reason: 'The 24 hour window is closed. Your reply is sent with the human agent tag.',
      };
    }
    return {
      can_reply: false,
      needs_template: false,
      expires_at: null,
      reason: `The 24 hour ${this.label} window is closed. Wait for the client to write again.`,
    };
  }

  async humanAgentApproved() {
    return (await this.connection()).config.human_agent_approved === true;
  }

  async send(to: string, message: OutboundMessage, options: SendOptions = {}) {
    if (message.kind === 'template') throw new BadRequestException(`Templates are for WhatsApp only.`);
    if (message.kind === 'image' && options.comment_id) throw new BadRequestException('A picture cannot be the private reply to a comment.');
    const from = await this.credentials(options.account_id);
    if (!from.enabled || !from.external_id || !from.token) {
      throw new BadRequestException(`${from.label} is not connected or is turned off. Open Settings, Channels or Brands.`);
    }
    const body: Record<string, unknown> = {
      recipient: options.comment_id ? { comment_id: options.comment_id } : { id: to },
      message: message.kind === 'image' ? { attachment: { type: 'image', payload: { url: message.url } } } : { text: message.text.slice(0, 1000) },
    };
    if (this.channel === Channel.MESSENGER && !options.comment_id) {
      body['messaging_type'] = options.human ? 'MESSAGE_TAG' : 'RESPONSE';
      if (options.human) body['tag'] = 'HUMAN_AGENT';
    } else if (options.human && !options.comment_id) {
      body['tag'] = 'HUMAN_AGENT';
    }
    const result = await this.graph<{ message_id?: string }>(`${from.external_id}/messages`, from.token, from.version, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    });
    if (!result.message_id) throw new BadGatewayException(`${this.label} did not confirm the message.`);
    return { channel_message_id: result.message_id };
  }

  /** Best effort: the client's name for the inbox. */
  async profileName(id: string, accountId?: string | null): Promise<string | undefined> {
    try {
      const from = await this.credentials(accountId);
      if (!from.token) return undefined;
      const fields = this.channel === Channel.INSTAGRAM ? 'name,username' : 'first_name,last_name';
      const p = await this.graph<{ name?: string; username?: string; first_name?: string; last_name?: string }>(
        `${encodeURIComponent(id)}?fields=${fields}`,
        from.token,
        from.version,
      );
      return p.name || p.username || [p.first_name, p.last_name].filter(Boolean).join(' ') || undefined;
    } catch {
      return undefined;
    }
  }

  /** Meta file links expire, so files are copied at once. Only Meta CDN https links are fetched. */
  async download(url: string) {
    let host = '';
    try {
      const parsed = new URL(url);
      host = parsed.protocol === 'https:' ? parsed.hostname : '';
    } catch {
      host = '';
    }
    const allowed = /(^|\.)(fbcdn\.net|cdninstagram\.com|fbsbx\.com|facebook\.com|instagram\.com)$/.test(host) || process.env.META_MEDIA_ANY_HOST === 'true';
    if (!allowed) throw new BadRequestException('This file link is not from Meta.');
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new BadGatewayException('This file could not be downloaded.');
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length > 10 * 1024 * 1024) throw new BadRequestException('This file is larger than 10 MB.');
    return { mime_type: (response.headers.get('content-type') ?? 'application/octet-stream').split(';')[0].trim(), data };
  }

  async testConnection() {
    const { config, secrets } = await this.connection();
    if (!config.account_id || !secrets.access_token) throw new BadRequestException('Save the account ID and access token first.');
    const fields = this.channel === Channel.INSTAGRAM ? 'id,username,name' : 'id,name';
    const account = await this.graph<{ id?: string; name?: string; username?: string }>(`${config.account_id}?fields=${fields}`, secrets.access_token, config.graph_version);
    if (this.needsSubscribe(secrets.access_token)) {
      try {
        await this.graph(`${config.account_id}/subscribed_apps?subscribed_fields=messages,comments`, secrets.access_token, config.graph_version, { method: 'POST' });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown error';
        throw new BadGatewayException(`Connected as ${account.username ?? account.name ?? account.id}, but turning on messages failed: ${message}`);
      }
    }
    return account;
  }

  /** Instagram tokens: refreshed when 10 days are left, or one day after a new token was pasted. */
  async refreshIfDue(force = false) {
    const { row, config, secrets } = await this.connection();
    if (!row || !secrets.access_token || !this.isRefreshable(secrets.access_token)) return null;
    const expires = config.token_expires_at ? new Date(config.token_expires_at).getTime() : null;
    const saved = config.token_saved_at ? new Date(config.token_saved_at).getTime() : 0;
    const due = force || (expires ? expires - Date.now() < REFRESH_BEFORE_MS : Date.now() - saved > DAY_MS);
    if (!due) return null;
    try {
      const base = process.env.INSTAGRAM_API_BASE ?? 'https://graph.instagram.com';
      const response = await fetch(`${base}/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(secrets.access_token)}`, {
        signal: AbortSignal.timeout(15_000),
      });
      const body = (await response.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: { message?: string } };
      if (!response.ok || !body.access_token) throw new Error(body.error?.message ?? 'Instagram did not refresh the token.');
      const next: MetaPublic = {
        ...config,
        token_saved_at: new Date().toISOString(),
        token_expires_at: new Date(Date.now() + (body.expires_in ?? 60 * 86400) * 1000).toISOString(),
      };
      await this.prisma.channelConnection.update({
        where: { channel: this.channel },
        data: { public_config: next as Prisma.InputJsonObject, secrets_encrypted: encryptJson({ ...secrets, access_token: body.access_token }), last_error: null },
      });
      return next.token_expires_at;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Token refresh failed.';
      await this.prisma.channelConnection.update({ where: { channel: this.channel }, data: { last_error: `Token refresh: ${message}`.slice(0, 300) } });
      if (force) throw new ConflictException(message);
      return null;
    }
  }

  async markWebhook(error: string | null = null) {
    await this.prisma.channelConnection.updateMany({ where: { channel: this.channel }, data: { last_webhook_at: new Date(), last_error: error } });
  }

  protected async graph<T>(path: string, token: string, version: string | undefined, init: RequestInit = {}): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.hostFor(token)}/${version || this.defaultVersion}/${path}`, {
        ...init,
        headers: { ...init.headers, Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new BadGatewayException(`${this.label} could not be reached.`);
    }
    const body = (await response.json().catch(() => ({}))) as T & { error?: { message?: string } };
    if (!response.ok) throw new BadGatewayException(body.error?.message ?? `${this.label} rejected this request.`);
    return body;
  }
}

/** True for an Instagram Login user token (starts with IG). Unified Login system user tokens start with EAA. */
export function isInstagramLoginToken(token: string | undefined): boolean {
  return /^IG/.test((token ?? '').trim());
}

/**
 * Instagram. Two kinds of token work:
 * Instagram Login (IG... token, graph.instagram.com, refreshed every 60 days) and
 * Unified Login (EAA... system user token, graph.facebook.com, no refresh, account subscribed on Test).
 */
@Injectable()
export class InstagramAdapter extends MetaAdapter {
  readonly channel = Channel.INSTAGRAM;
  readonly label = 'Instagram';
  protected readonly defaultVersion = 'v24.0';
  protected readonly object = 'instagram';
  protected hostFor(token: string) {
    return isInstagramLoginToken(token)
      ? (process.env.INSTAGRAM_API_BASE ?? 'https://graph.instagram.com')
      : (process.env.GRAPH_API_BASE ?? 'https://graph.facebook.com');
  }
  protected isRefreshable(token: string | undefined) {
    return isInstagramLoginToken(token);
  }
  protected needsSubscribe(token: string) {
    return !isInstagramLoginToken(token);
  }
}

/** Messenger Platform (graph.facebook.com, Page access token). */
@Injectable()
export class MessengerAdapter extends MetaAdapter {
  readonly channel = Channel.MESSENGER;
  readonly label = 'Messenger';
  protected readonly defaultVersion = 'v24.0';
  protected readonly object = 'page';
  protected hostFor() {
    return process.env.GRAPH_API_BASE ?? 'https://graph.facebook.com';
  }
  protected isRefreshable() {
    return false;
  }
}

/** Checks the Instagram token once a day so it never expires. */
@Injectable()
export class MetaTokenRefresher implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(MetaTokenRefresher.name);
  private timer?: NodeJS.Timeout;

  constructor(private readonly instagram: InstagramAdapter) {}

  onApplicationBootstrap() {
    const every = Number(process.env.TOKEN_REFRESH_TICK_MS ?? 6 * 60 * 60 * 1000);
    this.timer = setInterval(() => void this.run(), every);
    setTimeout(() => void this.run(), 30_000).unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private async run() {
    const done = await this.instagram.refreshIfDue().catch(() => null);
    if (done) this.logger.log(`Instagram token refreshed, valid until ${done}`);
  }
}

/** Meta sends seconds in some events and milliseconds in others. */
function toDate(time: number | undefined) {
  if (!time) return new Date();
  return new Date(time < 1e12 ? time * 1000 : time);
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}
