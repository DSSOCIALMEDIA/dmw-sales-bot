import { Body, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { Role } from '@prisma/client';
import { z } from 'zod';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.decorators';
import { RealtimeGateway } from '../channels/realtime.gateway';
import { ZodPipe } from '../common/zod.pipe';
import { LeadsService } from '../leads/leads.service';
import { PrismaService } from '../prisma/prisma.service';
import { DesignAnalystService } from './design-analyst.service';
import type { DesignReportPatch } from './design-analyst.service';

const risk = z.enum(['none', 'low', 'medium', 'high']);
const patchSchema = z
  .object({
    style: z.string().trim().max(120).nullable(),
    subjects: z.array(z.string().trim().min(1).max(80)).max(12),
    subject_count: z.number().int().min(0).max(50),
    framing: z.enum(['headshot', 'half_body', 'full_body']).nullable(),
    background: z.enum(['none', 'simple', 'detailed']).nullable(),
    complexity: z.number().int().min(1).max(5),
    photo_quality: z.enum(['good', 'ok', 'poor']),
    suggested_tier: z.enum(['basic', 'standard', 'premium']),
    suggested_days: z.number().int().min(1).max(120).nullable(),
    notes: z.string().trim().max(600),
    plain_reading: z.string().trim().min(1).max(400),
    ip_risk: risk,
    copy_risk: risk,
    policy_flag: z.enum(['clear', 'review', 'blocked']),
  })
  .partial()
  .strict();

@Roles(Role.SUPER_ADMIN, Role.SELLER)
@Controller()
export class DesignController {
  constructor(
    private readonly design: DesignAnalystService,
    private readonly leads: LeadsService,
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeGateway,
  ) {}

  @Get('leads/:id/design-reports')
  async list(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.leads.detail(user, id);
    return this.design.list(id);
  }

  @Post('leads/:id/design-reports/analyse')
  @HttpCode(200)
  async analyse(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.leads.detail(user, id);
    const reports = await this.design.reanalyse(id, user.id);
    this.realtime.leadChanged(id);
    return reports;
  }

  @Patch('design-reports/:id')
  async update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(patchSchema as never)) body: DesignReportPatch,
  ) {
    const owner = await this.prisma.designReport.findUnique({ where: { id }, select: { brief: { select: { lead_id: true } } } });
    if (!owner) throw new NotFoundException('Report not found.');
    // Throws when this seller may not see the lead.
    await this.leads.detail(user, owner.brief.lead_id);
    const result = await this.design.update(id, body, user);
    this.realtime.leadChanged(result.lead_id);
    return result.report;
  }
}
