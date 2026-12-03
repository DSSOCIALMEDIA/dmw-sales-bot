import { BadRequestException, Injectable } from '@nestjs/common';
import { Channel, DeliveryState, MessageDirection } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { OutboundMessage, WindowState } from './channel.types';
import { COMMENT_REPLY_MS, InstagramAdapter, MessengerAdapter } from './meta.adapter';
import { WhatsAppAdapter } from './whatsapp.adapter';
import { autoPlatformFor, postReply } from '../platforms/platform-sender';
import { autoConnectorFor, sendViaConnector } from '../hub/connector-sender';

/** Channels where the team copies replies by hand: TikTok (beta) and pasted chats from other sites. */
export const HAND_CHANNELS: Channel[] = [Channel.TIKTOK, Channel.MANUAL];

export interface LeadContact {
  id: string;
  channel: Channel;
  handle: string | null;
  phone: string | null;
  last_client_message_at: Date | null;
  /** Phase 11: the connected account the client wrote to. Empty means the main account. */
  account_id?: string | null;
}

export interface SendPlan extends WindowState {
  /** How the message goes out. */
  route: 'whatsapp' | 'meta' | 'comment' | 'website' | 'hand' | 'custom' | 'connector' | 'none';
  to?: string;
  comment_id?: string;
  human_tag?: boolean;
  /** Phase 11: replies go out from the account the client wrote to. */
  account_id?: string | null;
  /** Phase 16: the webhook platform the reply is posted to. */
  platform_id?: string;
  lead_id?: string;
}

/**
 * One place that knows every channel: which one a lead is on, whether we may write now, and how to send.
 * The bot brain never talks to a channel directly, so a hosted layer can replace any adapter later.
 */
@Injectable()
export class ChannelRegistry {
  constructor(
    private readonly prisma: PrismaService,
    readonly whatsapp: WhatsAppAdapter,
    readonly instagram: InstagramAdapter,
    readonly messenger: MessengerAdapter,
  ) {}

  meta(channel: Channel) {
    if (channel === Channel.INSTAGRAM) return this.instagram;
    if (channel === Channel.MESSENGER) return this.messenger;
    throw new BadRequestException('Not a Meta channel.');
  }

  /** The one private reply to an Instagram comment, if it is still allowed. */
  private async openComment(lead: LeadContact) {
    const lastIn = await this.prisma.leadMessage.findFirst({
      where: { lead_id: lead.id, direction: MessageDirection.IN },
      orderBy: { sent_at: 'desc' },
      select: { channel_message_id: true, sent_at: true },
    });
    if (!lastIn?.channel_message_id?.startsWith('comment:')) return null;
    if (Date.now() - lastIn.sent_at.getTime() > COMMENT_REPLY_MS) return null;
    const answered = await this.prisma.leadMessage.count({
      // Only messages that really went out. The one being sent now is still queued.
      where: { lead_id: lead.id, direction: MessageDirection.OUT, sent_at: { gte: lastIn.sent_at }, delivery_state: { in: [DeliveryState.SENT, DeliveryState.DELIVERED, DeliveryState.READ] } },
    });
    return answered ? null : lastIn.channel_message_id.slice('comment:'.length);
  }

  /** May we write to this client now, and how? `human` is true when a person (not the bot) is replying. */
  async plan(lead: LeadContact, human: boolean): Promise<SendPlan> {
    const closed = (reason: string): SendPlan => ({ route: 'none', can_reply: false, needs_template: false, expires_at: null, reason });
    switch (lead.channel) {
      case Channel.WEBSITE_CHAT:
        return { route: 'website', can_reply: true, needs_template: false, expires_at: null, reason: null };
      case Channel.TIKTOK:
      case Channel.MANUAL: {
        // Phase 16: a chat from a webhook platform with a reply address gets automatic replies.
        const custom = lead.channel === Channel.MANUAL ? await autoPlatformFor(this.prisma, lead.handle) : null;
        if (custom) return { route: 'custom', to: custom.to, platform_id: custom.platform.id, lead_id: lead.id, can_reply: true, needs_template: false, expires_at: null, reason: null };
        // Phase 18: a Telegram bot in AUTO mode answers by itself too.
        const hub = lead.channel === Channel.MANUAL ? await autoConnectorFor(this.prisma, lead.handle) : null;
        if (hub) return { route: 'connector', to: hub.to, platform_id: hub.connector.id, lead_id: lead.id, can_reply: true, needs_template: false, expires_at: null, reason: null };
        return {
          route: 'hand',
          can_reply: true,
          needs_template: false,
          expires_at: null,
          reason: `Copy your reply into ${lead.channel === Channel.TIKTOK ? 'TikTok' : 'the app the client used'} and send it there. Saving it here keeps the record.`,
        };
      }
      case Channel.WHATSAPP:
        if (!lead.handle) return closed('No WhatsApp number on this lead.');
        return { route: 'whatsapp', to: lead.handle, ...this.whatsapp.windowState(lead.last_client_message_at) };
      case Channel.INSTAGRAM:
      case Channel.MESSENGER: {
        if (!lead.handle) return closed('No contact handle on this lead.');
        if (lead.account_id) {
          const account = await this.prisma.channelAccount.findUnique({ where: { id: lead.account_id }, select: { enabled: true, label: true, brand: { select: { active: true, name: true } } } });
          if (!account) return closed('The account this client wrote to is no longer connected.');
          if (!account.enabled) return closed(`The account ${account.label} is turned off. Turn it on in Brands to reply.`);
          if (!account.brand.active) return closed(`The brand ${account.brand.name} is paused. Turn it on in Brands to reply.`);
        }
        const comment = lead.channel === Channel.INSTAGRAM ? await this.openComment(lead) : null;
        if (comment) {
          return {
            route: 'comment',
            to: lead.handle,
            comment_id: comment,
            can_reply: true,
            needs_template: false,
            expires_at: null,
            reason: 'This client commented on a post. Instagram allows one private reply. They must answer before you can write again.',
            account_id: lead.account_id ?? null,
          };
        }
        const adapter = this.meta(lead.channel);
        const approved = human && (await adapter.humanAgentApproved());
        const window = adapter.windowState(lead.last_client_message_at, human, approved);
        const fresh = Boolean(lead.last_client_message_at && Date.now() - lead.last_client_message_at.getTime() < 24 * 3_600_000);
        return { route: window.can_reply ? 'meta' : 'none', to: lead.handle, human_tag: window.can_reply && !fresh, account_id: lead.account_id ?? null, ...window };
      }
      default:
        // Web form: the client left an email or phone only.
        if (lead.phone) return { route: 'whatsapp', to: lead.phone, ...this.whatsapp.windowState(null), reason: 'First contact on WhatsApp must use an approved template.' };
        return closed('This client left no phone number. Reply by email.');
    }
  }

  /** Sends through the planned route. Hand and website routes have nothing to send. */
  async send(plan: SendPlan, channel: Channel, message: OutboundMessage, human: boolean): Promise<{ channel_message_id?: string }> {
    if (!plan.can_reply) throw new BadRequestException(plan.reason ?? 'This client cannot be reached now.');
    if (plan.route === 'website' || plan.route === 'hand') return {};
    if (plan.route === 'whatsapp') return this.whatsapp.send(plan.to as string, message);
    if (plan.route === 'connector') return sendViaConnector(this.prisma, plan.platform_id as string, plan.to as string, message);
    if (plan.route === 'custom') return postReply(this.prisma, plan.platform_id as string, plan.to as string, message, { lead_id: plan.lead_id, human });
    if (plan.route === 'comment') return this.instagram.send(plan.to as string, message, { comment_id: plan.comment_id, account_id: plan.account_id });
    if (plan.route === 'meta') return this.meta(channel).send(plan.to as string, message, { human: human && plan.human_tag, account_id: plan.account_id });
    throw new BadRequestException(plan.reason ?? 'This client cannot be reached now.');
  }
}
