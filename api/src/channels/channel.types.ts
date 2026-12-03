import { Channel } from '@prisma/client';

export interface InboundAttachment {
  kind: string;
  /** WhatsApp media id. Instagram and Messenger send a short-lived url instead. */
  media_id?: string;
  url?: string;
  mime_type?: string;
  filename?: string;
}

export interface InboundMessage {
  type: 'message';
  channel_message_id: string;
  from: string;
  name?: string;
  text?: string;
  attachments: InboundAttachment[];
  sent_at: Date;
  /** Instagram and Messenger: a copy of a message the business sent (from the app or from us). */
  echo?: boolean;
  /** Instagram: a public comment. It allows one private reply within 7 days. */
  comment?: { id: string; media_id?: string };
  /** Phase 11: the Instagram account or Facebook Page that received it (the webhook entry id). */
  account?: string;
}

export interface InboundStatus {
  type: 'status';
  channel_message_id: string;
  state: 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';
  error?: string;
}

/** Messenger read receipts: every message to this person up to this time was read. */
export interface InboundReadAll {
  type: 'read_all';
  from: string;
  until: Date;
}

export type InboundEvent = InboundMessage | InboundStatus | InboundReadAll;

export interface SendOptions {
  /** A person is replying (not the bot). Only then may the Meta HUMAN_AGENT tag be used. */
  human?: boolean;
  /** Send as the one private reply to this Instagram comment. */
  comment_id?: string;
  /** Phase 11: send from this connected account. Empty means the main account in Settings, Channels. */
  account_id?: string | null;
}

export type OutboundMessage =
  | { kind: 'text'; text: string }
  | { kind: 'template'; name: string; language: string }
  /** Phase 10: a picture from a public https address, with an optional caption. */
  | { kind: 'image'; url: string; caption?: string };

export interface WindowState {
  can_reply: boolean;
  needs_template: boolean;
  expires_at: Date | null;
  reason: string | null;
}

/** Any channel, or a hosted layer such as respond.io, plugs in through this. */
export interface ChannelAdapter {
  readonly channel: Channel;
  receive(payload: unknown): InboundEvent[];
  send(to: string, message: OutboundMessage, options?: SendOptions): Promise<{ channel_message_id: string }>;
  windowState(lastClientMessageAt: Date | null): WindowState;
}
