import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

/**
 * Phase 16: other chat apps through a webhook. Pure helpers: reading what Make, Zapier, n8n,
 * ManyChat or custom code posts in, and signing what the bot posts back.
 */

export interface InboundCustom {
  user_id: string;
  name?: string;
  text?: string;
  image_urls: string[];
  message_id?: string;
  sent_at: Date;
}

const pick = (body: Record<string, unknown>, keys: string[]): unknown => {
  for (const key of keys) {
    const value = key.split('.').reduce<unknown>((node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined), body);
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
};

const asText = (value: unknown, max: number) => (value === undefined ? undefined : String(value).trim().slice(0, max) || undefined);

/**
 * Accepts the common names tools use, so most setups need no mapping:
 * user_id / from / sender_id / chat_id / contact_id, text / message / body / content,
 * name / username / first_name, image_url / image_urls / attachments[].url, message_id / id.
 */
export function readInbound(raw: unknown): InboundCustom | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'Send a JSON object.' };
  const body = raw as Record<string, unknown>;
  const user = asText(pick(body, ['user_id', 'from', 'sender_id', 'chat_id', 'contact_id', 'subscriber_id', 'sender.id', 'user.id', 'contact.id']), 120);
  if (!user) return { error: 'user_id is missing (who wrote the message).' };
  const text = asText(pick(body, ['text', 'message', 'body', 'content', 'message.text', 'last_input_text']), 4000);
  const images: string[] = [];
  const one = pick(body, ['image_url', 'photo_url', 'media_url']);
  if (typeof one === 'string') images.push(one);
  const many = pick(body, ['image_urls', 'attachments']);
  if (Array.isArray(many)) {
    for (const item of many) {
      const url = typeof item === 'string' ? item : item && typeof item === 'object' ? (item as Record<string, unknown>).url : undefined;
      if (typeof url === 'string') images.push(url);
    }
  }
  const image_urls = images.filter((url) => /^https:\/\/\S+$/i.test(url)).slice(0, 5);
  if (!text && !image_urls.length) return { error: 'The message has no text and no https image.' };
  const when = pick(body, ['sent_at', 'timestamp', 'date']);
  let sent_at = new Date();
  if (typeof when === 'number') sent_at = new Date(when < 1e12 ? when * 1000 : when);
  else if (typeof when === 'string' && !Number.isNaN(Date.parse(when))) sent_at = new Date(when);
  if (Math.abs(Date.now() - sent_at.getTime()) > 7 * 86_400_000) sent_at = new Date();
  return {
    user_id: user.replace(/\s+/g, '_'),
    name: asText(pick(body, ['name', 'username', 'first_name', 'full_name', 'sender.name', 'user.name', 'contact.name']), 120),
    text,
    image_urls,
    message_id: asText(pick(body, ['message_id', 'id', 'mid']), 200),
    sent_at,
  };
}

/** A short name for addresses: lower case letters, numbers and dashes. */
export function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);
}

export function newSecret(): string {
  return randomBytes(24).toString('base64url');
}

export function sameSecret(given: string | undefined, saved: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(saved);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** "sha256=<hex>" of the exact body, with the platform's signing secret. */
export function sign(body: string, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

/** Names already used by the bot's own channels and sites cannot be taken. */
export const RESERVED_SLUGS = ['instagram', 'messenger', 'whatsapp', 'website', 'web', 'tiktok', 'manual', 'reddit', 'bluesky', 'tumblr', 'admin', 'api'];
