import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { Role } from '@prisma/client';
import type { Response } from 'express';
import { z } from 'zod';
import { CurrentUser, Public, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.decorators';
import { ZodPipe } from '../common/zod.pipe';
import { LeadsService } from '../leads/leads.service';
import type { UploadedImage } from '../leads/leads.service';
import { GrowthService } from './growth.service';
import type { OccasionInput, ProductInput, ProductPatch } from './growth.service';

const kind = z.enum(['merch', 'print']);
const lookupSchema = z.object({ url: z.string().trim().min(1).max(500) });
const productSchema = z.object({ url: z.string().trim().min(1).max(500), variant_id: z.string().trim().min(1).max(200), kind });
const area = z.object({ x: z.number().min(0).max(100), y: z.number().min(0).max(100), w: z.number().min(1).max(100), h: z.number().min(1).max(100) });
const patchSchema = z.object({
  kind: kind.optional(),
  active: z.boolean().optional(),
  sort: z.number().int().min(0).max(1000).optional(),
  print_area: area.optional(),
  clear_mockup: z.boolean().optional(),
});
const occasionSchema = z.object({
  label: z.string().trim().min(2).max(120),
  month: z.number().int().min(1).max(12),
  day: z.number().int().min(1).max(31),
  active: z.boolean().optional(),
});
const resaleSchema = z.object({ allowed: z.boolean() });
const MOCKUP_LIMIT = 5 * 1024 * 1024;

@Roles(Role.SUPER_ADMIN, Role.SELLER)
@Controller('growth')
export class GrowthController {
  constructor(private readonly growth: GrowthService) {}

  @Get('stats')
  stats(@Query('days') days?: string) {
    const value = Number(days);
    return this.growth.stats([7, 30, 90].includes(value) ? value : 30);
  }

  @Get('products')
  products() {
    return this.growth.listProducts();
  }

  @Roles(Role.SUPER_ADMIN)
  @Post('products/lookup')
  @HttpCode(200)
  lookup(@Body(new ZodPipe(lookupSchema as never)) body: { url: string }) {
    return this.growth.lookup(body.url);
  }

  @Roles(Role.SUPER_ADMIN)
  @Post('products')
  add(@CurrentUser() user: AuthUser, @Body(new ZodPipe(productSchema as never)) body: ProductInput) {
    return this.growth.addProduct(body, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Post('products/refresh')
  @HttpCode(200)
  refresh() {
    return this.growth.refreshPrices(undefined, true);
  }

  @Roles(Role.SUPER_ADMIN)
  @Patch('products/:id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(patchSchema as never)) body: ProductPatch) {
    return this.growth.updateProduct(id, body, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Post('products/:id/mockup')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: MOCKUP_LIMIT, files: 1, fields: 0 } }))
  mockup(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() image?: UploadedImage) {
    return this.growth.setMockup(id, image, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Delete('products/:id')
  @HttpCode(200)
  async remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.growth.deleteProduct(id, user.id);
    return { ok: true };
  }

  @Get('checkouts')
  checkouts() {
    return this.growth.checkouts();
  }

  @Get('referrals')
  referrals() {
    return this.growth.referrals();
  }

  @Get('occasions')
  occasions() {
    return this.growth.upcomingOccasions();
  }

  @Get('prints')
  prints() {
    return this.growth.printsCleared();
  }
}

/** Occasions and referrals on one lead. The seller sees only their own leads. */
@Roles(Role.SUPER_ADMIN, Role.SELLER)
@Controller()
export class LeadGrowthController {
  constructor(
    private readonly growth: GrowthService,
    private readonly leads: LeadsService,
  ) {}

  @Get('leads/:id/growth')
  async view(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.leads.detail(user, id);
    return this.growth.leadView(id);
  }

  @Post('leads/:id/occasions')
  async add(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(occasionSchema as never)) body: OccasionInput) {
    await this.leads.detail(user, id);
    return this.growth.addOccasion(id, body, user.id);
  }

  @Put('occasions/:id')
  async update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(occasionSchema as never)) body: OccasionInput) {
    await this.leads.detail(user, await this.growth.occasionLead(id));
    return this.growth.updateOccasion(id, body, user.id);
  }

  @Delete('occasions/:id')
  @HttpCode(200)
  async remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.leads.detail(user, await this.growth.occasionLead(id));
    return this.growth.deleteOccasion(id, user.id);
  }
}

/** The client's quote page: merch and prints of their delivered artwork. */
@Public()
@Controller()
export class PublicGrowthController {
  constructor(private readonly growth: GrowthService) {}

  @Get('public/quotes/:token/shop')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  shop(@Param('token') token: string) {
    return this.growth.portalShop(token);
  }

  @Get('public/quotes/:token/shop/:productId')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async buy(@Param('token') token: string, @Param('productId', ParseUUIDPipe) productId: string, @Res() res: Response) {
    res.redirect(302, await this.growth.buyLink(token, productId));
  }

  @Post('public/quotes/:token/resale')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  resale(@Param('token') token: string, @Body(new ZodPipe(resaleSchema as never)) body: { allowed: boolean }) {
    return this.growth.setResale(token, body.allowed);
  }

  @Get('public/shop-products/:id/mockup')
  async mockup(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const file = await this.growth.mockup(id);
    res.setHeader('Cache-Control', 'public, max-age=300');
    return new StreamableFile(file.data, { type: file.mime, disposition: 'inline' });
  }
}
