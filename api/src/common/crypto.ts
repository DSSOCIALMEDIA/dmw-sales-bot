import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto';
import { env } from './env';

const key = Buffer.from(hkdfSync('sha256', env.JWT_SECRET, 'dmw-sales-bot', 'channel-secrets', 32));

/** AES-256-GCM. Stored as iv.tag.data in base64. */
export function encryptJson(value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((part) => part.toString('base64')).join('.');
}

export function decryptJson<T>(text: string): T {
  const [iv, tag, data] = text.split('.').map((part) => Buffer.from(part, 'base64'));
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')) as T;
}
