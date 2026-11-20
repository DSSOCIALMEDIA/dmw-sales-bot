import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.decorators';
import { PrismaService } from '../prisma/prisma.service';
import {
  BotSettingsData,
  policiesSchema,
  rateCardSchema,
} from './settings.schemas';

export type VersionedKind = 'rate-card' | 'policies';

const USER_FIELDS = {
  id: true,
  name: true,
  email: true,
  role: true,
  is_active: true,
  last_login_at: true,
  created_at: true,
} as const;

export interface CreateUserInput {
  name: string;
  email: string;
  password: string;
  role: Role;
}

export interface UpdateUserInput {
  name?: string;
  role?: Role;
  is_active?: boolean;
  password?: string;
}

@Injectable()
export class AdminSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private table(kind: VersionedKind, client: Prisma.TransactionClient = this.prisma) {
    // Both tables have the same columns, so one code path serves them.
    return (kind === 'rate-card' ? client.rateCard : client.policy) as unknown as Prisma.RateCardDelegate;
  }

  async active(kind: VersionedKind) {
    const row = await this.table(kind).findFirst({ orderBy: { version: 'desc' } });
    if (!row) throw new NotFoundException('Nothing is saved yet. Run npm run db:seed.');
    return row;
  }

  versions(kind: VersionedKind) {
    return this.table(kind).findMany({
      orderBy: { version: 'desc' },
      select: { version: true, note: true, created_at: true, created_by_id: true },
    });
  }

  async version(kind: VersionedKind, version: number) {
    const row = await this.table(kind).findUnique({ where: { version } });
    if (!row) throw new NotFoundException('This version does not exist.');
    return row;
  }

  /** Never edits an old row: each publish adds the next version. */
  async publish(
    kind: VersionedKind,
    actor: AuthUser,
    input: { base_version: number; note?: string; data: unknown },
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const table = this.table(kind, tx);
        const latest = await table.findFirst({ orderBy: { version: 'desc' } });
        const current = latest?.version ?? 0;
        if (current !== input.base_version) throw this.staleError(current);
        const row = await table.create({
          data: {
            version: current + 1,
            data: input.data as Prisma.InputJsonValue,
            note: input.note,
            created_by_id: actor.id,
          },
        });
        await this.audit.record(
          {
            actorId: actor.id,
            action: `${kind}.published`,
            entityType: kind,
            entityId: String(row.version),
            details: { from_version: current, note: input.note ?? null },
          },
          tx,
        );
        return row;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw this.staleError();
      }
      throw error;
    }
  }

  async restore(kind: VersionedKind, actor: AuthUser, version: number, baseVersion: number) {
    const old = await this.version(kind, version);
    const schema = kind === 'rate-card' ? rateCardSchema : policiesSchema;
    return this.publish(kind, actor, {
      base_version: baseVersion,
      note: `Restored from version ${version}`,
      data: schema.parse(old.data),
    });
  }

  private staleError(current?: number) {
    return new ConflictException({
      message: 'Someone published a newer version. Reload, then try again.',
      current_version: current,
    });
  }

  async botSettings() {
    const row = await this.prisma.botSettings.findUnique({ where: { id: 1 } });
    if (!row) throw new NotFoundException('Nothing is saved yet. Run npm run db:seed.');
    return row;
  }

  async saveBotSettings(actor: AuthUser, data: BotSettingsData) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.botSettings.findUnique({ where: { id: 1 } });
      const row = await tx.botSettings.upsert({
        where: { id: 1 },
        create: { id: 1, data, updated_by_id: actor.id },
        update: { data, updated_by_id: actor.id },
      });
      await this.audit.record(
        {
          actorId: actor.id,
          action: 'bot-settings.updated',
          entityType: 'bot-settings',
          entityId: '1',
          details: { before: before?.data ?? null, after: data } as Prisma.InputJsonValue,
        },
        tx,
      );
      return row;
    });
  }

  users() {
    return this.prisma.user.findMany({ orderBy: { created_at: 'asc' }, select: USER_FIELDS });
  }

  async createUser(actor: AuthUser, input: CreateUserInput) {
    const password_hash = await bcrypt.hash(input.password, 12);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: { name: input.name, email: input.email, role: input.role, password_hash },
          select: USER_FIELDS,
        });
        await this.audit.record(
          {
            actorId: actor.id,
            action: 'user.created',
            entityType: 'user',
            entityId: user.id,
            details: { email: user.email, role: user.role },
          },
          tx,
        );
        return user;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('A user with this email already exists.');
      }
      throw error;
    }
  }

  async updateUser(actor: AuthUser, id: string, input: UpdateUserInput) {
    const password_hash = input.password ? await bcrypt.hash(input.password, 12) : undefined;
    return this.prisma.$transaction(
      async (tx) => {
        const user = await tx.user.findUnique({ where: { id } });
        if (!user) throw new NotFoundException('User not found.');

        const losesSuperAdmin =
          user.role === Role.SUPER_ADMIN &&
          user.is_active &&
          ((input.role !== undefined && input.role !== Role.SUPER_ADMIN) || input.is_active === false);
        if (losesSuperAdmin) {
          const others = await tx.user.count({
            where: { role: Role.SUPER_ADMIN, is_active: true, id: { not: id } },
          });
          if (others === 0) {
            throw new BadRequestException('Keep at least one active super admin.');
          }
        }

        const endsSessions = Boolean(password_hash) || input.is_active === false;
        const updated = await tx.user.update({
          where: { id },
          data: {
            name: input.name,
            role: input.role,
            is_active: input.is_active,
            password_hash,
            token_version: endsSessions ? { increment: 1 } : undefined,
          },
          select: USER_FIELDS,
        });

        if (input.role !== undefined && input.role !== user.role) {
          await this.audit.record(
            {
              actorId: actor.id,
              action: 'user.role_changed',
              entityType: 'user',
              entityId: id,
              details: { from: user.role, to: input.role },
            },
            tx,
          );
        }
        if (input.is_active !== undefined && input.is_active !== user.is_active) {
          await this.audit.record(
            {
              actorId: actor.id,
              action: input.is_active ? 'user.activated' : 'user.deactivated',
              entityType: 'user',
              entityId: id,
            },
            tx,
          );
        }
        if (password_hash) {
          await this.audit.record(
            { actorId: actor.id, action: 'user.password_reset', entityType: 'user', entityId: id },
            tx,
          );
        }
        return updated;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }
}
