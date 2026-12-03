import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  Channel,
  DeliveryState,
  LeadStage,
  MessageDirection,
  MessageSender,
  Prisma,
  Role,
  Temperature,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.decorators';
import { BotService } from '../bot/bot.service';
import { CampaignsService } from '../campaigns/campaigns.service';
import { InboundMessage, InboundReadAll, InboundStatus, OutboundMessage } from '../channels/channel.types';
import { ChannelRegistry, HAND_CHANNELS } from '../channels/channel-registry.service';
import { RealtimeGateway } from '../channels/realtime.gateway';
import { detectLanguage, normalizePhone, preview } from '../common/contact';
import { PrismaService } from '../prisma/prisma.service';
import { FollowupsService } from '../followups/followups.service';
import { QuotesService } from '../quotes/quotes.service';

export interface LeadQuery {
  channel?: Channel;
  stage?: LeadStage;
  temperature?: Temperature;
  assigned?: 'me' | 'none';
  unread?: boolean;
  handover?: boolean;
  q?: string;
  /** Phase 11: only this brand's clients. */
  brand_id?: string;
  take: number;
}

export interface LeadPatch {
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  country?: string | null;
  timezone?: string | null;
  language?: string | null;
  source_tag?: string | null;
  assigned_seller_id?: string | null;
}

export interface WebFormInput {
  name: string;
  email: string;
  phone?: string;
  country?: string;
  art_type: string;
  purpose?: string;
  deadline?: string;
  message: string;
  reference_links: string[];
  source_tag?: string;
}

export interface OutsideChatInput {
  channel: 'TIKTOK' | 'MANUAL';
  source: string;
  handle: string;
  name?: string;
  text: string;
}

export interface UploadedImage {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/** Trusts the file's first bytes, not the name or type the browser sent. */
export function imageType(data: Buffer): string | null {
  if (data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

/** Leads made by the Bot Training test set never show in lists. */
export const TEST_HANDLE = 'test-set:';
export const NOT_TEST: Prisma.LeadWhereInput = { OR: [{ handle: null }, { NOT: { handle: { startsWith: TEST_HANDLE } } }] };

const LIST_INCLUDE = {
  assigned_seller: { select: { id: true, name: true } },
  // Phase 11: brand chip and the account the client wrote to.
  brand: { select: { id: true, name: true, color: true } },
  account: { select: { id: true, label: true, username: true } },
  handovers: { where: { closed_at: null }, select: { id: true, reason: true }, take: 1 },
} satisfies Prisma.LeadInclude;

@Injectable()
export class LeadsService {
  private readonly logger = new Logger(LeadsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly channels: ChannelRegistry,
    private readonly realtime: RealtimeGateway,
    private readonly bot: BotService,
    private readonly quotes: QuotesService,
    private readonly followups: FollowupsService,
    private readonly campaigns: CampaignsService,
  ) {}

  /** AGREE and payment screenshots are handled by the system first. Everything else goes to the bot. */
  /** After a client message is saved: follow-ups, campaigns, quotes, then the bot. Phase 16 calls it for webhook platforms. */
  async afterClientMessage(leadId: string, messageId: string) {
    // Follow-ups stop the moment the client replies.
    await this.followups.onClientMessage(leadId, messageId).catch(() => undefined);
    // Phase 10: a keyword or the client's country joins a campaign.
    await this.campaigns.onClientMessage(leadId, messageId).catch((error: unknown) => {
      this.logger.warn(`Campaign check failed: ${error instanceof Error ? error.message : 'unknown'}`);
    });
    const handled = await this.quotes.handleClientMessage(leadId, messageId).catch((error: unknown) => {
      this.logger.error(`Quote step failed: ${error instanceof Error ? error.message : 'unknown'}`);
      return false;
    });
    if (handled) return;
    // TikTok and pasted chats: the bot writes a draft for the team, it cannot send there.
    const lead = await this.prisma.lead.findUnique({ where: { id: leadId }, select: { id: true, channel: true, handle: true, phone: true, last_client_message_at: true, account_id: true } });
    // Phase 16: a webhook platform with a reply address is answered by the bot like any other chat.
    if (lead && HAND_CHANNELS.includes(lead.channel) && (await this.channels.plan(lead, false)).route === 'hand') return;
    await this.bot.enqueue(leadId, messageId);
  }

  private scope(user: AuthUser): Prisma.LeadWhereInput {
    return user.role === Role.SUPER_ADMIN
      ? {}
      : { OR: [{ assigned_seller_id: user.id }, { assigned_seller_id: null }] };
  }

  private async findAllowed(user: AuthUser, id: string) {
    const lead = await this.prisma.lead.findFirst({ where: { id, ...this.scope(user) } });
    if (!lead) throw new NotFoundException('Lead not found.');
    return lead;
  }

  private withFlags<T extends { last_client_message_at: Date | null; last_read_at: Date | null; channel: Channel }>(lead: T) {
    const unread = Boolean(
      lead.last_client_message_at && (!lead.last_read_at || lead.last_client_message_at > lead.last_read_at),
    );
    return { ...lead, unread };
  }

  async list(user: AuthUser, query: LeadQuery) {
    const q = query.q?.trim();
    const filters: Prisma.LeadWhereInput[] = [this.scope(user), NOT_TEST];
    if (query.channel) filters.push({ channel: query.channel });
    if (query.brand_id) filters.push({ brand_id: query.brand_id });
    if (query.stage) filters.push({ stage: query.stage });
    if (query.temperature) filters.push({ temperature: query.temperature });
    if (query.assigned === 'me') filters.push({ assigned_seller_id: user.id });
    if (query.assigned === 'none') filters.push({ assigned_seller_id: null });
    if (query.handover) {
      filters.push({ OR: [{ stage: LeadStage.HANDOVER }, { handovers: { some: { closed_at: null } } }] });
    }
    if (q) {
      const contains = { contains: q, mode: 'insensitive' as const };
      const digits = q.replace(/\D/g, '');
      filters.push({
        OR: [
          { name: contains },
          { handle: contains },
          { email: contains },
          ...(digits.length >= 4 ? [{ phone: { contains: digits } }] : []),
          { orders: { some: { shopify_order_id: contains } } },
        ],
      });
    }
    const rows = await this.prisma.lead.findMany({
      where: { AND: filters },
      include: LIST_INCLUDE,
      orderBy: [{ last_message_at: { sort: 'desc', nulls: 'last' } }, { created_at: 'desc' }],
      take: query.unread ? 500 : query.take,
    });
    const leads = rows.map((row) => this.withFlags(row));
    return (query.unread ? leads.filter((lead) => lead.unread) : leads).slice(0, query.take);
  }

  async detail(user: AuthUser, id: string) {
    await this.findAllowed(user, id);
    const lead = await this.prisma.lead.findUniqueOrThrow({
      where: { id },
      include: {
        ...LIST_INCLUDE,
        partner: { select: { id: true, name: true } },
        brief: true,
      },
    });
    const history = await this.prisma.auditLog.findMany({
      where: { entity_type: 'lead', entity_id: id },
      orderBy: { created_at: 'desc' },
      take: 50,
      include: { actor: { select: { name: true } } },
    });
    return { ...this.withFlags(lead), window: await this.windowFor(lead), history };
  }

  private async windowFor(lead: { id: string; channel: Channel; phone: string | null; handle: string | null; last_client_message_at: Date | null }) {
    const plan = await this.channels.plan(lead, true);
    return { can_reply: plan.can_reply, needs_template: plan.needs_template, expires_at: plan.expires_at, reason: plan.reason, route: plan.route };
  }

  async sellers() {
    return this.prisma.user.findMany({
      where: { role: { in: [Role.SELLER, Role.SUPER_ADMIN] }, is_active: true },
      select: { id: true, name: true, role: true },
      orderBy: { name: 'asc' },
    });
  }

  async update(user: AuthUser, id: string, patch: LeadPatch) {
    const lead = await this.findAllowed(user, id);
    const { assigned_seller_id, ...fields } = patch;
    const assignmentChanges = assigned_seller_id !== undefined && assigned_seller_id !== lead.assigned_seller_id;
    if (assignmentChanges && user.role !== Role.SUPER_ADMIN) {
      const claimsOpenLead = !lead.assigned_seller_id && assigned_seller_id === user.id;
      const releasesOwnLead = lead.assigned_seller_id === user.id && assigned_seller_id === null;
      if (!claimsOpenLead && !releasesOwnLead) throw new ForbiddenException('You can only take or release your own leads.');
    }
    if (assignmentChanges && assigned_seller_id) {
      const seller = await this.prisma.user.findFirst({
        where: { id: assigned_seller_id, is_active: true, role: { in: [Role.SELLER, Role.SUPER_ADMIN] } },
      });
      if (!seller) throw new BadRequestException('Choose an active seller.');
    }
    const phone = fields.phone === undefined ? undefined : normalizePhone(fields.phone, fields.country ?? lead.country);
    if (fields.phone && !phone) throw new BadRequestException('Enter the phone number with country code.');

    const changed = Object.keys(fields).filter((key) => {
      const name = key as keyof typeof fields;
      return fields[name] !== undefined && fields[name] !== lead[name];
    });
    await this.prisma.$transaction(async (tx) => {
      await tx.lead.update({ where: { id }, data: { ...fields, phone, assigned_seller_id } });
      if (changed.length) {
        await this.audit.record(
          { actorId: user.id, action: 'lead.edited', entityType: 'lead', entityId: id, details: { fields: changed } },
          tx,
        );
      }
      if (assignmentChanges) {
        await this.audit.record(
          {
            actorId: user.id,
            action: 'lead.assigned',
            entityType: 'lead',
            entityId: id,
            details: { from: lead.assigned_seller_id, to: assigned_seller_id ?? null },
          },
          tx,
        );
      }
    });
    this.realtime.leadChanged(id);
    return this.detail(user, id);
  }

  async markRead(user: AuthUser, id: string) {
    await this.findAllowed(user, id);
    await this.prisma.lead.update({ where: { id }, data: { last_read_at: new Date() } });
    this.realtime.leadChanged(id);
    return { ok: true };
  }

  async setPaused(user: AuthUser, id: string, paused: boolean) {
    const lead = await this.findAllowed(user, id);
    await this.prisma.$transaction(async (tx) => {
      const returning = !paused && lead.stage === LeadStage.HANDOVER && lead.stage_before_handover;
      await tx.lead.update({
        where: { id },
        data: {
          bot_paused: paused,
          ...(returning ? { stage: lead.stage_before_handover as LeadStage, stage_before_handover: null } : {}),
        },
      });
      if (!paused) await tx.handover.updateMany({ where: { lead_id: id, closed_at: null }, data: { closed_at: new Date() } });
      await this.audit.record(
        { actorId: user.id, action: paused ? 'lead.bot_paused' : 'lead.bot_resumed', entityType: 'lead', entityId: id },
        tx,
      );
    });
    this.realtime.leadChanged(id);
    return this.detail(user, id);
  }

  async messages(user: AuthUser, id: string) {
    await this.findAllowed(user, id);
    return this.prisma.leadMessage.findMany({ where: { lead_id: id }, orderBy: { sent_at: 'asc' }, take: 500 });
  }

  async sendMessage(user: AuthUser, id: string, message: OutboundMessage) {
    const lead = await this.findAllowed(user, id);
    const plan = await this.channels.plan(lead, true);
    if (message.kind !== 'text' && plan.route !== 'whatsapp') throw new BadRequestException('Templates are for WhatsApp only.');
    if (!plan.can_reply) throw new ConflictException(plan.reason);
    if (message.kind === 'text' && plan.needs_template) throw new ConflictException(plan.reason);

    const text = message.kind === 'text' ? message.text : message.kind === 'template' ? `Template: ${message.name}` : (message.caption ?? null);
    const row = await this.prisma.leadMessage.create({
      data: {
        lead_id: id,
        channel: plan.route === 'whatsapp' ? Channel.WHATSAPP : lead.channel,
        direction: MessageDirection.OUT,
        sender: MessageSender.HUMAN,
        text,
        delivery_state: DeliveryState.QUEUED,
      },
    });
    try {
      const sent = await this.channels.send(plan, lead.channel, message, true);
      const saved = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.leadMessage.update({
          where: { id: row.id },
          data: { channel_message_id: sent.channel_message_id, delivery_state: DeliveryState.SENT },
        });
        await tx.lead.update({
          where: { id },
          data: {
            // No pause: if the client writes again and nobody answers within a few minutes, the bot does.
            // Use the Pause button to keep the bot out of this chat completely.
            assigned_seller_id: lead.assigned_seller_id ?? user.id,
            last_message_at: updated.sent_at,
            last_message_preview: preview(text),
            last_read_at: new Date(),
          },
        });
        return updated;
      });
      this.realtime.leadChanged(id);
      return saved;
    } catch (error) {
      await this.prisma.leadMessage.update({ where: { id: row.id }, data: { delivery_state: DeliveryState.FAILED } });
      this.realtime.leadChanged(id);
      throw error;
    }
  }

  async attachment(user: AuthUser, leadId: string, messageId: string, index: number) {
    await this.findAllowed(user, leadId);
    return this.attachmentFor(leadId, messageId, index);
  }

  async attachmentFor(leadId: string, messageId: string, index: number) {
    const message = await this.prisma.leadMessage.findFirst({ where: { id: messageId, lead_id: leadId } });
    const attachment = (message?.attachments as { media_id?: string; file_id?: string }[] | undefined)?.[index];
    if (attachment?.file_id) {
      const file = await this.prisma.leadFile.findFirst({ where: { id: attachment.file_id, lead_id: leadId } });
      if (!file) throw new NotFoundException('File not found.');
      return { mime_type: file.mime_type, data: Buffer.from(file.data) };
    }
    if (!attachment?.media_id) throw new NotFoundException('This file was not saved. Ask the client to send it again.');
    return this.channels.whatsapp.downloadMedia(attachment.media_id);
  }

  /** Same client on another channel stays one lead, matched by phone. */
  async ingestWhatsApp(event: InboundMessage) {
    const phone = normalizePhone(event.from);
    const saved = await this.prisma.$transaction(
      async (tx) => {
        const duplicate = await tx.leadMessage.findUnique({
          where: { channel_channel_message_id: { channel: Channel.WHATSAPP, channel_message_id: event.channel_message_id } },
        });
        if (duplicate) return null;

        const existing =
          (await tx.lead.findUnique({ where: { channel_handle: { channel: Channel.WHATSAPP, handle: event.from } } })) ??
          (phone ? await tx.lead.findFirst({ where: { phone }, orderBy: { created_at: 'asc' } }) : null);
        const language = detectLanguage(event.text);
        // A late webhook must not shorten the 24 hour window or replace a newer preview.
        const isNewest = !existing?.last_message_at || event.sent_at >= existing.last_message_at;
        const summary = {
          ...(isNewest
            ? { last_message_at: event.sent_at, last_message_preview: preview(event.text, event.attachments.length > 0) }
            : {}),
          ...(!existing?.last_client_message_at || event.sent_at >= existing.last_client_message_at
            ? { last_client_message_at: event.sent_at }
            : {}),
        };
        const lead = existing
          ? await tx.lead.update({
              where: { id: existing.id },
              data: {
                ...summary,
                channel: Channel.WHATSAPP,
                handle: event.from,
                phone: existing.phone ?? phone,
                name: existing.name ?? event.name,
                language: existing.language ?? language,
              },
            })
          : await tx.lead.create({
              data: {
                ...summary,
                channel: Channel.WHATSAPP,
                handle: event.from,
                phone,
                name: event.name,
                language,
                source_tag: 'whatsapp',
              },
            });
        const row = await tx.leadMessage.create({
          data: {
            lead_id: lead.id,
            channel: Channel.WHATSAPP,
            direction: MessageDirection.IN,
            sender: MessageSender.CLIENT,
            text: event.text,
            attachments: event.attachments as unknown as Prisma.InputJsonValue,
            channel_message_id: event.channel_message_id,
            sent_at: event.sent_at,
            delivery_state: DeliveryState.RECEIVED,
          },
        });
        return { leadId: lead.id, messageId: row.id };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    if (!saved) return;
    this.realtime.leadChanged(saved.leadId);
    await this.afterClientMessage(saved.leadId, saved.messageId);
  }

  async startWebsiteChat(visitorId: string, source: string | undefined, greeting: string, fromBot: boolean, brandId?: string) {
    const now = new Date();
    const lead = await this.prisma.lead.create({
      data: {
        // Phase 12: the brand from the chat link. Empty: the main brand (database default).
        ...(brandId ? { brand_id: brandId } : {}),
        channel: Channel.WEBSITE_CHAT,
        handle: visitorId,
        name: 'Website visitor',
        source_tag: source ?? 'website_chat',
        last_message_at: now,
        last_message_preview: preview(greeting),
        messages: {
          create: {
            channel: Channel.WEBSITE_CHAT,
            direction: MessageDirection.OUT,
            sender: fromBot ? MessageSender.BOT : MessageSender.HUMAN,
            text: greeting,
            sent_at: now,
            delivery_state: DeliveryState.SENT,
          },
        },
      },
    });
    this.realtime.leadChanged(lead.id);
    return lead;
  }

  async ingestWebsiteChat(leadId: string, text: string, images: UploadedImage[]) {
    const uploads = this.prepareUploads(images);
    const now = new Date();
    const language = detectLanguage(text);
    const message = await this.prisma.$transaction(async (tx) => {
      const lead = await tx.lead.findFirst({ where: { id: leadId, channel: Channel.WEBSITE_CHAT } });
      if (!lead) throw new NotFoundException('Chat not found.');
      if (uploads.length) await tx.leadFile.createMany({ data: uploads.map((file) => ({ ...file, lead_id: leadId })) });
      await tx.lead.update({
        where: { id: leadId },
        data: {
          last_message_at: now,
          last_client_message_at: now,
          last_message_preview: preview(text, uploads.length > 0),
          language: lead.language ?? language,
        },
      });
      return tx.leadMessage.create({
        data: {
          lead_id: leadId,
          channel: Channel.WEBSITE_CHAT,
          direction: MessageDirection.IN,
          sender: MessageSender.CLIENT,
          text: text || null,
          attachments: uploads.map(({ id, mime_type, filename }) => ({ kind: 'image', file_id: id, mime_type, filename })),
          sent_at: now,
          delivery_state: DeliveryState.RECEIVED,
        },
      });
    });
    this.realtime.leadChanged(leadId);
    // The client's message is already saved. If the bot/AI step fails, do not turn the
    // visitor's request into an error: the bot job retries and then hands over to the team.
    await this.afterClientMessage(leadId, message.id).catch((error: unknown) => {
      this.logger.error(`After-message step failed: ${error instanceof Error ? error.message : 'unknown'}`);
    });
  }

  private prepareUploads(images: UploadedImage[]) {
    return images.map((image) => {
      const mime_type = imageType(image.buffer);
      if (!mime_type) throw new BadRequestException('Please upload JPG, PNG or WebP images only.');
      return {
        id: randomUUID(),
        filename: image.originalname.replace(/[^\w.\- ]/g, '_').slice(0, 120) || 'reference',
        mime_type,
        size: image.size,
        data: new Uint8Array(image.buffer),
      };
    });
  }

  async applyStatus(event: InboundStatus, channel: Channel = Channel.WHATSAPP) {
    const order: DeliveryState[] = [DeliveryState.QUEUED, DeliveryState.SENT, DeliveryState.DELIVERED, DeliveryState.READ];
    const message = await this.prisma.leadMessage.findUnique({
      where: { channel_channel_message_id: { channel, channel_message_id: event.channel_message_id } },
    });
    if (!message) return;
    const next = DeliveryState[event.state];
    // Status events can arrive out of order, so never move backwards.
    if (next !== DeliveryState.FAILED && order.indexOf(next) <= order.indexOf(message.delivery_state)) return;
    await this.prisma.leadMessage.update({ where: { id: message.id }, data: { delivery_state: next } });
    this.realtime.leadChanged(message.lead_id);
  }

  /** Messenger read receipts carry a time: everything we sent before it was read. */
  async applyReadAll(channel: Channel, event: InboundReadAll) {
    const lead = await this.prisma.lead.findUnique({ where: { channel_handle: { channel, handle: event.from } }, select: { id: true } });
    if (!lead) return;
    const done = await this.prisma.leadMessage.updateMany({
      where: { lead_id: lead.id, direction: MessageDirection.OUT, sent_at: { lte: event.until }, delivery_state: { in: [DeliveryState.SENT, DeliveryState.DELIVERED] } },
      data: { delivery_state: DeliveryState.READ },
    });
    if (done.count) this.realtime.leadChanged(lead.id);
  }

  /**
   * Instagram and Messenger. One lead per person per channel (Meta gives no phone number).
   * Images are copied at once because Meta links expire. Echoes are our own messages, or a person
   * answering from the Instagram or Facebook app: then the bot pauses.
   */
  async ingestSocial(channel: Channel, event: InboundMessage) {
    const adapter = this.channels.meta(channel);
    const duplicate = await this.prisma.leadMessage.findUnique({
      where: { channel_channel_message_id: { channel, channel_message_id: event.channel_message_id } },
      select: { id: true },
    });
    if (duplicate) return;
    if (event.echo) return this.ingestEcho(channel, event);

    const files: { kind: string; file_id?: string; mime_type?: string; url_expired?: boolean }[] = [];
    const uploads: { id: string; filename: string; mime_type: string; size: number; data: Uint8Array<ArrayBuffer> }[] = [];
    for (const [index, file] of event.attachments.entries()) {
      if (!file.url) continue;
      try {
        const got = await adapter.download(file.url);
        const mime = imageType(got.data) ?? got.mime_type;
        const id = randomUUID();
        uploads.push({ id, filename: `${channel.toLowerCase()}-${index + 1}`, mime_type: mime, size: got.data.length, data: new Uint8Array(got.data) });
        files.push({ kind: mime.startsWith('image/') ? 'image' : file.kind, file_id: id, mime_type: mime });
      } catch {
        files.push({ kind: file.kind, url_expired: true });
      }
    }
    const existing = await this.prisma.lead.findUnique({ where: { channel_handle: { channel, handle: event.from } } });
    // Phase 11: which connected account got this message. Unknown ids (the main account) stay empty.
    const account = event.account
      ? await this.prisma.channelAccount.findUnique({ where: { channel_external_id: { channel, external_id: event.account } }, select: { id: true, brand_id: true, seller_id: true } })
      : null;
    if (account) await this.prisma.channelAccount.update({ where: { id: account.id }, data: { last_event_at: new Date() } }).catch(() => undefined);
    const name = existing?.name ?? event.name ?? (await adapter.profileName(event.from, existing?.account_id ?? account?.id ?? null));
    const text = event.comment ? `Comment on a post: ${event.text ?? ''}`.trim() : event.text;
    const saved = await this.prisma.$transaction(
      async (tx) => {
        const again = await tx.leadMessage.findUnique({
          where: { channel_channel_message_id: { channel, channel_message_id: event.channel_message_id } },
        });
        if (again) return null;
        const current = await tx.lead.findUnique({ where: { channel_handle: { channel, handle: event.from } } });
        const isNewest = !current?.last_message_at || event.sent_at >= current.last_message_at;
        const summary = {
          ...(isNewest ? { last_message_at: event.sent_at, last_message_preview: preview(text, files.length > 0) } : {}),
          // A comment is not a message: it does not open the 24 hour window.
          ...(!event.comment && (!current?.last_client_message_at || event.sent_at >= current.last_client_message_at)
            ? { last_client_message_at: event.sent_at }
            : {}),
        };
        const lead = current
          ? await tx.lead.update({
              where: { id: current.id },
              data: {
                ...summary,
                name: current.name ?? name,
                language: current.language ?? detectLanguage(event.text),
                ...(account && !current.account_id ? { account_id: account.id, brand_id: account.brand_id } : {}),
              },
            })
          : await tx.lead.create({
              data: {
                ...summary,
                channel,
                handle: event.from,
                name,
                language: detectLanguage(event.text),
                source_tag: event.comment ? `${channel.toLowerCase()}_comment` : channel.toLowerCase(),
                ...(account ? { account_id: account.id, brand_id: account.brand_id, ...(account.seller_id ? { assigned_seller_id: account.seller_id } : {}) } : {}),
              },
            });
        if (uploads.length) await tx.leadFile.createMany({ data: uploads.map((file) => ({ ...file, lead_id: lead.id })) });
        const row = await tx.leadMessage.create({
          data: {
            lead_id: lead.id,
            channel,
            direction: MessageDirection.IN,
            sender: MessageSender.CLIENT,
            text,
            attachments: files as unknown as Prisma.InputJsonValue,
            channel_message_id: event.channel_message_id,
            sent_at: event.sent_at,
            delivery_state: DeliveryState.RECEIVED,
          },
        });
        return { leadId: lead.id, messageId: row.id };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    if (!saved) return;
    this.realtime.leadChanged(saved.leadId);
    await this.afterClientMessage(saved.leadId, saved.messageId);
  }

  private async ingestEcho(channel: Channel, event: InboundMessage) {
    // Lily wrote first from the app (outreach): the chat joins the inbox now, so the bot knows a person started it.
    const lead =
      (await this.prisma.lead.findUnique({ where: { channel_handle: { channel, handle: event.from } } })) ??
      (await this.prisma.lead
        .create({ data: { channel, handle: event.from, language: detectLanguage(event.text), source_tag: `${channel.toLowerCase()}_outreach` } })
        .catch(() => this.prisma.lead.findUnique({ where: { channel_handle: { channel, handle: event.from } } })));
    if (!lead) return;
    // Our own send: the webhook can arrive before we saved the message id.
    const ours = await this.prisma.leadMessage.findFirst({
      where: {
        lead_id: lead.id,
        direction: MessageDirection.OUT,
        channel_message_id: null,
        text: event.text ?? undefined,
        sent_at: { gte: new Date(Date.now() - 10 * 60_000) },
      },
      orderBy: { sent_at: 'desc' },
    });
    if (ours) {
      await this.prisma.leadMessage.update({ where: { id: ours.id }, data: { channel_message_id: event.channel_message_id } }).catch(() => undefined);
      return;
    }
    // Unified Login: the id from our send call and the id in the echo use different formats.
    // The same text sent by us a moment ago is our own echo, not a person answering in the app.
    if (event.text) {
      const sentByUs = await this.prisma.leadMessage.findFirst({
        where: { lead_id: lead.id, direction: MessageDirection.OUT, text: event.text, sent_at: { gte: new Date(Date.now() - 10 * 60_000) } },
        select: { id: true },
      });
      if (sentByUs) return;
    }
    // A picture we sent (Phase 10 sample pictures) comes back without text.
    if (!event.text && event.attachments.length) {
      const pictureByUs = await this.prisma.leadMessage.findFirst({
        where: { lead_id: lead.id, direction: MessageDirection.OUT, sender: MessageSender.BOT, NOT: { attachments: { equals: [] } }, sent_at: { gte: new Date(Date.now() - 10 * 60_000) } },
        select: { id: true },
      });
      if (pictureByUs) return;
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.leadMessage.create({
        data: {
          lead_id: lead.id,
          channel,
          direction: MessageDirection.OUT,
          sender: MessageSender.HUMAN,
          text: event.text ?? (event.attachments.length ? '[file sent from the app]' : null),
          channel_message_id: event.channel_message_id,
          sent_at: event.sent_at,
          delivery_state: DeliveryState.SENT,
        },
      });
      await tx.lead.update({
        where: { id: lead.id },
        // No pause: the bot gives the person a few minutes and answers the client if they do not.
        data: { last_message_at: event.sent_at, last_message_preview: preview(event.text, event.attachments.length > 0) },
      });
      await this.audit.record({ actorId: null, action: 'lead.person_replied', entityType: 'lead', entityId: lead.id, details: { reason: `A person replied from the ${channel === Channel.INSTAGRAM ? 'Instagram' : 'Facebook'} app` } }, tx);
    });
    this.realtime.leadChanged(lead.id);
  }

  /**
   * TikTok (beta) and chats from Behance, Fiverr, Reddit or LinkedIn: the seller pastes what the client wrote.
   * The lead joins the same inbox, the bot writes a draft, and a person sends it in that app.
   */
  async logOutsideChat(user: AuthUser, input: OutsideChatInput) {
    if (input.channel === Channel.TIKTOK) {
      const settings = await this.prisma.botSettings.findUnique({ where: { id: 1 } });
      if ((settings?.data as { tiktok_enabled?: boolean } | undefined)?.tiktok_enabled !== true) {
        throw new BadRequestException('TikTok is off. Turn it on in Settings, Bot limits.');
      }
    }
    const plain = input.handle.trim().replace(/^@/, '').toLowerCase();
    // Pasted chats from different sites can share a user name, so the site is part of the handle.
    const handle = input.channel === Channel.MANUAL ? `${input.source}:${plain}` : plain;
    const now = new Date();
    const id = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.lead.findUnique({ where: { channel_handle: { channel: input.channel, handle } } });
      const lead = existing
        ? await tx.lead.update({
            where: { id: existing.id },
            data: { last_message_at: now, last_client_message_at: now, last_message_preview: preview(input.text), name: existing.name ?? input.name },
          })
        : await tx.lead.create({
            data: {
              channel: input.channel,
              handle,
              name: input.name || plain,
              language: detectLanguage(input.text),
              source_tag: input.source,
              assigned_seller_id: user.role === Role.SELLER ? user.id : null,
              last_message_at: now,
              last_client_message_at: now,
              last_message_preview: preview(input.text),
            },
          });
      const row = await tx.leadMessage.create({
        data: { lead_id: lead.id, channel: input.channel, direction: MessageDirection.IN, sender: MessageSender.CLIENT, text: input.text, sent_at: now, delivery_state: DeliveryState.RECEIVED },
      });
      await this.audit.record({ actorId: user.id, action: 'lead.outside_chat_logged', entityType: 'lead', entityId: lead.id, details: { source: input.source } }, tx);
      return { leadId: lead.id, messageId: row.id };
    });
    this.realtime.leadChanged(id.leadId);
    await this.afterClientMessage(id.leadId, id.messageId);
    return { id: id.leadId };
  }

  /**
   * PDF Section 14: the delete-client-data action. Names, numbers, chats, photos and payment screenshots
   * are removed. Money records (amounts, references, orders) stay for the accounts, without personal details.
   */
  async deletePersonalData(user: AuthUser, id: string) {
    const lead = await this.prisma.lead.findUnique({ where: { id }, include: { orders: { select: { id: true, delivered_at: true } } } });
    if (!lead) throw new NotFoundException('Lead not found.');
    const busy: LeadStage[] = [LeadStage.BOOKED, LeadStage.IN_PRODUCTION, LeadStage.QC];
    if (busy.includes(lead.stage) || lead.orders.some((order) => !order.delivered_at)) {
      throw new ConflictException('This client has an order in production. Deliver or cancel it first.');
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.leadMessage.updateMany({ where: { lead_id: id }, data: { text: '[deleted]', attachments: [] } });
      await tx.leadFile.deleteMany({ where: { lead_id: id } });
      const brief = await tx.brief.findUnique({ where: { lead_id: id }, select: { id: true } });
      if (brief) {
        await tx.brief.update({ where: { id: brief.id }, data: { references: [], notes: null, recipient: null, occasion: null } });
        await tx.designReport.updateMany({ where: { brief_id: brief.id }, data: { report_json: { deleted: true }, image_url: '' } });
      }
      const quotes = await tx.quote.findMany({ where: { lead_id: id }, select: { id: true } });
      await tx.payment.updateMany({ where: { quote_id: { in: quotes.map((q) => q.id) } }, data: { proof_file_id: null, proof_url: null, checks_json: {} } });
      await tx.orderFile.updateMany({ where: { order_id: { in: lead.orders.map((o) => o.id) } }, data: { client_note: null } });
      await tx.followup.updateMany({ where: { lead_id: id, sent_at: null, cancelled_at: null }, data: { cancelled_at: now, cancel_reason: 'Client data deleted' } });
      await tx.followup.updateMany({ where: { lead_id: id }, data: { text: null } });
      await tx.handover.updateMany({ where: { lead_id: id, closed_at: null }, data: { closed_at: now } });
      if (lead.shopify_customer_id) await tx.clientMemory.deleteMany({ where: { customer_id: lead.shopify_customer_id } });
      await tx.lead.update({
        where: { id },
        data: {
          name: 'Deleted client',
          phone: null,
          email: null,
          handle: `deleted:${id}`,
          country: null,
          shopify_customer_id: null,
          last_message_preview: null,
          bot_paused: true,
          opted_out: true,
          followups_paused: true,
        },
      });
      // No personal details in the log: only who did it and when.
      await this.audit.record({ actorId: user.id, action: 'lead.personal_data_deleted', entityType: 'lead', entityId: id }, tx);
    });
    this.realtime.leadChanged(id);
    return { id, deleted: true };
  }

  async artTypes() {
    const card = await this.prisma.rateCard.findFirst({ orderBy: { version: 'desc' } });
    const types = (card?.data as { art_types?: { key: string; label: string }[] } | undefined)?.art_types ?? [];
    return types.map(({ key, label }) => ({ key, label }));
  }

  async submitWebForm(input: WebFormInput, images: UploadedImage[] = []) {
    const uploads = this.prepareUploads(images);
    const attachments = uploads.map(({ id, mime_type, filename }) => ({ kind: 'image', file_id: id, mime_type, filename }));
    const email = input.email.toLowerCase();
    const phone = normalizePhone(input.phone, input.country);
    if (input.phone && !phone) throw new BadRequestException('Enter the phone number with country code.');
    const text = [
      `Art type: ${input.art_type}`,
      input.purpose ? `Purpose: ${input.purpose}` : '',
      input.deadline ? `Deadline: ${input.deadline}` : '',
      input.message,
      ...input.reference_links.map((link) => `Reference: ${link}`),
    ]
      .filter(Boolean)
      .join('\n');
    const now = new Date();
    const summary = { last_message_at: now, last_client_message_at: now, last_message_preview: preview(input.message, uploads.length > 0) };
    const brief = {
      art_type: input.art_type,
      purpose: input.purpose,
      deadline: input.deadline ? new Date(input.deadline) : undefined,
      notes: input.message,
      references: [...input.reference_links, ...uploads.map((file) => `file:${file.id}`)],
    };
    const leadId = await this.prisma.$transaction(
      async (tx) => {
        const existing = await tx.lead.findFirst({
          where: { OR: [{ email }, ...(phone ? [{ phone }] : [])] },
          orderBy: { created_at: 'asc' },
        });
        const lead = existing
          ? await tx.lead.update({
              where: { id: existing.id },
              data: {
                ...summary,
                name: existing.name ?? input.name,
                email: existing.email ?? email,
                phone: existing.phone ?? phone,
                country: existing.country ?? input.country,
              },
            })
          : await tx.lead.create({
              data: {
                ...summary,
                channel: Channel.WEB_FORM,
                handle: email,
                name: input.name,
                email,
                phone,
                country: input.country,
                language: detectLanguage(input.message),
                source_tag: input.source_tag ?? 'web_form',
              },
            });
        const locked = await tx.brief.findUnique({ where: { lead_id: lead.id }, select: { locked_at: true } });
        if (!locked?.locked_at) {
          await tx.brief.upsert({ where: { lead_id: lead.id }, create: { lead_id: lead.id, ...brief }, update: brief });
        }
        if (uploads.length) {
          await tx.leadFile.createMany({ data: uploads.map((file) => ({ ...file, lead_id: lead.id })) });
        }
        await tx.leadMessage.create({
          data: {
            lead_id: lead.id,
            channel: Channel.WEB_FORM,
            direction: MessageDirection.IN,
            sender: MessageSender.CLIENT,
            text,
            attachments,
            delivery_state: DeliveryState.RECEIVED,
          },
        });
        return lead.id;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000, maxWait: 10_000 },
    );
    this.realtime.leadChanged(leadId);
    return { ok: true };
  }
}