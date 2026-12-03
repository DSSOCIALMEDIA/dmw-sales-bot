import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  StreamableFile,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { Role } from '@prisma/client';
import type { Response } from 'express';
import { z } from 'zod';
import { CurrentUser, Public, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.decorators';
import { ZodPipe } from '../common/zod.pipe';
import { CampaignsService } from './campaigns.service';
import type { CampaignInput } from './campaigns.service';

const text = (max: number) => z.string().trim().max(max).nullable().optional().transform((value) => value || null);
const campaignSchema = z.object({
  name: z.string().trim().min(2, 'Give the campaign a name').max(80),
  countries: z.union([z.string().max(200), z.array(z.string().max(4)).max(30)]).default([]),
  website_url: text(500),
  keyword: text(40),
  notes: text(2000),
  target_orders: z.number().int().min(0).max(100000).default(0),
  auto_quote: z.boolean().default(false),
  active: z.boolean().default(true),
  brand_id: z.string().uuid().nullable().optional(),
});
const captionSchema = z.object({ caption: text(200) });
const IMAGE_LIMIT = 5 * 1024 * 1024;

/** Phase 10: campaigns. Sellers can look, only the super admin changes them. */
@Roles(Role.SUPER_ADMIN, Role.SELLER)
@Controller('campaigns')
export class CampaignsController {
  constructor(private readonly campaigns: CampaignsService) {}

  @Get()
  list(@Query('brand_id') brandId?: string) {
    return this.campaigns.list(brandId && /^[0-9a-f-]{36}$/i.test(brandId) ? brandId : undefined);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.campaigns.get(id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Post()
  create(@CurrentUser() user: AuthUser, @Body(new ZodPipe(campaignSchema as never)) body: CampaignInput) {
    return this.campaigns.create(body, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Put(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(campaignSchema as never)) body: CampaignInput) {
    return this.campaigns.update(id, body, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Delete(':id')
  @HttpCode(200)
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.campaigns.remove(id, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Post(':id/read-website')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  read(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.campaigns.readWebsite(id, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Post(':id/images')
  @HttpCode(200)
  @UseInterceptors(FilesInterceptor('images', 8, { limits: { fileSize: IMAGE_LIMIT, files: 8, fields: 0 } }))
  addImages(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @UploadedFiles() images?: { buffer: Buffer; originalname?: string }[]) {
    return this.campaigns.addImages(id, images, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Patch(':id/images/:imageId')
  caption(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('imageId', ParseUUIDPipe) imageId: string,
    @Body(new ZodPipe(captionSchema as never)) body: { caption: string | null },
  ) {
    return this.campaigns.updateImage(id, imageId, body.caption, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Delete(':id/images/:imageId')
  @HttpCode(200)
  removeImage(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('imageId', ParseUUIDPipe) imageId: string) {
    return this.campaigns.removeImage(id, imageId, user.id);
  }
}

/** Sample pictures must be public: Instagram, Messenger and WhatsApp download them from this address. */
@Public()
@Controller()
export class PublicCampaignController {
  constructor(private readonly campaigns: CampaignsService) {}

  @Get('public/campaign-images/:id')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async image(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const file = await this.campaigns.image(id);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return new StreamableFile(file.data, { type: file.mime, disposition: 'inline' });
  }

  /** Phase 11: product pictures from campaign websites, shown in the dashboard. */
  @Get('public/product-image')
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  async productImage(@Query('u') address: string, @Res({ passthrough: true }) res: Response) {
    if (typeof address !== 'string' || address.length > 1000) throw new NotFoundException('Picture not found.');
    const file = await this.campaigns.productImage(address);
    res.setHeader('Cache-Control', 'public, max-age=21600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(file.data, { type: file.mime, disposition: 'inline' });
  }
}
