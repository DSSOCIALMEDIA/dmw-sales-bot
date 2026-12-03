import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Injectable,
  NotFoundException,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  StreamableFile,
  UnauthorizedException,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { FilesInterceptor } from '@nestjs/platform-express';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { LeadStage, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Public, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.decorators';
import { RealtimeGateway, visitorSecret } from '../channels/realtime.gateway';
import { ZodPipe } from '../common/zod.pipe';
import { LeadsService } from '../leads/leads.service';
import type { UploadedImage } from '../leads/leads.service';
import { PrismaService } from '../prisma/prisma.service';
import { AiService } from './ai.service';
import type { AiSettingsInput } from './ai.service';
import { botText } from './bot-rules';
import { brainLanguage, brainOf, greetingLine } from './brand-brain';
import { BotService } from './bot.service';
import { KnowledgeService } from './knowledge.service';
import { artworkAllowed, artworkMessage, artworkSchema, widgetOrigins } from './widget';
import type { ArtworkInput } from './widget';
import { NOT_TEST } from '../leads/leads.service';
import type { KnowledgeInput } from './knowledge.service';

const optionalKey = z.string().trim().max(300).optional().or(z.literal('')).transform((value) => value || undefined);
const modelName = z.string().trim().regex(/^[\w.-]{3,80}$/, 'Check the model name');
const aiSchema = z.object({
  provider: z.enum(['claude', 'gemini', 'groq']),
  enabled: z.boolean(),
  claude_model: modelName,
  gemini_model: modelName,
  groq_model: z.string().trim().regex(/^[\w./-]{3,80}$/, 'Check the model name'),
  groq_vision_model: z.string().trim().regex(/^[\w./-]{3,80}$/, 'Check the vision model name').default('qwen/qwen3.8-27b'),
  brand_name: z.string().trim().min(1).max(80),
  claude_key: optionalKey,
  gemini_key: optionalKey,
  groq_key: optionalKey,
});
const knowledgeSchema = z.object({
  title: z.string().trim().min(1).max(150),
  kind: z.enum(['service', 'faq', 'policy', 'portfolio']),
  body: z.string().trim().min(1).max(20_000),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  brand_id: z.string().uuid().nullable().optional(),
});
const stageSchema = z.object({ stage: z.enum(LeadStage), reason: z.string().trim().max(300).optional() });

@Roles(Role.SUPER_ADMIN)
@Controller('admin/ai')
export class AiAdminController {
  constructor(
    private readonly ai: AiService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  status() {
    return this.ai.status();
  }

  @Put()
  async save(@CurrentUser() user: AuthUser, @Body(new ZodPipe(aiSchema as never)) body: AiSettingsInput) {
    const status = await this.ai.save(body);
    await this.audit.record({ actorId: user.id, action: 'bot.settings_updated', entityType: 'ai-config', entityId: '1', details: { enabled: body.enabled, provider: body.provider } });
    return status;
  }

  @Post('test')
  @HttpCode(200)
  test() {
    return this.ai.test();
  }
}

@Roles(Role.SUPER_ADMIN)
@Controller('knowledge')
export class KnowledgeController {
  constructor(private readonly knowledge: KnowledgeService) {}

  @Get()
  list(@Query('brand_id') brandId?: string) {
    return this.knowledge.list(brandId && /^[0-9a-f-]{36}$/i.test(brandId) ? brandId : undefined);
  }

  @Post()
  create(@Body(new ZodPipe(knowledgeSchema as never)) body: KnowledgeInput) {
    return this.knowledge.create(body);
  }

  @Post('reindex')
  @HttpCode(200)
  reindex() {
    return this.knowledge.reindex();
  }

  @Put(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(knowledgeSchema as never)) body: KnowledgeInput) {
    return this.knowledge.update(id, body);
  }

  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.knowledge.remove(id);
  }
}

@Controller()
export class PipelineController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bot: BotService,
    private readonly leads: LeadsService,
    private readonly realtime: RealtimeGateway,
    private readonly audit: AuditService,
  ) {}

  @Roles(Role.SUPER_ADMIN, Role.SELLER, Role.PM)
  @Get('pipeline')
  async pipeline(@CurrentUser() user: AuthUser) {
    const production: LeadStage[] = [LeadStage.BOOKED, LeadStage.IN_PRODUCTION, LeadStage.QC, LeadStage.DELIVERED];
    const where =
      user.role === Role.SUPER_ADMIN ? {}
      : user.role === Role.PM ? { stage: { in: production } }
      : { OR: [{ assigned_seller_id: user.id }, { assigned_seller_id: null }] };
    return this.prisma.lead.findMany({
      where: { AND: [where, NOT_TEST] },
      orderBy: { updated_at: 'desc' },
      take: 500,
      select: {
        id: true, name: true, handle: true, channel: true, stage: true, score: true, temperature: true, lost_reason: true,
        brief: { select: { art_type: true, deadline: true } },
        quotes: { orderBy: { created_at: 'desc' }, take: 1, select: { total: true, currency: true } },
      },
    });
  }

  @Roles(Role.SUPER_ADMIN, Role.SELLER, Role.PM)
  @Post('leads/:id/stage')
  @HttpCode(200)
  async move(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(stageSchema as never)) body: { stage: LeadStage; reason?: string },
  ) {
    const lead = await this.prisma.lead.findUnique({ where: { id } });
    const hidden =
      !lead ||
      (user.role === Role.SELLER && lead.assigned_seller_id && lead.assigned_seller_id !== user.id) ||
      (user.role === Role.PM && !([LeadStage.BOOKED, LeadStage.IN_PRODUCTION, LeadStage.QC] as LeadStage[]).includes(lead.stage));
    if (hidden) throw new NotFoundException('Lead not found.');
    const error = await this.bot.moveStage(id, lead.stage, body.stage, { reason: body.reason }, user.id);
    if (error) throw new BadRequestException(error);
    return { ok: true };
  }

  @Roles(Role.SUPER_ADMIN, Role.SELLER)
  @Post('leads/:id/draft')
  @HttpCode(200)
  async draft(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.leads.detail(user, id);
    try {
      return await this.bot.draft(id);
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Could not write a draft.');
    }
  }

  @Roles(Role.SUPER_ADMIN, Role.SELLER)
  @Get('handovers')
  handovers(@CurrentUser() user: AuthUser) {
    return this.prisma.handover.findMany({
      where: {
        closed_at: null,
        lead: NOT_TEST,
        ...(user.role === Role.SELLER
          ? { target_role: Role.SELLER, OR: [{ assigned_to: user.id }, { assigned_to: null }] }
          : {}),
      },
      orderBy: { due_at: 'asc' },
      include: {
        lead: { select: { id: true, name: true, handle: true, channel: true, stage: true } },
        assignee: { select: { id: true, name: true } },
      },
    });
  }

  @Roles(Role.SUPER_ADMIN, Role.SELLER)
  @Post('handovers/:id/close')
  @HttpCode(200)
  async close(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    const handover = await this.prisma.handover.findFirst({
      where: {
        id,
        closed_at: null,
        ...(user.role === Role.SELLER ? { target_role: Role.SELLER, OR: [{ assigned_to: user.id }, { assigned_to: null }] } : {}),
      },
    });
    if (!handover) throw new NotFoundException('Handover not found.');
    await this.prisma.handover.update({ where: { id }, data: { closed_at: new Date(), assigned_to: handover.assigned_to ?? user.id } });
    await this.audit.record({ actorId: user.id, action: 'lead.handover_closed', entityType: 'lead', entityId: handover.lead_id, details: { kind: handover.kind } });
    this.realtime.leadChanged(handover.lead_id);
    return { ok: true };
  }
}

interface VisitorToken {
  lead: string;
  typ: 'visitor';
}

@Injectable()
export class VisitorAuth {
  constructor(private readonly jwt: JwtService) {}

  sign(leadId: string) {
    return this.jwt.signAsync({ lead: leadId, typ: 'visitor' }, { secret: visitorSecret(), expiresIn: 60 * 60 * 24 * 30 });
  }

  async leadId(header?: string) {
    try {
      const payload = await this.jwt.verifyAsync<VisitorToken>((header ?? '').replace(/^Bearer /, ''), { secret: visitorSecret() });
      if (payload.typ === 'visitor') return payload.lead;
    } catch {
      // Falls through to the error below.
    }
    throw new UnauthorizedException('This chat has ended. Please start again.');
  }
}

@Controller('public/chat')
export class PublicChatController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly visitor: VisitorAuth,
    private readonly leads: LeadsService,
    private readonly ai: AiService,
  ) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('start')
  async start(@Body(new ZodPipe(z.object({ source: z.string().trim().max(120).optional(), brand: z.string().uuid().optional().catch(undefined) }) as never)) body: { source?: string; brand?: string }) {
    const config = await this.ai.config();
    const ready = this.ai.isReady(config);
    // Phase 12: a chat link can name a brand (/chat?brand=...). Paused or unknown brands use the main brand.
    const row = body.brand ? await this.prisma.brand.findFirst({ where: { id: body.brand, active: true } }) : await this.prisma.brand.findFirst({ where: { is_default: true } });
    const brain = brainOf(row, config.brand_name);
    const language = brainLanguage(brain, 'en') ?? 'en';
    const greeting = ready
      ? greetingLine(brain, botText('disclosure', language, { brand: brain.name }), brain.sells === 'GOODS' ? botText('how_can_i_help', language) : botText('ask_art_type', language))
      : `Welcome to ${brain.name}. Tell us what you need and our team will reply here.`;
    const lead = await this.leads.startWebsiteChat(randomUUID(), body.source, greeting, ready, row?.id);
    return { token: await this.visitor.sign(lead.id) };
  }

  /** Phase 12: the brand name for the chat header. */
  @Public()
  @SkipThrottle()
  @Get('brand')
  async brand(@Headers('authorization') authorization?: string) {
    const leadId = await this.visitor.leadId(authorization);
    const lead = await this.prisma.lead.findUnique({ where: { id: leadId }, select: { brand: { select: { name: true } } } });
    return { name: lead?.brand?.name ?? (await this.ai.config()).brand_name };
  }

  @Public()
  @SkipThrottle()
  @Get('messages')
  async messages(@Headers('authorization') authorization?: string) {
    const leadId = await this.visitor.leadId(authorization);
    const rows = await this.prisma.leadMessage.findMany({
      where: { lead_id: leadId },
      orderBy: { sent_at: 'asc' },
      take: 200,
      select: { id: true, direction: true, sender: true, text: true, attachments: true, sent_at: true },
    });
    return rows.map((row) => ({
      ...row,
      // Phase 10: sample pictures carry a public address (src) the page can show.
      attachments: (row.attachments as { kind: string; filename?: string; src?: string }[]).map(({ kind, filename, src }) => ({ kind, filename, ...(src ? { src } : {}) })),
    }));
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('messages')
  @UseInterceptors(FilesInterceptor('images', 3, { limits: { fileSize: 5 * 1024 * 1024, files: 3, fields: 3, fieldSize: 8 * 1024 } }))
  async send(
    @Headers('authorization') authorization: string | undefined,
    @Body(new ZodPipe(z.object({ text: z.string().trim().max(2000).default('') }) as never)) body: { text: string },
    @UploadedFiles() images?: UploadedImage[],
  ) {
    const leadId = await this.visitor.leadId(authorization);
    if (!body.text && !images?.length) throw new BadRequestException('Write a message or add an image.');
    await this.leads.ingestWebsiteChat(leadId, body.text, images ?? []);
    return { ok: true };
  }

  /** "Order similar" on a shop page: the chat is told which piece the client means. */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('artwork')
  async artwork(@Headers('authorization') authorization: string | undefined, @Body(new ZodPipe(artworkSchema as never)) body: ArtworkInput) {
    const leadId = await this.visitor.leadId(authorization);
    if (!artworkAllowed(body.url, widgetOrigins())) throw new BadRequestException('This piece is not from our shop.');
    await this.leads.ingestWebsiteChat(leadId, artworkMessage(body.title, body.url), []);
    return { ok: true };
  }

  @Public()
  @SkipThrottle()
  @Get('messages/:id/attachments/:index')
  async attachment(
    @Headers('authorization') authorization: string | undefined,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('index', ParseIntPipe) index: number,
  ) {
    const leadId = await this.visitor.leadId(authorization);
    const file = await this.leads.attachmentFor(leadId, id, index);
    return new StreamableFile(file.data, { type: file.mime_type, disposition: 'inline' });
  }
}

