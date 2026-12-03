import { BadRequestException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Channel, DeliveryState, MessageDirection, MessageSender } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { RealtimeGateway } from '../channels/realtime.gateway';
import { encryptJson } from '../common/crypto';
import { DEFAULT_BRAND_ID } from '../brands/brands.service';
import { LeadsService } from '../leads/leads.service';
import { PrismaService } from '../prisma/prisma.service';
import { detectLanguage } from '../common/contact';
import { newSecret, readInbound, RESERVED_SLUGS, sameSecret, slugify } from './platform-rules';
import { postReply } from './platform-sender';

export interface PlatformInput {
  name: string;
  slug?: string;
  brand_id: string | null;
  mode: 'AUTO' | 'DRAFT';
  enabled: boolean;
  reply_url: string | null;
  /** "Header-Name: value". Empty keeps the saved one, "-" removes it. */
  reply_header?: string | null;
}

const preview = (text: string | undefined, image: boolean) => (text ? text.slice(0, 140) : image ? 'Photo' : '');

/**
 * Phase 16: other chat apps through a webhook. Make, Zapier, n8n, ManyChat or your own code
 * posts each client message to the bot's address; the bot posts its reply to the platform's
 * reply address. Each platform is added from Settings, Channels.
 */
@Injectable()
export class PlatformsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly leads: LeadsService,
    private readonly realtime: RealtimeGateway,
  ) {}

  private view(row: Awaited<ReturnType<PrismaService['customPlatform']['findUniqueOrThrow']>>) {
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      brand_id: row.brand_id,
      mode: row.mode,
      enabled: row.enabled,
      reply_url: row.reply_url,
      has_reply_header: !!row.reply_header_encrypted,
      inbound_secret: row.inbound_secret,
      signing_secret: row.signing_secret,
      last_in_at: row.last_in_at,
      last_out_at: row.last_out_at,
      last_error: row.last_error,
      inbound_path: `/api/webhooks/custom/${row.slug}`,
    };
  }

  async list() {
    const rows = await this.prisma.customPlatform.findMany({ orderBy: { created_at: 'asc' } });
    const counts = await this.prisma.lead.groupBy({ by: ['source_tag'], where: { channel: Channel.MANUAL, source_tag: { in: rows.map((row) => row.slug) } }, _count: { _all: true } });
    return rows.map((row) => ({ ...this.view(row), chats: counts.find((item) => item.source_tag === row.slug)?._count._all ?? 0 }));
  }

  private checkUrl(url: string | null) {
    if (!url) return null;
    const clean = url.trim();
    let parsed: URL;
    try {
      parsed = new URL(clean);
    } catch {
      throw new BadRequestException('The reply address is not a valid link.');
    }
    if (parsed.protocol !== 'https:') throw new BadRequestException('The reply address must start with https://');
    if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|\[?::1\]?)/i.test(parsed.hostname) || /^172\.(1[6-9]|2\d|3[01])\./.test(parsed.hostname)) {
      throw new BadRequestException('The reply address must be on the internet, not on this computer or network.');
    }
    return clean;
  }

  private header(value: string | null | undefined): { set?: string | null } {
    if (value === undefined || value === null || value === '') return {};
    if (value.trim() === '-') return { set: null };
    const at = value.indexOf(':');
    const name = value.slice(0, at).trim();
    const headerValue = value.slice(at + 1).trim();
    if (at < 1 || !/^[A-Za-z0-9-]{1,60}$/.test(name) || !headerValue) throw new BadRequestException('Write the header as Name: value, for example Authorization: Bearer abc123');
    return { set: encryptJson({ name, value: headerValue }) };
  }

  private async checkBrand(brandId: string | null) {
    if (!brandId) return;
    if (!(await this.prisma.brand.findUnique({ where: { id: brandId }, select: { id: true } }))) throw new BadRequestException('Brand not found.');
  }

  async create(input: PlatformInput, actorId: string) {
    const slug = slugify(input.slug || input.name);
    if (slug.length < 2) throw new BadRequestException('Give the platform a name of at least 2 letters.');
    if (RESERVED_SLUGS.includes(slug)) throw new BadRequestException(`"${slug}" is used by the bot already. Choose another short name.`);
    if (await this.prisma.customPlatform.findUnique({ where: { slug } })) throw new BadRequestException(`A platform called "${slug}" exists already.`);
    await this.checkBrand(input.brand_id);
    const header = this.header(input.reply_header);
    const row = await this.prisma.customPlatform.create({
      data: {
        name: input.name.trim().slice(0, 60),
        slug,
        brand_id: input.brand_id,
        mode: input.mode,
        enabled: input.enabled,
        reply_url: this.checkUrl(input.reply_url),
        reply_header_encrypted: header.set ?? null,
        inbound_secret: newSecret(),
        signing_secret: newSecret(),
      },
    });
    await this.audit.record({ actorId, action: 'platform.created', entityType: 'custom_platform', entityId: row.id, details: { slug, mode: row.mode } });
    return this.view(row);
  }

  async update(id: string, input: PlatformInput, actorId: string) {
    const row = await this.prisma.customPlatform.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Platform not found.');
    await this.checkBrand(input.brand_id);
    const header = this.header(input.reply_header);
    const updated = await this.prisma.customPlatform.update({
      where: { id },
      data: {
        name: input.name.trim().slice(0, 60),
        brand_id: input.brand_id,
        mode: input.mode,
        enabled: input.enabled,
        reply_url: this.checkUrl(input.reply_url),
        ...(header.set !== undefined ? { reply_header_encrypted: header.set } : {}),
      },
    });
    await this.audit.record({ actorId, action: 'platform.updated', entityType: 'custom_platform', entityId: id, details: { mode: updated.mode, enabled: updated.enabled } });
    return this.view(updated);
  }

  async newKeys(id: string, actorId: string) {
    const row = await this.prisma.customPlatform.update({ where: { id }, data: { inbound_secret: newSecret(), signing_secret: newSecret() } }).catch(() => null);
    if (!row) throw new NotFoundException('Platform not found.');
    await this.audit.record({ actorId, action: 'platform.keys_changed', entityType: 'custom_platform', entityId: id, details: {} });
    return this.view(row);
  }

  /** Removes the platform. Its chats stay in the inbox; the bot stops replying to them. */
  async remove(id: string, actorId: string) {
    const row = await this.prisma.customPlatform.delete({ where: { id } }).catch(() => null);
    if (!row) throw new NotFoundException('Platform not found.');
    await this.audit.record({ actorId, action: 'platform.removed', entityType: 'custom_platform', entityId: id, details: { slug: row.slug } });
    return { ok: true };
  }

  /** Posts a test reply, so the admin sees whether the other side receives it. */
  async test(id: string) {
    const row = await this.prisma.customPlatform.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Platform not found.');
    if (!row.reply_url) throw new BadRequestException('Add a reply address first.');
    await postReply(this.prisma, id, 'test-user', { kind: 'text', text: 'Test from DMW Sales Bot. If you see this, replies work.' });
    return { ok: true };
  }

  /** A client message from the platform. Saved like any chat, then the bot answers (or drafts). */
  async receive(slug: string, secret: string | undefined, body: unknown) {
    const platform = await this.prisma.customPlatform.findUnique({ where: { slug } });
    // The same answer for an unknown platform and a wrong key, so names cannot be guessed.
    if (!platform || !sameSecret(secret, platform.inbound_secret)) throw new UnauthorizedException('Unknown platform or wrong key.');
    if (!platform.enabled) throw new BadRequestException('This platform is turned off in Settings, Channels.');
    const message = readInbound(body);
    if ('error' in message) throw new BadRequestException(message.error);
    const handle = `${platform.slug}:${message.user_id.toLowerCase()}`;
    const channelMessageId = message.message_id ? `${platform.slug}:${message.message_id}` : null;
    if (channelMessageId && (await this.prisma.leadMessage.findFirst({ where: { channel_message_id: channelMessageId }, select: { id: true } }))) {
      return { ok: true, duplicate: true };
    }
    const text = message.text ?? '';
    const now = message.sent_at;
    const saved = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.lead.findUnique({ where: { channel_handle: { channel: Channel.MANUAL, handle } } });
      const lead = existing
        ? await tx.lead.update({
            where: { id: existing.id },
            data: { last_message_at: now, last_client_message_at: now, last_message_preview: preview(text, message.image_urls.length > 0), name: existing.name ?? message.name },
          })
        : await tx.lead.create({
            data: {
              channel: Channel.MANUAL,
              handle,
              name: message.name || message.user_id,
              language: detectLanguage(text),
              source_tag: platform.slug,
              brand_id: platform.brand_id ?? DEFAULT_BRAND_ID,
              last_message_at: now,
              last_client_message_at: now,
              last_message_preview: preview(text, message.image_urls.length > 0),
            },
          });
      const row = await tx.leadMessage.create({
        data: {
          lead_id: lead.id,
          channel: Channel.MANUAL,
          direction: MessageDirection.IN,
          sender: MessageSender.CLIENT,
          text: [text, ...message.image_urls].filter(Boolean).join('\n'),
          channel_message_id: channelMessageId,
          sent_at: now,
          delivery_state: DeliveryState.RECEIVED,
        },
      });
      return { leadId: lead.id, messageId: row.id };
    });
    await this.prisma.customPlatform.update({ where: { id: platform.id }, data: { last_in_at: new Date() } });
    this.realtime.leadChanged(saved.leadId);
    await this.leads.afterClientMessage(saved.leadId, saved.messageId);
    return { ok: true, lead_id: saved.leadId };
  }
}
