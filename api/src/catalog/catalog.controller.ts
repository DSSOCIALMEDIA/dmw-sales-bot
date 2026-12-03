import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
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
import { CatalogService } from './catalog.service';
import type { CatalogInput } from './catalog.service';
import { CodOrdersService } from './cod-orders.service';
import type { OrderQuery } from './cod-orders.service';
import type { CodStatus } from './order-rules';

const text = (max: number) => z.string().trim().max(max).nullable().optional().transform((value) => value || null);
const itemSchema = z.object({
  name: z.string().trim().min(2, 'Give the product a name').max(150),
  description: text(500),
  price: z.coerce.number().min(0, 'Give a price of 0 or more').max(10_000_000),
  options: text(200),
  in_stock: z.boolean().default(true),
  sort: z.coerce.number().int().min(0).max(10_000).optional(),
});
const importSchema = z.object({ url: z.string().trim().min(8).max(500) });
const statusSchema = z.object({
  status: z.enum(['CONFIRMED', 'SHIPPED', 'DELIVERED', 'CANCELLED']),
  tracking: text(100),
  reason: text(300),
  notify: z.boolean().default(true),
});
const uuid = (value?: string) => (value && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined);

/** Phase 13: products of a brand. */
@Roles(Role.SUPER_ADMIN, Role.SELLER)
@Controller('catalog')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  list(@Query('brand_id') brandId?: string) {
    return this.catalog.list(uuid(brandId));
  }

  @Roles(Role.SUPER_ADMIN)
  @Post('brands/:brandId')
  create(@CurrentUser() user: AuthUser, @Param('brandId', ParseUUIDPipe) brandId: string, @Body(new ZodPipe(itemSchema as never)) body: CatalogInput) {
    return this.catalog.create(brandId, body, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Post('brands/:brandId/import')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  importFromWebsite(@CurrentUser() user: AuthUser, @Param('brandId', ParseUUIDPipe) brandId: string, @Body(new ZodPipe(importSchema as never)) body: { url: string }) {
    return this.catalog.importFromWebsite(brandId, body.url, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Put(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(itemSchema as never)) body: CatalogInput) {
    return this.catalog.update(id, body, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.catalog.remove(id, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Post(':id/image')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0 } }))
  image(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file?: { buffer: Buffer; mimetype: string; size: number }) {
    return this.catalog.setImage(id, file);
  }

  @Roles(Role.SUPER_ADMIN)
  @Delete(':id/image')
  removeImage(@Param('id', ParseUUIDPipe) id: string) {
    return this.catalog.removeImage(id);
  }
}

/** Phase 13: cash on delivery orders taken by the bot. */
@Roles(Role.SUPER_ADMIN, Role.SELLER, Role.FINANCE)
@Controller('cod-orders')
export class CodOrdersController {
  constructor(private readonly orders: CodOrdersService) {}

  @Get()
  list(@Query() query: OrderQuery) {
    return this.orders.list({ brand_id: uuid(query.brand_id), status: query.status, q: typeof query.q === 'string' ? query.q.slice(0, 80) : undefined });
  }

  @Get('export.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="cod-orders.csv"')
  csv(@Query() query: OrderQuery) {
    return this.orders.csv({ brand_id: uuid(query.brand_id), status: query.status, q: typeof query.q === 'string' ? query.q.slice(0, 80) : undefined });
  }

  @Roles(Role.SUPER_ADMIN, Role.SELLER)
  @Post(':id/status')
  @HttpCode(200)
  status(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(statusSchema as never)) body: { status: CodStatus; tracking: string | null; reason: string | null; notify: boolean }) {
    return this.orders.setStatus(id, body, user.id);
  }
}

/** Product pictures must be public: Instagram, Messenger and WhatsApp download them from this address. */
@Public()
@Controller()
export class PublicCatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get('public/catalog-images/:id')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async image(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const file = await this.catalog.image(id);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return new StreamableFile(file.data, { type: file.mime, disposition: 'inline' });
  }
}
