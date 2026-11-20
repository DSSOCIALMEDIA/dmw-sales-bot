import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  StreamableFile,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { Role } from '@prisma/client';
import { z } from 'zod';
import { CurrentUser, Public, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.decorators';
import { ZodPipe } from '../common/zod.pipe';
import { DesignAnalystService } from '../design-analyst/design-analyst.service';
import type { UploadedImage } from '../leads/leads.service';
import { ProductionService } from './production.service';
import type { UploadParts } from './production.service';
import type { Gate } from './production-rules';

const assignSchema = z.object({ pm_id: z.uuid().nullable().optional(), artist_id: z.uuid().nullable().optional() });
const gateSchema = z.object({ pass: z.boolean(), ticked: z.record(z.string(), z.boolean()).default({}), notes: z.string().trim().max(1000).optional() });
const lateSchema = z.object({ reason: z.string().trim().min(3).max(500) });
const decisionSchema = z.object({ approve: z.boolean(), note: z.string().trim().max(1000).optional() });
const PARTS = ['preview', 'original', 'jpg', 'source'] as const;

function token(value: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(value)) throw new NotFoundException('This link is not valid.');
  return value;
}

@Roles(Role.SUPER_ADMIN, Role.PM, Role.ARTIST)
@Controller('orders')
export class ProductionController {
  constructor(
    private readonly production: ProductionService,
    private readonly design: DesignAnalystService,
  ) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.production.list(user);
  }

  @Roles(Role.SUPER_ADMIN, Role.PM)
  @Get('people')
  people() {
    return this.production.people();
  }

  @Roles(Role.SUPER_ADMIN, Role.PM)
  @Get('scores')
  scores() {
    return this.production.scores();
  }

  @Get(':id')
  detail(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.production.detail(id, user);
  }

  @Roles(Role.SUPER_ADMIN, Role.PM)
  @Post(':id/assign')
  @HttpCode(200)
  assign(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(assignSchema as never)) body: { pm_id?: string | null; artist_id?: string | null }) {
    return this.production.assign(id, body, user);
  }

  @Roles(Role.SUPER_ADMIN, Role.PM)
  @Post(':id/late-reason')
  @HttpCode(200)
  late(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(lateSchema as never)) body: { reason: string }) {
    return this.production.setLateReason(id, body.reason, user);
  }

  @Post(':id/upload/:kind')
  @UseInterceptors(
    FileFieldsInterceptor(PARTS.map((name) => ({ name, maxCount: 1 })), { limits: { fileSize: 25 * 1024 * 1024, files: 4, fields: 2 } }),
  )
  upload(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('kind') kind: string,
    @UploadedFiles() files: Partial<Record<(typeof PARTS)[number], UploadedImage[]>> = {},
  ) {
    if (kind !== 'sketch' && kind !== 'colour' && kind !== 'final') throw new BadRequestException('Unknown upload.');
    const parts: UploadParts = Object.fromEntries(PARTS.filter((name) => files[name]?.[0]).map((name) => [name, files[name]![0]]));
    return this.production.upload(id, kind, parts, user);
  }

  @Roles(Role.SUPER_ADMIN, Role.PM)
  @Post(':id/gates/:gate')
  @HttpCode(200)
  gate(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('gate', ParseIntPipe) gate: number,
    @Body(new ZodPipe(gateSchema as never)) body: { pass: boolean; ticked: Record<string, boolean>; notes?: string },
  ) {
    if (![1, 2, 3, 4].includes(gate)) throw new BadRequestException('Unknown gate.');
    return this.production.check(id, gate as Gate, body, user);
  }

  @Get(':id/files/:fileId/:part')
  async file(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('fileId', ParseUUIDPipe) fileId: string, @Param('part') part: string) {
    if (!(PARTS as readonly string[]).includes(part)) throw new NotFoundException('File not found.');
    const file = await this.production.staffFile(id, fileId, part as (typeof PARTS)[number], user);
    return new StreamableFile(file.data, { type: file.mime_type, disposition: part === 'preview' ? 'inline' : `attachment; filename="${file.filename.replace(/[^\w.-]/g, '_')}"` });
  }

  @Get(':id/references/:reportId')
  async reference(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('reportId', ParseUUIDPipe) reportId: string) {
    const leadId = await this.production.reportOrder(id, user);
    const image = await this.design.reportImage(reportId);
    if (image.lead_id !== leadId) throw new NotFoundException('Image not found.');
    return new StreamableFile(image.data, { type: image.mime_type, disposition: 'inline' });
  }
}

/** The client's side, on the same quote link. */
@Controller('public/quotes')
export class PublicProductionController {
  constructor(private readonly production: ProductionService) {}

  @Public()
  @SkipThrottle()
  @Get(':token/previews/:fileId')
  async preview(@Param('token') value: string, @Param('fileId', ParseUUIDPipe) fileId: string) {
    const file = await this.production.portalPreview(token(value), fileId);
    return new StreamableFile(file.data, { type: file.mime_type, disposition: 'inline' });
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get(':token/download/:type')
  async download(@Param('token') value: string, @Param('type') type: string) {
    if (type !== 'png' && type !== 'jpg' && type !== 'source') throw new NotFoundException('File not found.');
    const file = await this.production.portalDownload(token(value), type);
    return new StreamableFile(file.data, { type: file.mime_type, disposition: `attachment; filename="${file.filename}"` });
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':token/files/:fileId/decision')
  @HttpCode(200)
  async decide(@Param('token') value: string, @Param('fileId', ParseUUIDPipe) fileId: string, @Body(new ZodPipe(decisionSchema as never)) body: { approve: boolean; note?: string }) {
    await this.production.decide(token(value), fileId, body.approve, body.note);
    return { ok: true };
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':token/accept')
  @HttpCode(200)
  async accept(@Param('token') value: string) {
    await this.production.accept(token(value));
    return { ok: true };
  }
}
