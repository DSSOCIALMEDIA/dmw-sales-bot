import { BadRequestException } from '@nestjs/common';
import { decryptJson } from '../common/crypto';
import type { PrismaService } from '../prisma/prisma.service';
import { sign } from './platform-rules';

export type ReplyMessage = { kind: 'text'; text: string } | { kind: 'image'; url: string; caption?: string } | { kind: 'template'; name: string; language: string };

/** The platform for a chat handle such as "telegram:12345", when it may get automatic replies. */
export async function autoPlatformFor(prisma: PrismaService, handle: string | null) {
  if (!handle || !handle.includes(':')) return null;
  const slug = handle.slice(0, handle.indexOf(':'));
  const platform = await prisma.customPlatform.findUnique({ where: { slug } });
  if (!platform || !platform.enabled || platform.mode !== 'AUTO' || !platform.reply_url) return null;
  return { platform, to: handle.slice(slug.length + 1) };
}

/**
 * Posts one reply to the platform's reply address as JSON, signed with X-DMW-Signature.
 * The other side (Make, Zapier, n8n, your code) sends it on to the client.
 */
export async function postReply(prisma: PrismaService, platformId: string, to: string, message: ReplyMessage, extra: { lead_id?: string; human?: boolean } = {}) {
  const platform = await prisma.customPlatform.findUnique({ where: { id: platformId } });
  if (!platform?.reply_url) throw new BadRequestException('This platform has no reply address.');
  if (message.kind === 'template') throw new BadRequestException('Templates are only for WhatsApp.');
  const payload = {
    platform: platform.slug,
    user_id: to,
    type: message.kind,
    text: message.kind === 'text' ? message.text : (message.caption ?? ''),
    image_url: message.kind === 'image' ? message.url : null,
    lead_id: extra.lead_id ?? null,
    from: extra.human ? 'team' : 'bot',
    sent_at: new Date().toISOString(),
  };
  const body = JSON.stringify(payload);
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-DMW-Signature': sign(body, platform.signing_secret), 'User-Agent': 'dmw-sales-bot' };
  if (platform.reply_header_encrypted) {
    try {
      const extraHeader = decryptJson<{ name: string; value: string }>(platform.reply_header_encrypted);
      if (extraHeader.name && extraHeader.value) headers[extraHeader.name] = extraHeader.value;
    } catch {
      // A header that can no longer be read is skipped; the signature still proves the sender.
    }
  }
  let error: string | null = null;
  let id: string | undefined;
  try {
    const response = await fetch(platform.reply_url, { method: 'POST', headers, body, signal: AbortSignal.timeout(15_000) });
    if (!response.ok) error = `The reply address answered ${response.status}.`;
    else {
      const answer = await response.json().catch(() => null);
      const found = answer && typeof answer === 'object' ? (answer as Record<string, unknown>).message_id ?? (answer as Record<string, unknown>).id : undefined;
      if (typeof found === 'string' || typeof found === 'number') id = `${platform.slug}:${String(found).slice(0, 150)}`;
    }
  } catch (caught) {
    error = caught instanceof Error && caught.name === 'TimeoutError' ? 'The reply address did not answer in 15 seconds.' : 'The reply address could not be reached.';
  }
  await prisma.customPlatform.update({ where: { id: platform.id }, data: error ? { last_error: error } : { last_out_at: new Date(), last_error: null } });
  if (error) throw new BadRequestException(error);
  return { channel_message_id: id };
}
