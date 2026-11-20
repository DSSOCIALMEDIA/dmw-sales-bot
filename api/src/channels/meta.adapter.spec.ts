import { InstagramAdapter, MessengerAdapter } from './meta.adapter';

const prisma = {} as never;

describe('Meta adapters', () => {
  const ig = new InstagramAdapter(prisma);
  const fb = new MessengerAdapter(prisma);

  it('reads an Instagram DM with an image', () => {
    const events = ig.receive({
      object: 'instagram',
      entry: [{ id: 'ME', time: 1795000000, messaging: [{ sender: { id: 'U1' }, recipient: { id: 'ME' }, timestamp: 1795000000123, message: { mid: 'm1', text: 'hi', attachments: [{ type: 'image', payload: { url: 'https://scontent.cdninstagram.com/a.jpg' } }] } }] }],
    });
    expect(events).toEqual([
      expect.objectContaining({ type: 'message', channel_message_id: 'm1', from: 'U1', text: 'hi', echo: false, attachments: [{ kind: 'image', url: 'https://scontent.cdninstagram.com/a.jpg' }] }),
    ]);
  });

  it('turns an echo into a message to the client', () => {
    const [event] = fb.receive({ object: 'page', entry: [{ id: 'PAGE', messaging: [{ sender: { id: 'PAGE' }, recipient: { id: 'U2' }, timestamp: 1, message: { mid: 'm2', text: 'ok', is_echo: true } }] }] });
    expect(event).toEqual(expect.objectContaining({ from: 'U2', echo: true }));
  });

  it('reads a comment, ignores our own comments, and ignores other objects', () => {
    const payload = {
      object: 'instagram',
      entry: [{ id: 'ME', time: 1795000000, changes: [
        { field: 'comments', value: { id: 'C1', text: 'price?', from: { id: 'U3', username: 'sara' }, media: { id: 'P1' } } },
        { field: 'comments', value: { id: 'C2', text: 'thanks', from: { id: 'ME' } } },
      ] }],
    };
    const events = ig.receive(payload);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual(expect.objectContaining({ channel_message_id: 'comment:C1', from: 'U3', name: 'sara', comment: { id: 'C1', media_id: 'P1' } }));
    expect(events[0].type === 'message' && events[0].sent_at.getUTCFullYear()).toBe(2026);
    expect(fb.receive(payload)).toEqual([]);
  });

  it('reads delivery and read receipts', () => {
    const events = fb.receive({ object: 'page', entry: [{ id: 'PAGE', messaging: [
      { sender: { id: 'U4' }, delivery: { mids: ['a', 'b'] } },
      { sender: { id: 'U4' }, read: { watermark: 1795000000000 } },
    ] }] });
    expect(events.map((e) => e.type)).toEqual(['status', 'status', 'read_all']);
  });

  it('allows free replies only inside 24 hours', () => {
    const hours = (h: number) => new Date(Date.now() - h * 3_600_000);
    expect(ig.windowState(hours(23)).can_reply).toBe(true);
    expect(ig.windowState(hours(25)).can_reply).toBe(false);
    expect(ig.windowState(null).can_reply).toBe(false);
  });

  it('allows the human agent tag only for a person, only if approved, only for 7 days', () => {
    const hours = (h: number) => new Date(Date.now() - h * 3_600_000);
    expect(fb.windowState(hours(30), false, true).can_reply).toBe(false);
    expect(fb.windowState(hours(30), true, false).can_reply).toBe(false);
    expect(fb.windowState(hours(30), true, true).can_reply).toBe(true);
    expect(fb.windowState(hours(24 * 8), true, true).can_reply).toBe(false);
  });
});
