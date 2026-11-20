import { Global, Injectable, Module } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface AuditEntry {
  actorId: string | null;
  action: string;
  entityType: string;
  entityId?: string;
  details?: Prisma.InputJsonValue;
}

type AuditClient = Pick<Prisma.TransactionClient, 'auditLog'>;

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /** Pass the transaction client so the change and its audit row save together. */
  async record(entry: AuditEntry, client: AuditClient = this.prisma) {
    await client.auditLog.create({
      data: {
        actor_id: entry.actorId,
        action: entry.action,
        entity_type: entry.entityType,
        entity_id: entry.entityId,
        details: entry.details ?? {},
      },
    });
  }

  list(take: number) {
    return this.prisma.auditLog.findMany({
      orderBy: { created_at: 'desc' },
      take,
      include: { actor: { select: { name: true, email: true } } },
    });
  }
}

@Global()
@Module({ providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
