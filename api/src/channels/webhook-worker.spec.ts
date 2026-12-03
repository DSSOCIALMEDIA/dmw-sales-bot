jest.mock('@prisma/client', () => ({
  Channel: { WHATSAPP: 'WHATSAPP', INSTAGRAM: 'INSTAGRAM', MESSENGER: 'MESSENGER' },
  WebhookStatus: { PENDING: 'PENDING', PROCESSING: 'PROCESSING', DONE: 'DONE', FAILED: 'FAILED' },
  Prisma: {},
}));
jest.mock('../leads/leads.service', () => ({ LeadsService: class {} }));
jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('./channel-registry.service', () => ({ ChannelRegistry: class {} }));

import { Logger } from '@nestjs/common';
import { DONE_KEEP_DAYS, FAILED_KEEP_DAYS, WebhookWorker } from './webhook-worker.service';

const DAY = 24 * 60 * 60 * 1000;

function worker() {
  const deleteMany = jest.fn().mockResolvedValue({ count: 3 });
  const instance = new WebhookWorker({ webhookEvent: { deleteMany } } as never, {} as never, {} as never);
  const purge = (now: number) => (instance as unknown as { purgeOld(at: number): Promise<void> }).purgeOld(now);
  return { deleteMany, purge };
}

describe('webhook payload retention (PDF section 14)', () => {
  const now = Date.parse('2026-11-21T10:00:00Z');

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('removes finished events after 14 days and failed ones after 30', async () => {
    const { deleteMany, purge } = worker();
    await purge(now);
    const { OR } = deleteMany.mock.calls[0][0].where as { OR: { status: string; processed_at?: { lt: Date }; received_at?: { lt: Date } }[] };
    expect(OR[0].status).toBe('DONE');
    expect(OR[0].processed_at?.lt.getTime()).toBe(now - DONE_KEEP_DAYS * DAY);
    expect(OR[1].status).toBe('FAILED');
    expect(OR[1].received_at?.lt.getTime()).toBe(now - FAILED_KEEP_DAYS * DAY);
  });

  it('never touches waiting or in-progress events', async () => {
    const { deleteMany, purge } = worker();
    await purge(now);
    const statuses = (deleteMany.mock.calls[0][0].where.OR as { status: string }[]).map((clause) => clause.status);
    expect(statuses).not.toContain('PENDING');
    expect(statuses).not.toContain('PROCESSING');
  });

  it('runs at most once a day', async () => {
    const { deleteMany, purge } = worker();
    await purge(now);
    await purge(now + 60 * 60 * 1000);
    expect(deleteMany).toHaveBeenCalledTimes(1);
    await purge(now + DAY + 1000);
    expect(deleteMany).toHaveBeenCalledTimes(2);
  });
});
