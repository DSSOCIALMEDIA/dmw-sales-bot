import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { Role } from '@prisma/client';
import { z } from 'zod';
import { CurrentUser, Public, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.decorators';
import { ZodPipe } from '../common/zod.pipe';
import { ClientRequestsService } from './client-requests.service';
import type { ManualRequest, PublicRequest, RequestQuery } from './client-requests.service';
import { ConnectorsService } from './connectors.service';
import type { ConnectorInput } from './connectors.service';
import { LISTING_PLATFORMS, MODES, REQUEST_STATUSES } from './hub-rules';
import type { RequestStatus } from './hub-rules';
import { LISTING_STATUSES, ListingsService } from './listings.service';
import type { ListingInput } from './listings.service';

const words = z.array(z.string().trim().min(1).max(60)).max(40).optional();
const connectorSchema = z.object({
  platform: z.string().trim().min(2).max(40),
  name: z.string().trim().max(60).default(''),
  brand_id: z.string().uuid().nullable().default(null),
  mode: z.enum(MODES),
  enabled: z.boolean().default(true),
  secret: z.string().trim().max(300).nullable().optional(),
  config: z
    .object({
      channel_id: z.string().trim().max(100).nullable().optional(),
      host: z.string().trim().max(120).nullable().optional(),
      port: z.number().int().min(1).max(65535).nullable().optional(),
      secure: z.boolean().optional(),
      user: z.string().trim().max(200).nullable().optional(),
      folder: z.string().trim().max(100).nullable().optional(),
      sender_filter: z.string().trim().max(300).nullable().optional(),
      feed_url: z.string().trim().max(500).nullable().optional(),
      keywords: words,
      exclude: words,
      min_score: z.number().int().min(0).max(100).optional(),
      open_url: z.string().trim().max(500).nullable().optional(),
    })
    .default({}),
  style_note: z.string().trim().max(300).nullable().optional(),
});
const pasteSchema = z.object({
  name: z.string().trim().min(1, 'Write the client name').max(120),
  handle: z.string().trim().max(120).nullable().optional(),
  text: z.string().trim().min(2, 'Paste what the client wrote').max(4000),
  open_url: z.string().trim().max(500).nullable().optional(),
});
const mailSchema = z.object({
  from: z.string().trim().min(3, 'Write who sent the mail').max(300),
  subject: z.string().trim().max(300).default(''),
  text: z.string().trim().min(2, 'Paste the mail text').max(20000),
});
const draftSchema = z.object({ text: z.string().max(4000).optional() });

/** Phase 18: Platforms page. Sellers can read and paste messages; only the super admin connects platforms. */
@Roles(Role.SUPER_ADMIN, Role.SELLER)
@Controller('connectors')
export class ConnectorsController {
  constructor(private readonly connectors: ConnectorsService) {}

  @Get('catalog')
  catalog() {
    return this.connectors.catalog();
  }

  @Get()
  list(@Query('brand_id') brandId?: string) {
    return this.connectors.list(brandId && /^[0-9a-f-]{36}$/i.test(brandId) ? brandId : undefined);
  }

  @Roles(Role.SUPER_ADMIN)
  @Post()
  create(@CurrentUser() user: AuthUser, @Body(new ZodPipe(connectorSchema as never)) body: ConnectorInput) {
    return this.connectors.create(body, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Put(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(connectorSchema as never)) body: ConnectorInput) {
    return this.connectors.update(id, body, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.connectors.remove(id, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Post(':id/test')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  test(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.connectors.test(id, user.id);
  }

  @Post(':id/paste')
  paste(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(pasteSchema as never)) body: { name: string; handle?: string | null; text: string; open_url?: string | null }) {
    return this.connectors.pasteMessage(id, body, user);
  }

  @Post(':id/mail')
  mail(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(mailSchema as never)) body: { from: string; subject: string; text: string }) {
    return this.connectors.pasteMail(id, body, user);
  }
}

/** Phase 18: bot drafts waiting for a person (APPROVE and ASSIST). Phase 20 makes this the Approval queue. */
@Roles(Role.SUPER_ADMIN, Role.SELLER)
@Controller('reply-drafts')
export class ReplyDraftsController {
  constructor(private readonly connectors: ConnectorsService) {}

  @Get()
  list(@Query('connector_id') connectorId?: string, @Query('brand_id') brandId?: string) {
    const uuid = (value?: string) => (value && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined);
    return this.connectors.drafts({ connector_id: uuid(connectorId), brand_id: uuid(brandId) });
  }

  @Post(':id/send')
  @HttpCode(200)
  send(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(draftSchema as never)) body: { text?: string }) {
    return this.connectors.actOnDraft(id, 'send', body.text, user);
  }

  @Post(':id/copied')
  @HttpCode(200)
  copied(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(draftSchema as never)) body: { text?: string }) {
    return this.connectors.actOnDraft(id, 'copied', body.text, user);
  }

  @Post(':id/discard')
  @HttpCode(200)
  discard(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.connectors.actOnDraft(id, 'discard', undefined, user);
  }

  @Post(':id/regenerate')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  regenerate(@Param('id', ParseUUIDPipe) id: string) {
    return this.connectors.redraft(id);
  }
}

/** Telegram posts each message here, with the connector's key in X-Telegram-Bot-Api-Secret-Token. */
@SkipThrottle()
@Controller('public/connectors')
export class PublicConnectorsController {
  constructor(private readonly connectors: ConnectorsService) {}

  @Public()
  @Post(':id/telegram')
  @HttpCode(200)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  telegram(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Headers('x-telegram-bot-api-secret-token') key?: string) {
    return this.connectors.telegramInbound(id, key, body);
  }
}

// ---------- Listings ----------

const text = (max: number) => z.string().trim().max(max);
const listingSchema = z.object({
  brand_id: z.string().uuid(),
  title: text(140).min(2, 'Write a title'),
  pitch: text(300).optional(),
  description: text(6000).optional(),
  category: text(60).nullable().optional(),
  price: z.number().min(0).max(100_000_000).nullable().optional(),
  price_from: z.boolean().optional(),
  currency: z.string().trim().length(3).nullable().optional().or(z.literal('').transform(() => null)),
  delivery_days: z.number().int().min(0).max(365).nullable().optional(),
  included: z.array(text(200)).max(15).optional(),
  tags: z.array(text(40)).max(15).optional(),
  countries: z.array(text(2)).max(20).optional(),
  images: z.array(z.string().trim().max(1000)).max(10).optional(),
  url: text(500).nullable().optional(),
  status: z.enum(LISTING_STATUSES).optional(),
});
const listingUpdateSchema = listingSchema.partial().omit({ brand_id: true });
const versionsSchema = z.object({ platforms: z.array(z.enum(LISTING_PLATFORMS as [string, ...string[]])).min(1).max(12), ai: z.boolean().default(true) });
const postSchema = z.object({
  title: text(200).optional(),
  text: z.string().max(6000).optional(),
  status: z.enum(['DRAFT', 'APPROVED', 'PUBLISHED', 'PAUSED']).optional(),
  external_url: text(500).nullable().optional(),
});

@Roles(Role.SUPER_ADMIN, Role.SELLER)
@Controller('listings')
export class ListingsController {
  constructor(private readonly listings: ListingsService) {}

  @Get('platforms')
  platforms() {
    return this.listings.platforms();
  }

  @Get()
  list(@Query('brand_id') brandId?: string, @Query('status') status?: string) {
    return this.listings.list({ brand_id: brandId && /^[0-9a-f-]{36}$/i.test(brandId) ? brandId : undefined, status: (LISTING_STATUSES as readonly string[]).includes(status ?? '') ? status : undefined });
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.listings.get(id);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body(new ZodPipe(listingSchema as never)) body: ListingInput) {
    return this.listings.create(body, user.id);
  }

  @Post('from-map/:itemId')
  fromMap(@CurrentUser() user: AuthUser, @Param('itemId', ParseUUIDPipe) itemId: string) {
    return this.listings.fromMapItem(itemId, user.id);
  }

  @Post('from-product/:productId')
  fromProduct(@CurrentUser() user: AuthUser, @Param('productId', ParseUUIDPipe) productId: string) {
    return this.listings.fromProduct(productId, user.id);
  }

  @Put(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(listingUpdateSchema as never)) body: Partial<ListingInput>) {
    return this.listings.update(id, body, user.id);
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.listings.remove(id, user.id);
  }

  @Post(':id/versions')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  versions(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(versionsSchema as never)) body: { platforms: string[]; ai: boolean }) {
    return this.listings.makeVersions(id, body.platforms, body.ai, user.id);
  }

  @Put('posts/:postId')
  updatePost(@CurrentUser() user: AuthUser, @Param('postId', ParseUUIDPipe) postId: string, @Body(new ZodPipe(postSchema as never)) body: { title?: string; text?: string; status?: string; external_url?: string | null }) {
    return this.listings.updatePost(postId, body, user.id);
  }

  @Post('posts/:postId/publish')
  @HttpCode(200)
  publish(@CurrentUser() user: AuthUser, @Param('postId', ParseUUIDPipe) postId: string) {
    return this.listings.publish(postId, user.id);
  }
}

// ---------- Client requests ----------

const querySchema = z.object({
  brand_id: z.string().uuid().optional(),
  source: z.string().trim().max(20).optional(),
  status: z.enum(REQUEST_STATUSES).optional(),
  min_score: z.coerce.number().int().min(0).max(100).optional(),
  country: z.string().trim().length(2).optional(),
  q: z.string().trim().max(100).optional(),
  days: z.coerce.number().int().min(1).max(365).optional(),
  page: z.coerce.number().int().min(1).max(1000).optional(),
});
const manualSchema = z.object({
  brand_id: z.string().uuid(),
  text: z.string().trim().min(5, 'Paste what they wrote').max(4000),
  url: z.string().trim().max(500).nullable().optional(),
  author: z.string().trim().max(120).nullable().optional(),
  platform: z.string().trim().max(60).nullable().optional(),
});
const statusSchema = z.object({ status: z.enum(REQUEST_STATUSES) });
const publicSchema = z.object({
  name: z.string().trim().min(1, 'Write your name').max(120),
  email: z.string().trim().email('Write a valid email').max(200),
  phone: z.string().trim().max(30).optional().or(z.literal('')).transform((value) => value || undefined),
  country: z.string().trim().toUpperCase().length(2).optional().or(z.literal('')).transform((value) => value || undefined),
  text: z.string().trim().min(10, 'Tell us a little more about what you need').max(3000),
  budget: z.string().trim().max(60).optional(),
  deadline: z.string().trim().max(60).optional(),
  links: z.array(z.url({ protocol: /^https?$/ }).max(500)).max(5).default([]),
  website: z.string().max(0, 'Rejected').optional(),
});

@Roles(Role.SUPER_ADMIN, Role.SELLER)
@Controller('client-requests')
export class ClientRequestsController {
  constructor(private readonly requests: ClientRequestsService) {}

  @Get()
  list(@Query(new ZodPipe(querySchema as never)) query: RequestQuery) {
    return this.requests.list(query);
  }

  @Post('manual')
  manual(@CurrentUser() user: AuthUser, @Body(new ZodPipe(manualSchema as never)) body: ManualRequest) {
    return this.requests.manual(user, body);
  }

  @Put(':id')
  status(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(statusSchema as never)) body: { status: RequestStatus }) {
    return this.requests.setStatus(user, id, body.status);
  }

  @Post(':id/match')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  match(@Param('id', ParseUUIDPipe) id: string) {
    return this.requests.match(id);
  }

  @Post(':id/convert')
  @HttpCode(200)
  convert(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.requests.convert(user, id);
  }
}

/** The public "Post your request" page: /request?brand=<brand id>. */
@Controller('public/requests')
export class PublicRequestsController {
  constructor(private readonly requests: ClientRequestsService) {}

  @Public()
  @Get(':brand')
  brand(@Param('brand') brand: string) {
    return this.requests.publicBrand(String(brand).slice(0, 80));
  }

  @Public()
  @Post(':brand')
  @HttpCode(201)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  submit(@Param('brand') brand: string, @Body(new ZodPipe(publicSchema as never)) body: PublicRequest) {
    return this.requests.submitPublic(String(brand).slice(0, 80), body);
  }
}
