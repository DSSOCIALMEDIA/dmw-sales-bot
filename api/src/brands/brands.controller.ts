import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Channel, Role } from '@prisma/client';
import { z } from 'zod';
import { CurrentUser, Public, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.decorators';
import { ZodPipe } from '../common/zod.pipe';
import { BrandsService } from './brands.service';
import type { AccountInput, AccountPatch, BrandInput } from './brands.service';

const text = (max: number) => z.string().trim().max(max).nullable().optional().transform((value) => value || null);
const uuidOrNull = z.string().uuid().nullable().optional().transform((value) => value || null);
const brandSchema = z.object({
  name: z.string().trim().min(2, 'Give the brand a name').max(60),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Choose a colour').default('#0EA5E9'),
  website_url: text(500),
  bot_notes: text(3000),
  active: z.boolean().default(true),
  // Phase 12: the brand brain. Left out: the saved value stays.
  sells: z.enum(['ART', 'GOODS']).optional(),
  tone: z.enum(['friendly', 'professional', 'short']).optional(),
  reply_language: z.enum(['auto', 'en', 'ur', 'roman_ur']).optional(),
  greeting: z.string().trim().max(500).nullable().optional(),
  order_fields: z.string().trim().max(500).nullable().optional(),
  // Phase 13: cash on delivery.
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Use a 3 letter currency such as PKR').optional(),
  delivery_fee: z.coerce.number().min(0).max(1_000_000).optional(),
  free_delivery_over: z.coerce.number().min(0).max(100_000_000).nullable().optional(),
});
const accountSchema = z.object({
  channel: z.enum([Channel.INSTAGRAM, Channel.MESSENGER]),
  label: z.string().trim().min(1, 'Give the account a name').max(60),
  external_id: z.string().trim().regex(/^\d{5,25}$/, 'The account ID is a long number from the Meta app'),
  access_token: z.string().trim().min(20, 'Paste the access token').max(1000),
  campaign_id: uuidOrNull,
  seller_id: uuidOrNull,
});
const accountPatchSchema = z.object({
  label: z.string().trim().min(1).max(60),
  enabled: z.boolean(),
  campaign_id: uuidOrNull,
  seller_id: uuidOrNull,
  access_token: z.string().trim().max(1000).nullable().optional(),
});
const connectSettingsSchema = z.object({
  app_id: z.string().trim().regex(/^\d{5,25}$/, 'The app ID is a number'),
  config_id: z.string().trim().regex(/^\d{5,25}$/, 'The configuration ID is a number'),
});
const connectSchema = z.object({ label: z.string().trim().max(60).default('') });

/** Phase 11: brands and connected accounts. Everyone signed in can see the list for the brand filter. */
@Roles(Role.SUPER_ADMIN, Role.SELLER, Role.FINANCE, Role.PM, Role.ARTIST)
@Controller('brands')
export class BrandsController {
  constructor(private readonly brands: BrandsService) {}

  @Get()
  list() {
    return this.brands.list();
  }

  @Roles(Role.SUPER_ADMIN)
  @Post()
  create(@CurrentUser() user: AuthUser, @Body(new ZodPipe(brandSchema as never)) body: BrandInput) {
    return this.brands.create(body, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Put(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(brandSchema as never)) body: BrandInput) {
    return this.brands.update(id, body, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Delete(':id')
  @HttpCode(200)
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.brands.remove(id, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Post(':id/accounts')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  addAccount(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(accountSchema as never)) body: AccountInput) {
    return this.brands.addAccount(id, body, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Put('accounts/:accountId')
  updateAccount(@CurrentUser() user: AuthUser, @Param('accountId', ParseUUIDPipe) accountId: string, @Body(new ZodPipe(accountPatchSchema as never)) body: AccountPatch) {
    return this.brands.updateAccount(accountId, body, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Post('accounts/:accountId/test')
  @HttpCode(200)
  test(@CurrentUser() user: AuthUser, @Param('accountId', ParseUUIDPipe) accountId: string) {
    return this.brands.testAccount(accountId, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Delete('accounts/:accountId')
  @HttpCode(200)
  removeAccount(@CurrentUser() user: AuthUser, @Param('accountId', ParseUUIDPipe) accountId: string) {
    return this.brands.removeAccount(accountId, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Get('connect/settings')
  connectSettings() {
    return this.brands.connectSettings();
  }

  @Roles(Role.SUPER_ADMIN)
  @Put('connect/settings')
  saveConnectSettings(@CurrentUser() user: AuthUser, @Body(new ZodPipe(connectSettingsSchema as never)) body: { app_id: string; config_id: string }) {
    return this.brands.saveConnectSettings(body, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Post(':id/connect')
  @HttpCode(200)
  connect(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(connectSchema as never)) body: { label: string }) {
    return this.brands.connectLink(id, body.label, user.id);
  }
}

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

/** Meta sends the account owner back here after "Connect with Instagram". */
@Public()
@Controller()
export class PublicConnectController {
  constructor(private readonly brands: BrandsService) {}

  @Get('public/meta/connect')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async callback(@Query('code') code?: string, @Query('state') state?: string, @Query('error') error?: string) {
    const result = await this.brands.connectCallback(code, state, error);
    const colour = result.ok ? '#047857' : '#b91c1c';
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect account</title></head>
<body style="font-family:system-ui,Segoe UI,sans-serif;background:#f5faff;color:#0f2a44;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0">
<main style="max-width:520px;background:#fff;border:1px solid #cfe6fb;border-radius:14px;padding:28px;margin:16px">
<h1 style="font-size:20px;margin:0 0 10px;color:${colour}">${result.ok ? 'Account connected' : 'Not connected'}</h1>
<p style="line-height:1.6">${escape(result.message)}</p>
<p style="line-height:1.6;color:#475569">You can close this tab. The admin sees the account on the Brands page.</p>
</main></body></html>`;
  }
}
