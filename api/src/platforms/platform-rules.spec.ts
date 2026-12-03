import { readInbound, sameSecret, sign, slugify } from './platform-rules';

describe('Webhook platforms', () => {
  it('reads the common field names', () => {
    const a = readInbound({ user_id: '123', name: 'Ali', text: 'Hi, I want a portrait' });
    expect('error' in a).toBe(false);
    const b = readInbound({ chat_id: 987, first_name: 'Sara', message: 'price?', message_id: 55 });
    expect(b).toMatchObject({ user_id: '987', name: 'Sara', text: 'price?', message_id: '55' });
    const c = readInbound({ sender: { id: 'x y', name: 'Zed' }, attachments: [{ url: 'https://cdn.example.com/a.jpg' }, { url: 'http://insecure' }] });
    expect(c).toMatchObject({ user_id: 'x_y', name: 'Zed', image_urls: ['https://cdn.example.com/a.jpg'] });
  });

  it('refuses messages without a sender or content', () => {
    expect(readInbound({ text: 'hi' })).toEqual({ error: 'user_id is missing (who wrote the message).' });
    expect(readInbound({ user_id: '1' })).toEqual({ error: 'The message has no text and no https image.' });
    expect(readInbound('hello')).toEqual({ error: 'Send a JSON object.' });
  });

  it('makes short names and checks keys', () => {
    expect(slugify('My Telegram Bot!')).toBe('my-telegram-bot');
    expect(sameSecret('abc', 'abc')).toBe(true);
    expect(sameSecret('abd', 'abc')).toBe(false);
    expect(sameSecret(undefined, 'abc')).toBe(false);
    expect(sign('{"a":1}', 'k')).toMatch(/^sha256=[0-9a-f]{64}$/);
  });
});
