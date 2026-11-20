import { WhatsAppAdapter } from './whatsapp.adapter';
import { normalizePhone, detectLanguage } from '../common/contact';
import { imageType } from '../leads/leads.service';

const adapter = new WhatsAppAdapter({} as never);

describe('24 hour window', () => {
  it('is open just inside 24 hours', () => {
    const state = adapter.windowState(new Date(Date.now() - 23 * 3600_000));
    expect(state.needs_template).toBe(false);
  });
  it('needs a template after 24 hours', () => {
    expect(adapter.windowState(new Date(Date.now() - 25 * 3600_000)).needs_template).toBe(true);
  });
  it('needs a template when the client never wrote', () => {
    expect(adapter.windowState(null).needs_template).toBe(true);
  });
});

describe('webhook parsing', () => {
  it('reads messages, images and statuses', () => {
    const events = adapter.receive({
      entry: [{ changes: [{ value: {
        contacts: [{ wa_id: '923001234567', profile: { name: 'Ali' } }],
        messages: [
          { id: 'm1', from: '923001234567', timestamp: '1700000000', type: 'text', text: { body: 'Salam' } },
          { id: 'm2', from: '923001234567', timestamp: '1700000001', type: 'image', image: { id: 'i1', mime_type: 'image/jpeg', caption: 'Ref' } },
        ],
        statuses: [{ id: 'm9', status: 'delivered' }],
      } }] }],
    });
    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({ type: 'message', name: 'Ali', text: 'Salam' });
    expect(events[1]).toMatchObject({ text: 'Ref', attachments: [{ media_id: 'i1' }] });
    expect(events[2]).toMatchObject({ type: 'status', state: 'DELIVERED' });
  });
});

describe('contact helpers', () => {
  it('normalizes Pakistani phone numbers', () => {
    expect(normalizePhone('0300 1234567', 'PK')).toBe('923001234567');
    expect(normalizePhone('+92 300 1234567')).toBe('923001234567');
    expect(normalizePhone('123')).toBeNull();
  });
  it('detects languages', () => {
    expect(detectLanguage('مجھے تصویر چاہیے')).toBe('ur');
    expect(detectLanguage('mujhe portrait chahiye')).toBe('ur-Latn');
    expect(detectLanguage('I need a portrait')).toBe('en');
  });
});

describe('uploaded images', () => {
  it('accepts real image bytes only', () => {
    expect(imageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(imageType(Buffer.from('<svg onload="x">'))).toBeNull();
  });
});
