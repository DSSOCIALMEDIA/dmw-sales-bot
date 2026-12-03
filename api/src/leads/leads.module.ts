import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Headers,
  HttpCode,
  Module,
  NotFoundException,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  StreamableFile,
  UnauthorizedException,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import type { RawBodyRequest } from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { Channel, LeadStage, Role, Temperature } from '@prisma/client';
import type { Request } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { AiService } from '../bot/ai.service';
import {
  AiAdminController,
  KnowledgeController,
  PipelineController,
  PublicChatController,
  VisitorAuth,
} from '../bot/bot.controllers';
import { BotService } from '../bot/bot.service';
import { WidgetController } from '../bot/widget.controller';
import { DesignController } from '../design-analyst/design.controller';
import { DesignAnalystService } from '../design-analyst/design-analyst.service';
import {
  PaymentsController,
  PublicQuoteController,
  QuotesController,
  ShopifyAdminController,
  ShopifyWebhookController,
} from '../quotes/quotes.controller';
import { QuotesService } from '../quotes/quotes.service';
import { FollowupsController } from '../followups/followups.controller';
import { FollowupsService } from '../followups/followups.service';
import { ShopifyService } from '../quotes/shopify.service';
import { ProductionController, PublicProductionController } from '../production/production.controller';
import { ProductionService } from '../production/production.service';
import { GrowthController, LeadGrowthController, PublicGrowthController } from '../growth/growth.controller';
import { GrowthService } from '../growth/growth.service';
import { CampaignsController, PublicCampaignController } from '../campaigns/campaigns.controller';
import { CampaignsService } from '../campaigns/campaigns.service';
import { BrandsController, PublicConnectController } from '../brands/brands.controller';
import { BrandsService } from '../brands/brands.service';
import { CatalogController, CodOrdersController, PublicCatalogController } from '../catalog/catalog.controller';
import { CatalogService } from '../catalog/catalog.service';
import { CodOrdersService } from '../catalog/cod-orders.service';
import { AudienceController } from '../audience/audience.controller';
import { AudienceService } from '../audience/audience.service';
import { ProspectsController } from '../prospects/prospects.controller';
import { ProspectsService } from '../prospects/prospects.service';
import { PlatformsController, PlatformWebhookController } from '../platforms/platforms.controller';
import { PlatformsService } from '../platforms/platforms.service';
import { ClientRequestsService } from '../hub/client-requests.service';
import { ConnectorsService } from '../hub/connectors.service';
import { ListingsService } from '../hub/listings.service';
import {
  ClientRequestsController,
  ConnectorsController,
  ListingsController,
  PublicConnectorsController,
  PublicRequestsController,
  ReplyDraftsController,
} from '../hub/hub.controllers';
import { KnowledgeService } from '../bot/knowledge.service';
import { CurrentUser, Public, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.decorators';
import { RealtimeGateway } from '../channels/realtime.gateway';
import { WebhookWorker } from '../channels/webhook-worker.service';
import { WhatsAppAdapter } from '../channels/whatsapp.adapter';
import type { WhatsAppSettingsInput } from '../channels/whatsapp.adapter';
import { ChannelRegistry } from '../channels/channel-registry.service';
import { InstagramAdapter, MessengerAdapter, MetaTokenRefresher } from '../channels/meta.adapter';
import type { MetaSettingsInput } from '../channels/meta.adapter';
import { ZodPipe } from '../common/zod.pipe';
import { AnalyticsService } from '../analytics/analytics.service';
import { AnalyticsController, TrainingController } from '../training/training.controller';
import { TrainingService } from '../training/training.service';
import { LeadsService } from './leads.service';
import type { LeadPatch, LeadQuery, OutsideChatInput, UploadedImage, WebFormInput } from './leads.service';

const flag = z.enum(['true', 'false']).transform((value) => value === 'true').optional();
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional().transform((value) => value || null);

const listSchema = z.object({
  channel: z.enum(Channel).optional(),
  stage: z.enum(LeadStage).optional(),
  temperature: z.enum(Temperature).optional(),
  assigned: z.enum(['me', 'none']).optional(),
  unread: flag,
  handover: flag,
  q: z.string().trim().max(100).optional(),
  brand_id: z.string().uuid().optional(),
  take: z.coerce.number().int().min(1).max(200).default(100),
});

const patchSchema = z
  .object({
    name: optionalText(120),
    phone: optionalText(30),
    email: z.union([z.literal(''), z.null(), z.string().trim().toLowerCase().email()]).optional().transform((value) => value || null),
    country: z.union([z.literal(''), z.null(), z.string().trim().toUpperCase().length(2)]).optional().transform((value) => value || null),
    timezone: optionalText(60),
    language: optionalText(12),
    source_tag: optionalText(60),
    assigned_seller_id: z.uuid().nullable(),
  })
  .partial();

const formSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(200),
  phone: z.string().trim().max(30).optional().or(z.literal('')).transform((value) => value || undefined),
  country: z.string().trim().toUpperCase().length(2).optional().or(z.literal('')).transform((value) => value || undefined),
  art_type: z.string().trim().min(1).max(80),
  purpose: z.string().trim().max(200).optional().or(z.literal('')).transform((value) => value || undefined),
  deadline: z.iso.date().optional().or(z.literal('')).transform((value) => value || undefined),
  message: z.string().trim().min(5, 'Please tell us a little more').max(3000),
  reference_links: z.array(z.url({ protocol: /^https?$/ }).max(500)).max(5).default([]),
  source_tag: z.string().trim().max(60).optional(),
  website: z.string().max(0, 'Rejected').optional(), // Hidden field that only bots fill in.
});

const channelSchema = z.object({
  enabled: z.boolean(),
  phone_number_id: z.string().trim().regex(/^\d*$/, 'Use numbers only').max(40),
  business_account_id: z.string().trim().regex(/^\d*$/, 'Use numbers only').max(40),
  graph_version: z.string().trim().regex(/^v\d+\.\d+$/, 'Use a version such as v24.0'),
  access_token: z.string().trim().max(1000).optional(),
  app_secret: z.string().trim().max(200).optional(),
  verify_token: z.string().trim().max(200).optional(),
});

const metaSchema = z.object({
  enabled: z.boolean(),
  account_id: z.string().trim().regex(/^\d*$/, 'Use numbers only').max(40),
  graph_version: z.string().trim().regex(/^v\d+\.\d+$/, 'Use a version such as v24.0'),
  human_agent_approved: z.boolean().default(false),
  access_token: z.string().trim().max(1000).optional(),
  app_secret: z.string().trim().max(200).optional(),
  verify_token: z.string().trim().max(200).optional(),
});

const outsideSchema = z.object({
  channel: z.enum(['TIKTOK', 'MANUAL']),
  source: z.string().trim().toLowerCase().regex(/^[a-z0-9_]{2,30}$/, 'Use a short name such as fiverr'),
  handle: z.string().trim().min(1).max(100),
  name: z.string().trim().max(120).optional().or(z.literal('')).transform((value) => value || undefined),
  text: z.string().trim().min(1).max(4000),
});

@Roles(Role.SUPER_ADMIN, Role.SELLER)
@Controller('leads')
export class LeadsController {
  constructor(private readonly leads: LeadsService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query(new ZodPipe(listSchema as never)) query: LeadQuery) {
    return this.leads.list(user, query);
  }

  @Get('meta/sellers')
  sellers() {
    return this.leads.sellers();
  }

  /** Section 14: remove a client's personal data. Super admin only, typed confirmation. */
  @Roles(Role.SUPER_ADMIN)
  @Post(':id/delete-personal-data')
  @HttpCode(200)
  deletePersonal(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(z.object({ confirm: z.literal('DELETE') }) as never)) _body: { confirm: 'DELETE' }) {
    return this.leads.deletePersonalData(user, id);
  }

  /** TikTok or a chat pasted from Behance, Fiverr, Reddit or LinkedIn. */
  @Post('outside-chat')
  outside(@CurrentUser() user: AuthUser, @Body(new ZodPipe(outsideSchema as never)) body: OutsideChatInput) {
    return this.leads.logOutsideChat(user, body);
  }

  @Get(':id')
  detail(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.leads.detail(user, id);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(patchSchema as never)) body: LeadPatch,
  ) {
    return this.leads.update(user, id, body);
  }

  @Post(':id/read')
  @HttpCode(200)
  read(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.leads.markRead(user, id);
  }

  @Post(':id/pause')
  @HttpCode(200)
  pause(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(z.object({ paused: z.boolean() }))) body: { paused: boolean },
  ) {
    return this.leads.setPaused(user, id, body.paused);
  }

  @Get(':id/messages')
  messages(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.leads.messages(user, id);
  }

  @Post(':id/messages')
  send(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(z.object({ text: z.string().trim().min(1).max(4096) }))) body: { text: string },
  ) {
    return this.leads.sendMessage(user, id, { kind: 'text', text: body.text });
  }

  @Post(':id/template')
  template(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(
      new ZodPipe(
        z.object({
          name: z.string().trim().regex(/^[a-z0-9_]{1,512}$/, 'Use the exact template name'),
          language: z.string().trim().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, 'Use a code such as en or en_US'),
        }),
      ),
    )
    body: { name: string; language: string },
  ) {
    return this.leads.sendMessage(user, id, { kind: 'template', ...body });
  }

  @Get(':id/messages/:messageId/attachments/:index')
  @Header('Cache-Control', 'private, max-age=3600')
  async attachment(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Param('index', ParseIntPipe) index: number,
  ) {
    const file = await this.leads.attachment(user, id, messageId, index);
    return new StreamableFile(file.data, { type: file.mime_type, disposition: 'inline' });
  }
}

@Controller('public')
export class PublicLeadsController {
  constructor(private readonly leads: LeadsService) {}

  @Public()
  @Get('art-types')
  artTypes() {
    return this.leads.artTypes();
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('lead-form')
  @HttpCode(201)
  @UseInterceptors(
    FilesInterceptor('images', 5, { limits: { fileSize: 5 * 1024 * 1024, files: 5, fields: 15, fieldSize: 8 * 1024 } }),
  )
  submit(
    @Body(new ZodPipe(formSchema as never)) body: WebFormInput,
    @UploadedFiles() images?: UploadedImage[],
  ) {
    return this.leads.submitWebForm(body, images ?? []);
  }
}

@SkipThrottle()
@Controller('webhooks/whatsapp')
export class WhatsAppWebhookController {
  constructor(
    private readonly whatsapp: WhatsAppAdapter,
    private readonly worker: WebhookWorker,
  ) {}

  @Public()
  @Get()
  @Header('Content-Type', 'text/plain')
  async verify(
    @Query('hub.mode') mode?: string,
    @Query('hub.verify_token') token?: string,
    @Query('hub.challenge') challenge?: string,
  ) {
    if (!(await this.whatsapp.verifyChallenge(mode, token))) throw new ForbiddenException('Verification failed.');
    return challenge ?? '';
  }

  @Public()
  @Post()
  @HttpCode(200)
  async receive(
    @Req() request: RawBodyRequest<Request>,
    @Headers('x-hub-signature-256') signature?: string,
  ) {
    if (!(await this.whatsapp.verifySignature(request.rawBody, signature))) {
      throw new UnauthorizedException('Invalid signature.');
    }
    await this.worker.enqueue(Channel.WHATSAPP, request.rawBody as Buffer, request.body);
    return { received: true };
  }
}

/** Instagram and Messenger webhooks: verified with the app secret, saved, answered at once. */
abstract class MetaWebhookController {
  protected abstract readonly channel: Channel;
  constructor(
    protected readonly registry: ChannelRegistry,
    protected readonly worker: WebhookWorker,
  ) {}

  @Public()
  @Get()
  @Header('Content-Type', 'text/plain')
  async verify(@Query('hub.mode') mode?: string, @Query('hub.verify_token') token?: string, @Query('hub.challenge') challenge?: string) {
    if (!(await this.registry.meta(this.channel).verifyChallenge(mode, token))) throw new ForbiddenException('Verification failed.');
    return challenge ?? '';
  }

  @Public()
  @Post()
  @HttpCode(200)
  async receive(@Req() request: RawBodyRequest<Request>, @Headers('x-hub-signature-256') signature?: string) {
    if (!(await this.registry.meta(this.channel).verifySignature(request.rawBody, signature))) throw new UnauthorizedException('Invalid signature.');
    await this.worker.enqueue(this.channel, request.rawBody as Buffer, request.body);
    return { received: true };
  }
}

@SkipThrottle()
@Controller('webhooks/instagram')
export class InstagramWebhookController extends MetaWebhookController {
  protected readonly channel = Channel.INSTAGRAM;
  constructor(registry: ChannelRegistry, worker: WebhookWorker) {
    super(registry, worker);
  }
}

@SkipThrottle()
@Controller('webhooks/messenger')
export class MessengerWebhookController extends MetaWebhookController {
  protected readonly channel = Channel.MESSENGER;
  constructor(registry: ChannelRegistry, worker: WebhookWorker) {
    super(registry, worker);
  }
}

@Roles(Role.SUPER_ADMIN)
@Controller('admin/channels')
export class ChannelsAdminController {
  constructor(
    private readonly whatsapp: WhatsAppAdapter,
    private readonly registry: ChannelRegistry,
    private readonly audit: AuditService,
  ) {}

  @Get('whatsapp')
  status() {
    return this.whatsapp.status();
  }

  @Put('whatsapp')
  async save(
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(channelSchema as never)) body: WhatsAppSettingsInput,
  ) {
    await this.whatsapp.save(body, user.id);
    await this.audit.record({
      actorId: user.id,
      action: 'channel.updated',
      entityType: 'channel',
      entityId: Channel.WHATSAPP,
      details: { enabled: body.enabled },
    });
    return this.whatsapp.status();
  }

  @Post('whatsapp/test')
  @HttpCode(200)
  test() {
    return this.whatsapp.testConnection();
  }

  @Get('meta/:name')
  metaStatus(@Param('name') name: string) {
    return this.registry.meta(metaChannel(name)).status();
  }

  @Put('meta/:name')
  async saveMeta(@CurrentUser() user: AuthUser, @Param('name') name: string, @Body(new ZodPipe(metaSchema as never)) body: MetaSettingsInput) {
    const channel = metaChannel(name);
    await this.registry.meta(channel).save(body, user.id);
    await this.audit.record({ actorId: user.id, action: 'channel.updated', entityType: 'channel', entityId: channel, details: { enabled: body.enabled, human_agent_approved: body.human_agent_approved } });
    return this.registry.meta(channel).status();
  }

  @Post('meta/:name/test')
  @HttpCode(200)
  testMeta(@Param('name') name: string) {
    return this.registry.meta(metaChannel(name)).testConnection();
  }

  @Post('meta/instagram/refresh')
  @HttpCode(200)
  async refresh(@CurrentUser() user: AuthUser) {
    await this.registry.instagram.refreshIfDue(true);
    await this.audit.record({ actorId: user.id, action: 'channel.token_refreshed', entityType: 'channel', entityId: Channel.INSTAGRAM });
    return this.registry.instagram.status();
  }
}

function metaChannel(name: string) {
  if (name === 'instagram') return Channel.INSTAGRAM;
  if (name === 'messenger') return Channel.MESSENGER;
  throw new NotFoundException('Unknown channel.');
}

@Module({
  controllers: [
    ChannelsAdminController,
    AiAdminController,
    KnowledgeController,
    PipelineController,
    DesignController,
    QuotesController,
    PaymentsController,
    PublicQuoteController,
    ShopifyWebhookController,
    ShopifyAdminController,
    FollowupsController,
    ProductionController,
    PublicProductionController,
    LeadsController,
    PublicChatController,
    WidgetController,
    PublicLeadsController,
    WhatsAppWebhookController,
    InstagramWebhookController,
    MessengerWebhookController,
    TrainingController,
    AnalyticsController,
    GrowthController,
    LeadGrowthController,
    PublicGrowthController,
    CampaignsController,
    PublicCampaignController,
    BrandsController,
    PublicConnectController,
    CatalogController,
    CodOrdersController,
    PublicCatalogController,
    AudienceController,
    ProspectsController,
    PlatformsController,
    PlatformWebhookController,
    ConnectorsController,
    ReplyDraftsController,
    PublicConnectorsController,
    ListingsController,
    ClientRequestsController,
    PublicRequestsController,
  ],
  providers: [
    LeadsService,
    CampaignsService,
    BrandsService,
    CatalogService,
    CodOrdersService,
    AudienceService,
    ProspectsService,
    PlatformsService,
    ConnectorsService,
    ListingsService,
    ClientRequestsService,
    WhatsAppAdapter,
    InstagramAdapter,
    MessengerAdapter,
    MetaTokenRefresher,
    ChannelRegistry,
    TrainingService,
    AnalyticsService,
    WebhookWorker,
    RealtimeGateway,
    AiService,
    KnowledgeService,
    DesignAnalystService,
    BotService,
    ShopifyService,
    ProductionService,
    GrowthService,
    QuotesService,
    FollowupsService,
    VisitorAuth,
  ],
})
export class LeadsModule {}
