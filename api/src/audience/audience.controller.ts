import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Role } from '@prisma/client';
import type { Response } from 'express';
import { z } from 'zod';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.decorators';
import { ZodPipe } from '../common/zod.pipe';
import type { AudienceFilters } from './audience-rules';
import { AudienceService } from './audience.service';
import type { ExportFormat } from './audience.service';

// The service cleans every filter again. This only keeps the request small.
const filtersSchema = z.object({}).passthrough();
const previewSchema = z.object({ filters: filtersSchema.default({}) });
const saveSchema = z.object({ name: z.string().trim().min(2, 'Give the list a name').max(80), filters: filtersSchema.default({}) });
const exportSchema = z.object({
  filters: filtersSchema.default({}),
  format: z.enum(['meta_hashed', 'meta_plain', 'team']).default('meta_hashed'),
  audience_id: z.string().uuid().optional(),
});

/** Phase 14: lists of interested people. Downloads are for the admin only and are written to the audit log. */
@Roles(Role.SUPER_ADMIN, Role.SELLER)
@Controller('audiences')
export class AudienceController {
  constructor(private readonly audiences: AudienceService) {}

  @Get()
  list() {
    return this.audiences.list();
  }

  @Post('preview')
  @HttpCode(200)
  preview(@Body(new ZodPipe(previewSchema as never)) body: { filters: Partial<AudienceFilters> }) {
    return this.audiences.preview(body.filters);
  }

  @Roles(Role.SUPER_ADMIN)
  @Post('export')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async export(
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(exportSchema as never)) body: { filters: Partial<AudienceFilters>; format: ExportFormat; audience_id?: string },
    @Res({ passthrough: true }) res: Response,
  ) {
    const file = await this.audiences.export(body.filters, body.format, user.id, body.audience_id);
    const name = body.format === 'team' ? 'interested-people' : body.format === 'meta_hashed' ? 'meta-audience-hashed' : 'meta-audience';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
    res.setHeader('X-People-Count', String(file.count));
    res.setHeader('Access-Control-Expose-Headers', 'X-People-Count');
    return file.body;
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body(new ZodPipe(saveSchema as never)) body: { name: string; filters: Partial<AudienceFilters> }) {
    return this.audiences.save(body, user.id);
  }

  @Put(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(saveSchema as never)) body: { name: string; filters: Partial<AudienceFilters> }) {
    return this.audiences.save(body, user.id, id);
  }

  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.audiences.remove(id);
  }
}
