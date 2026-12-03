import { BadGatewayException, BadRequestException, Injectable } from '@nestjs/common';
import { Channel, Prisma } from '@prisma/client';
import { createHmac, timingSafeEqual } from 'crypto';
import { decryptJson, encryptJson } from '../common/crypto';
import { PrismaService } from '../prisma/prisma.service';
import {
  ChannelAdapter,
  InboundAttachment,
  InboundEvent,
  OutboundMessage,
  WindowState,
} from './channel.types';

const GRAPH_BASE = process.env.GRAPH_API_BASE ?? 'https://graph.facebook.com';
const WINDOW_MS = 24 * 60 * 60 * 1000;
const MEDIA_TYPES = ['image', 'document', 'audio', 'video', 'sticker'] as const;

export interface WhatsAppPublic {
  phone_number_id?: string;
  business_account_id?: string;
  graph_version?: string;
}

export interface WhatsAppSecrets {
  access_token?: string;
  app_secret?: string;
  verify_token?: string;
}

export type WhatsAppSettingsInput = WhatsAppPublic & WhatsAppSecrets & { enabled: boolean };

interface WaMessage {
  id: string;
  from: string;
  timestamp?: string;
  type?: string;
  text?: { body?: string };
  button?: { text?: string };
  interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } };
  [media: string]: unknown;
}

interface WaPayload {
  entry?: {
    changes?: {
      field?: string;
      value?: {
        contacts?: { wa_id?: string; profile?: { name?: string } }[];
        messages?: WaMessage[];
        statuses?: { id: string; status: string; errors?: { title?: string; message?: string }[] }[];
      };
    }[];
  }[];
}

@Injectable()
export class WhatsAppAdapter implements ChannelAdapter {
  readonly channel = Channel.WHATSAPP;

  constructor(private readonly prisma: PrismaService) {}

  private async connection() {
    const row = await this.prisma.channelConnection.findUnique({ where: { channel: this.channel } });
    return {
      row,
      config: (row?.public_config ?? {}) as WhatsAppPublic,
      secrets: row?.secrets_encrypted ? decryptJson<WhatsAppSecrets>(row.secrets_encrypted) : {},
    };
  }

  async status() {
    const { row, config, secrets } = await this.connection();
    return {
      channel: this.channel,
      enabled: row?.enabled ?? false,
      phone_number_id: config.phone_number_id ?? '',
      business_account_id: config.business_account_id ?? '',
      graph_version: config.graph_version ?? 'v24.0',
      has_access_token: Boolean(secrets.access_token),
      has_app_secret: Boolean(secrets.app_secret),
      has_verify_token: Boolean(secrets.verify_token),
      last_webhook_at: row?.last_webhook_at ?? null,
      last_error: row?.last_error ?? null,
      webhook_path: '/api/webhooks/whatsapp',
    };
  }

  /** Blank secret fields keep the saved value. */
  async save(input: WhatsAppSettingsInput, actorId: string) {
    const { secrets } = await this.connection();
    const merged: WhatsAppSecrets = {
      access_token: input.access_token || secrets.access_token,
      app_secret: input.app_secret || secrets.app_secret,
      verify_token: input.verify_token || secrets.verify_token,
    };
    const public_config = {
      phone_number_id: input.phone_number_id,
      business_account_id: input.business_account_id,
      graph_version: input.graph_version || 'v24.0',
    } as Prisma.InputJsonObject;
    const data = {
      enabled: input.enabled,
      public_config,
      secrets_encrypted: encryptJson(merged),
      updated_by_id: actorId,
      last_error: null,
    };
    await this.prisma.channelConnection.upsert({
      where: { channel: this.channel },
      create: { channel: this.channel, ...data },
      update: data,
    });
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
    const events: InboundEvent[] = [];
    for (const entry of (payload as WaPayload).entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = change.value;
        if (!value) continue;
        for (const message of value.messages ?? []) {
          const contact = value.contacts?.find((item) => item.wa_id === message.from);
          events.push({
            type: 'message',
            channel_message_id: message.id,
            from: message.from,
            name: contact?.profile?.name,
            text: messageText(message),
            attachments: messageAttachments(message),
            sent_at: message.timestamp ? new Date(Number(message.timestamp) * 1000) : new Date(),
          });
        }
        for (const status of value.statuses ?? []) {
          const state = status.status.toUpperCase();
          if (state === 'SENT' || state === 'DELIVERED' || state === 'READ' || state === 'FAILED') {
            events.push({
              type: 'status',
              channel_message_id: status.id,
              state,
              error: status.errors?.[0]?.message ?? status.errors?.[0]?.title,
            });
          }
        }
      }
    }
    return events;
  }

  windowState(lastClientMessageAt: Date | null): WindowState {
    const expires = lastClientMessageAt ? new Date(lastClientMessageAt.getTime() + WINDOW_MS) : null;
    const open = Boolean(expires && expires.getTime() > Date.now());
    return {
      can_reply: true,
      needs_template: !open,
      expires_at: open ? expires : null,
      reason: open ? null : 'The 24 hour window is closed. Only an approved template can be sent.',
    };
  }

  async send(to: string, message: OutboundMessage) {
    const { row, config, secrets } = await this.connection();
    if (!row?.enabled || !config.phone_number_id || !secrets.access_token) {
      throw new BadRequestException('WhatsApp is not connected. Open Settings, Channels.');
    }
    const body =
      message.kind === 'text'
        ? { messaging_product: 'whatsapp', to, type: 'text', text: { body: message.text } }
        : message.kind === 'image'
          ? { messaging_product: 'whatsapp', to, type: 'image', image: { link: message.url, ...(message.caption ? { caption: message.caption.slice(0, 1000) } : {}) } }
          : {
            messaging_product: 'whatsapp',
            to,
            type: 'template',
            template: { name: message.name, language: { code: message.language } },
          };
    const result = await this.graph<{ messages?: { id: string }[] }>(
      `${config.phone_number_id}/messages`,
      secrets.access_token,
      config.graph_version,
      { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } },
    );
    const id = result.messages?.[0]?.id;
    if (!id) throw new BadGatewayException('WhatsApp did not confirm the message.');
    return { channel_message_id: id };
  }

  async testConnection() {
    const { config, secrets } = await this.connection();
    if (!config.phone_number_id || !secrets.access_token) {
      throw new BadRequestException('Save the phone number ID and access token first.');
    }
    return this.graph<{ display_phone_number?: string; verified_name?: string }>(
      `${config.phone_number_id}?fields=display_phone_number,verified_name`,
      secrets.access_token,
      config.graph_version,
    );
  }

  async downloadMedia(mediaId: string) {
    const { config, secrets } = await this.connection();
    if (!secrets.access_token) throw new BadRequestException('WhatsApp is not connected.');
    const media = await this.graph<{ url?: string; mime_type?: string }>(
      encodeURIComponent(mediaId),
      secrets.access_token,
      config.graph_version,
    );
    if (!media.url) throw new BadGatewayException('WhatsApp did not return this file.');
    const response = await fetch(media.url, {
      headers: { Authorization: `Bearer ${secrets.access_token}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new BadGatewayException('This file could not be downloaded.');
    return {
      mime_type: media.mime_type ?? 'application/octet-stream',
      data: Buffer.from(await response.arrayBuffer()),
    };
  }

  async markWebhook(error: string | null = null) {
    await this.prisma.channelConnection.updateMany({
      where: { channel: this.channel },
      data: { last_webhook_at: new Date(), last_error: error },
    });
  }

  private async graph<T>(path: string, token: string, version = 'v24.0', init: RequestInit = {}): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${GRAPH_BASE}/${version}/${path}`, {
        ...init,
        headers: { ...init.headers, Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new BadGatewayException('WhatsApp could not be reached.');
    }
    const body = (await response.json().catch(() => ({}))) as T & { error?: { message?: string } };
    if (!response.ok) {
      throw new BadGatewayException(body.error?.message ?? 'WhatsApp rejected this request.');
    }
    return body;
  }
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

function messageText(message: WaMessage): string | undefined {
  const media = MEDIA_TYPES.map((kind) => message[kind] as { caption?: string } | undefined).find(Boolean);
  return (
    message.text?.body ??
    message.button?.text ??
    message.interactive?.button_reply?.title ??
    message.interactive?.list_reply?.title ??
    media?.caption
  );
}

function messageAttachments(message: WaMessage): InboundAttachment[] {
  return MEDIA_TYPES.flatMap((kind) => {
    const media = message[kind] as { id?: string; mime_type?: string; filename?: string } | undefined;
    return media?.id
      ? [{ kind, media_id: media.id, mime_type: media.mime_type, filename: media.filename }]
      : [];
  });
}
