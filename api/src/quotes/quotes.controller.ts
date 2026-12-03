import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  StreamableFile,
  UnauthorizedException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { PaymentMethod, Role } from '@prisma/client';
import type { Request } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Public, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.decorators';
import { ZodPipe } from '../common/zod.pipe';
import { imageType, LeadsService } from '../leads/leads.service';
import type { UploadedImage } from '../leads/leads.service';
import type { QuoteInput } from './quote-math';
import { QuotesService } from './quotes.service';
import type { ProofInput, SendQuoteInput } from './quotes.service';
import { ShopifyService } from './shopify.service';
import { GrowthService } from '../growth/growth.service';
import type { ShopifySettingsInput } from './shopify.service';

const quoteInput = z.object({
  art_type: z.string().trim().min(1).max(50),
  tier: z.enum(['basic', 'standard', 'premium']),
  currency: z.string().trim().regex(/^[A-Z]{3}$/),
  framing: z.enum(['headshot', 'half_body', 'full_body']),
  extra_characters: z.number().int().min(0).max(20),
  background: z.enum(['none', 'simple', 'detailed']),
  source_file: z.boolean(),
  commercial_percent: z.number().min(0).max(500),
  rush_percent: z.number().min(0).max(500),
  partner_percent: z.number().min(0).max(100),
  referral_percent: z.number().min(0).max(50).default(0),
  upfront_percent: z.number().int().min(1).max(100),
});
const sendSchema = quoteInput.extend({
  summary: z.string().trim().max(300),
  size_format: z.string().trim().max(200),
  delivery_date: z.iso.date(),
});
const rejectSchema = z.object({ reason: z.string().trim().min(3).max(300) });
const proofSchema = z.object({
  method: z.enum(PaymentMethod).refine((method) => method !== PaymentMethod.GATEWAY, 'Online payments are confirmed by Shopify.'),
  amount: z.coerce.number().positive().max(100_000_000).optional().or(z.literal('').transform(() => undefined)),
  reference: z.string().trim().max(120).optional(),
  paid_on: z.iso.date().optional().or(z.literal('').transform(() => undefined)),
});
const shopifySchema = z.object({
  enabled: z.boolean(),
  shop_domain: z
    .string()
    .trim()
    .toLowerCase()
    .transform((value) => value.replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    .pipe(z.string().regex(/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/, 'Use the store address that ends in .myshopify.com')),
  api_version: z.string().trim().regex(/^\d{4}-\d{2}$/, 'Use a version such as 2026-10'),
  client_id: z.string().trim().max(200),
  client_secret: z.string().trim().max(300).optional().or(z.literal('')).transform((value) => value || undefined),
  admin_token: z.string().trim().max(300).optional().or(z.literal('')).transform((value) => value || undefined),
});

@Roles(Role.SUPER_ADMIN, Role.SELLER)
@Controller()
export class QuotesController {
  constructor(
    private readonly quotes: QuotesService,
    private readonly leads: LeadsService,
  ) {}

  @Get('leads/:id/quotes')
  async list(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.leads.detail(user, id);
    return this.quotes.list(id);
  }

  @Get('leads/:id/quote-builder')
  async builder(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.leads.detail(user, id);
    return this.quotes.builder(id);
  }

  @Post('leads/:id/quote-preview')
  @HttpCode(200)
  async preview(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(quoteInput as never)) body: QuoteInput) {
    await this.leads.detail(user, id);
    return this.quotes.preview(body, user.role);
  }

  @Post('leads/:id/quotes')
  async send(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(sendSchema as never)) body: SendQuoteInput) {
    await this.leads.detail(user, id);
    return this.quotes.send(id, body, user);
  }

  @Post('quotes/:id/cancel')
  @HttpCode(200)
  async cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.leads.detail(user, await this.leadOf(id));
    await this.quotes.cancel(id, user.id);
    return { ok: true };
  }

  @Post('quotes/:id/check-payment')
  @HttpCode(200)
  async check(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.leads.detail(user, await this.leadOf(id));
    return this.quotes.checkShopify(id);
  }

  private leadOf(quoteId: string) {
    return this.quotes.leadIdOf(quoteId);
  }
}

@Controller()
export class PaymentsController {
  constructor(
    private readonly quotes: QuotesService,
    private readonly leads: LeadsService,
  ) {}

  @Roles(Role.SUPER_ADMIN, Role.FINANCE)
  @Get('payments/pending')
  pending() {
    return this.quotes.pendingPayments();
  }

  @Roles(Role.SUPER_ADMIN, Role.FINANCE, Role.SELLER)
  @Get('quotes')
  recent(@CurrentUser() user: AuthUser) {
    return this.quotes.recentQuotes(user.role === Role.SELLER ? user.id : null);
  }

  @Roles(Role.SUPER_ADMIN, Role.FINANCE, Role.SELLER)
  @Get('payments/:id/proof')
  async proof(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    const file = await this.quotes.proof(id);
    if (user.role === Role.SELLER) await this.leads.detail(user, file.lead_id);
    return new StreamableFile(file.data, { type: file.mime_type, disposition: 'inline' });
  }

  @Roles(Role.SUPER_ADMIN, Role.FINANCE)
  @Post('payments/:id/verify')
  @HttpCode(200)
  async verify(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.quotes.verify(id, user.id);
    return { ok: true };
  }

  @Roles(Role.SUPER_ADMIN, Role.FINANCE)
  @Post('payments/:id/reject')
  @HttpCode(200)
  async reject(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(rejectSchema as never)) body: { reason: string }) {
    await this.quotes.reject(id, body.reason, user.id);
    return { ok: true };
  }
}

/** The client's quote page. The long random token in the link is the only key. */
@Controller('public/quotes')
export class PublicQuoteController {
  constructor(private readonly quotes: QuotesService) {}

  @Public()
  @SkipThrottle()
  @Get(':token')
  portal(@Param('token') token: string) {
    return this.quotes.portal(this.clean(token));
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':token/agree')
  @HttpCode(200)
  async agree(@Param('token') token: string) {
    const quote = await this.quotes.portalQuoteId(this.clean(token));
    await this.quotes.agree(quote.id, 'portal');
    return this.quotes.portal(this.clean(token));
  }

  @Public()
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @Post(':token/payments')
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 6, fieldSize: 1024 } }))
  async proof(
    @Param('token') token: string,
    @Body(new ZodPipe(proofSchema as never)) body: { method: PaymentMethod; amount?: number; reference?: string; paid_on?: string },
    @UploadedFile() image?: UploadedImage,
  ) {
    const quote = await this.quotes.portalQuoteId(this.clean(token));
    if (quote.status !== 'AGREED' && quote.status !== 'PAID') throw new UnauthorizedException('Please agree to the terms first.');
    if (!image) throw new UnauthorizedException('Add the payment screenshot.');
    const input: ProofInput = { method: body.method, amount: body.amount ?? null, reference: body.reference ?? null, paid_on: body.paid_on ?? null };
    await this.quotes.recordProof(quote.id, { id: null, mime_type: imageType(image.buffer) ?? 'application/octet-stream', data: image.buffer, stored: false, filename: image.originalname.slice(0, 120) }, input, 'portal');
    return this.quotes.portal(this.clean(token));
  }

  private clean(token: string) {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new NotFoundException('This quote link is not valid.');
    return token;
  }
}

@Controller('webhooks/shopify')
export class ShopifyWebhookController {
  constructor(
    private readonly shopify: ShopifyService,
    private readonly quotes: QuotesService,
    private readonly growth: GrowthService,
  ) {}

  @Public()
  @SkipThrottle()
  @Post()
  @HttpCode(200)
  async receive(
    @Req() request: RawBodyRequest<Request>,
    @Headers('x-shopify-hmac-sha256') signature?: string,
    @Headers('x-shopify-topic') topic?: string,
  ) {
    if (!(await this.shopify.verifyWebhook(request.rawBody, signature))) throw new UnauthorizedException('Bad signature.');
    if (topic === 'orders/paid') await this.quotes.onShopifyPaid(request.body as never);
    // Phase 9: carts for the 1 hour reminder, and merch orders from the Buy button.
    if (topic === 'checkouts/create' || topic === 'checkouts/update') await this.growth.onCheckout(request.body as never);
    if (topic === 'orders/create' || topic === 'orders/paid') await this.growth.onShopifyOrder(request.body as never);
    return { ok: true };
  }
}

@Roles(Role.SUPER_ADMIN)
@Controller('admin/shopify')
export class ShopifyAdminController {
  constructor(
    private readonly shopify: ShopifyService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  status() {
    return this.shopify.status();
  }

  @Put()
  async save(@CurrentUser() user: AuthUser, @Body(new ZodPipe(shopifySchema as never)) body: ShopifySettingsInput) {
    const status = await this.shopify.save(body);
    await this.audit.record({ actorId: user.id, action: 'shopify.updated', entityType: 'shopify', entityId: 'shopify', details: { enabled: body.enabled, shop: body.shop_domain } });
    return status;
  }

  @Post('test')
  @HttpCode(200)
  test() {
    return this.shopify.test();
  }
}
