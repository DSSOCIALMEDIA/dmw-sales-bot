import { BadRequestException } from '@nestjs/common';
import { decryptJson } from '../common/crypto';
import type { PrismaService } from '../prisma/prisma.service';
import { splitText } from './hub-rules';

// Phase 18: sending through a connector. Only Telegram sends by itself; the others are drafts a person sends.

type Outgoing = { kind: 'text'; text: string } | { kind: 'image'; url: string; caption?: string } | { kind: 'template'; name: string; language: string };

export interface ConnectorSecrets {
  token?: string;
  password?: string;
}

/** Tests point this at a local stand-in. */
function telegramBase() {
  return (process.env.TELEGRAM_API_BASE ?? 'https://api.telegram.org').replace(/\/$/, '');
}

export class TelegramError extends Error {}

/** One Telegram Bot API call. Errors carry Telegram's own words ("Unauthorized", "chat not found"). */
export async function telegram<T = unknown>(token: string, method: string, body: Record<string, unknown> = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${telegramBase()}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new TelegramError('Telegram could not be reached. Check the internet.');
  }
  const answer = (await response.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string } | null;
  if (!answer?.ok) throw new TelegramError(`Telegram said: ${answer?.description ?? `error ${response.status}`}`);
  return answer.result as T;
}

export function secretsOf(encrypted: string | null): ConnectorSecrets {
  if (!encrypted) return {};
  try {
    return decryptJson<ConnectorSecrets>(encrypted);
  } catch {
    return {};
  }
}

/** The connector for a chat handle such as "telegram-ds:12345", when the bot may send there by itself. */
export async function autoConnectorFor(prisma: PrismaService, handle: string | null) {
  if (!handle || !handle.includes(':')) return null;
  const slug = handle.slice(0, handle.indexOf(':'));
  const connector = await prisma.connector.findUnique({ where: { slug } });
  if (!connector || !connector.enabled || connector.mode !== 'AUTO' || connector.kind !== 'TELEGRAM') return null;
  return { connector, to: handle.slice(slug.length + 1) };
}

/** Sends one message through a connector (today: Telegram). Long text is split to fit. */
export async function sendViaConnector(prisma: PrismaService, connectorId: string, to: string, message: Outgoing) {
  const connector = await prisma.connector.findUnique({ where: { id: connectorId } });
  if (!connector) throw new BadRequestException('This platform was removed.');
  if (connector.kind !== 'TELEGRAM') throw new BadRequestException('Send this reply by hand in the platform.');
  const token = secretsOf(connector.secrets_encrypted).token;
  if (!token) throw new BadRequestException('The Telegram bot token is missing. Open Platforms and save it again.');
  if (message.kind === 'template') throw new BadRequestException('Templates are only for WhatsApp.');
  let lastId: string | undefined;
  try {
    if (message.kind === 'image') {
      const sent = await telegram<{ message_id: number }>(token, 'sendPhoto', { chat_id: to, photo: message.url, caption: message.caption?.slice(0, 1024) });
      lastId = String(sent.message_id);
    } else {
      for (const part of splitText(message.text, Math.min(4096, connector.max_length || 4096))) {
        const sent = await telegram<{ message_id: number }>(token, 'sendMessage', { chat_id: to, text: part });
        lastId = String(sent.message_id);
      }
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Telegram refused the message.';
    await prisma.connector.update({ where: { id: connector.id }, data: { last_error: reason.slice(0, 300) } });
    throw new BadRequestException(reason);
  }
  await prisma.connector.update({ where: { id: connector.id }, data: { last_out_at: new Date(), last_error: null } });
  return { channel_message_id: lastId ? `${connector.slug}:out:${to}:${lastId}` : undefined };
}
