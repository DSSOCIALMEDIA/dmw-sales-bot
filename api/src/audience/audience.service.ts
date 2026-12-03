import { Injectable, NotFoundException } from '@nestjs/common';
import { Channel, LeadStage, Prisma, Temperature } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { NOT_TEST } from '../leads/leads.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  AudienceFilters,
  BUYER_STAGES,
  cleanFilters,
  COD_BOUGHT,
  csv,
  INTERESTED_STAGES,
  metaRow,
  MetaRow,
  normEmail,
  normPhone,
  uniqueRows,
} from './audience-rules';

export type ExportFormat = 'meta_hashed' | 'meta_plain' | 'team';

const MAX_PEOPLE = 50_000;

const SELECT = {
  id: true,
  name: true,
  channel: true,
  handle: true,
  phone: true,
  email: true,
  country: true,
  stage: true,
  temperature: true,
  last_client_message_at: true,
  created_at: true,
  brand: { select: { name: true } },
  campaign: { select: { name: true } },
  brief: { select: { art_type: true } },
  cod_orders: { where: { status: { in: COD_BOUGHT } }, select: { city: true, customer_name: true }, orderBy: { created_at: 'desc' as const } },
} satisfies Prisma.LeadSelect;

type Person = Prisma.LeadGetPayload<{ select: typeof SELECT }>;

/** Phase 14: interested people, for Meta Custom Audiences and for the team. */
@Injectable()
export class AudienceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** People who said stop, declined chats and test chats are never in a list. */
  where(filters: AudienceFilters): Prisma.LeadWhereInput {
    const and: Prisma.LeadWhereInput[] = [NOT_TEST, { opted_out: false }, { stage: { not: LeadStage.DECLINED } }];
    if (filters.brand_id) and.push({ brand_id: filters.brand_id });
    if (filters.channels.length) and.push({ channel: { in: filters.channels.filter((c): c is Channel => (Object.values(Channel) as string[]).includes(c)) } });
    if (filters.countries.length) and.push({ country: { in: filters.countries } });
    if (filters.campaign_id) and.push({ campaign_id: filters.campaign_id });
    if (filters.interest) and.push({ brief: { art_type: { contains: filters.interest, mode: 'insensitive' } } });
    if (filters.active_days) and.push({ last_client_message_at: { gte: new Date(Date.now() - filters.active_days * 86_400_000) } });
    const bought: Prisma.LeadWhereInput = { OR: [{ stage: { in: BUYER_STAGES as LeadStage[] } }, { cod_orders: { some: { status: { in: COD_BOUGHT } } } }] };
    if (filters.group === 'buyers') and.push(bought);
    if (filters.group === 'not_bought') and.push({ NOT: bought });
    if (filters.group === 'interested') {
      and.push({ NOT: bought }, { OR: [{ stage: { in: INTERESTED_STAGES as LeadStage[] } }, { temperature: { in: [Temperature.HOT, Temperature.WARM] } }] });
    }
    if (filters.group === 'cold') and.push({ NOT: bought }, { OR: [{ stage: LeadStage.LOST }, { temperature: Temperature.COLD }] });
    if (filters.contact === 'phone') and.push({ phone: { not: null } });
    if (filters.contact === 'email') and.push({ email: { not: null } });
    if (filters.contact === 'phone_or_email') and.push({ OR: [{ phone: { not: null } }, { email: { not: null } }] });
    return { AND: and };
  }

  private people(filters: AudienceFilters, take = MAX_PEOPLE) {
    return this.prisma.lead.findMany({ where: this.where(filters), select: SELECT, orderBy: { last_client_message_at: { sort: 'desc', nulls: 'last' } }, take });
  }

  private meta(people: Person[], hashed: boolean): MetaRow[] {
    return uniqueRows(
      people
        // A buyer's name and city come from the order: the profile name may be a nickname.
        .map((p) => metaRow({ name: p.cod_orders[0]?.customer_name ?? p.name, phone: p.phone, email: p.email, city: p.cod_orders[0]?.city ?? null, country: p.country }, hashed))
        .filter((row): row is MetaRow => row !== null),
    );
  }

  async preview(input: Partial<AudienceFilters>) {
    const filters = cleanFilters(input);
    const people = await this.people(filters);
    const uploadable = this.meta(people, false).length;
    const withPhone = people.filter((p) => normPhone(p.phone)).length;
    const withEmail = people.filter((p) => normEmail(p.email)).length;
    const social = people.filter((p) => !normPhone(p.phone) && !normEmail(p.email) && (p.channel === Channel.INSTAGRAM || p.channel === Channel.MESSENGER)).length;
    const byChannel: Record<string, number> = {};
    for (const p of people) byChannel[p.channel] = (byChannel[p.channel] ?? 0) + 1;
    return {
      filters,
      total: people.length,
      with_phone: withPhone,
      with_email: withEmail,
      uploadable,
      social_only: social,
      by_channel: byChannel,
      capped: people.length >= MAX_PEOPLE,
      sample: people.slice(0, 50).map((p) => ({
        id: p.id,
        name: p.cod_orders[0]?.customer_name ?? p.name,
        channel: p.channel,
        handle: p.handle && !p.handle.match(/^[0-9a-f-]{36}$/i) ? p.handle : null,
        brand: p.brand?.name ?? null,
        interest: p.brief?.art_type ?? null,
        stage: p.stage,
        temperature: p.temperature,
        bought: p.cod_orders.length > 0 || BUYER_STAGES.includes(p.stage),
        has_phone: Boolean(normPhone(p.phone)),
        has_email: Boolean(normEmail(p.email)),
        last_message_at: p.last_client_message_at,
      })),
    };
  }

  async export(input: Partial<AudienceFilters>, format: ExportFormat, actorId: string, audienceId?: string) {
    const filters = cleanFilters(input);
    const people = await this.people(filters);
    let body: string;
    let count: number;
    if (format === 'team') {
      count = people.length;
      body = csv(
        ['Name', 'Channel', 'Handle', 'Brand', 'Phone', 'Email', 'Country', 'Interest', 'Stage', 'Temperature', 'Bought', 'Campaign', 'Last message'],
        people.map((p) => [
          p.cod_orders[0]?.customer_name ?? p.name ?? '',
          p.channel,
          p.handle && !p.handle.match(/^[0-9a-f-]{36}$/i) ? p.handle : '',
          p.brand?.name ?? '',
          p.phone ? `+${p.phone}` : '',
          p.email ?? '',
          p.country ?? '',
          p.brief?.art_type ?? '',
          p.stage,
          p.temperature ?? '',
          p.cod_orders.length > 0 || BUYER_STAGES.includes(p.stage) ? 'yes' : 'no',
          p.campaign?.name ?? '',
          p.last_client_message_at?.toISOString().slice(0, 10) ?? '',
        ]),
      );
    } else {
      const rows = this.meta(people, format === 'meta_hashed');
      count = rows.length;
      body = csv(['email', 'phone', 'fn', 'ln', 'ct', 'country'], rows.map((row) => [row.email, row.phone, row.fn, row.ln, row.ct, row.country]));
    }
    await this.audit.record({ actorId, action: 'audience.exported', entityType: 'audience', entityId: audienceId, details: { format, people: count, filters } as unknown as Prisma.InputJsonValue });
    if (audienceId) await this.prisma.audience.updateMany({ where: { id: audienceId }, data: { last_export_at: new Date(), last_count: count } });
    return { body: format === 'team' ? `﻿${body}` : body, count };
  }

  // ---------- Saved lists ----------

  async list() {
    const rows = await this.prisma.audience.findMany({ orderBy: { created_at: 'desc' }, include: { brand: { select: { id: true, name: true, color: true } } } });
    return rows.map((row) => ({ ...row, filters: cleanFilters(row.filters as Partial<AudienceFilters>) }));
  }

  async save(input: { name: string; filters: Partial<AudienceFilters> }, actorId: string, id?: string) {
    const filters = cleanFilters(input.filters);
    const count = await this.prisma.lead.count({ where: this.where(filters) });
    const data = { name: input.name.trim(), brand_id: filters.brand_id, filters: filters as unknown as Prisma.InputJsonValue, last_count: count };
    if (id) {
      const found = await this.prisma.audience.findUnique({ where: { id }, select: { id: true } });
      if (!found) throw new NotFoundException('List not found.');
      return this.prisma.audience.update({ where: { id }, data });
    }
    const row = await this.prisma.audience.create({ data: { ...data, created_by: actorId } });
    await this.audit.record({ actorId, action: 'audience.saved', entityType: 'audience', entityId: row.id, details: { name: row.name } });
    return row;
  }

  async get(id: string) {
    const row = await this.prisma.audience.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('List not found.');
    return row;
  }

  async remove(id: string) {
    const found = await this.prisma.audience.deleteMany({ where: { id } });
    if (!found.count) throw new NotFoundException('List not found.');
    return { ok: true };
  }
}
