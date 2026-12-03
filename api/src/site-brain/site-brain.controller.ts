import { Body, Controller, Delete, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Role } from '@prisma/client';
import { z } from 'zod';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.decorators';
import { AiService } from '../bot/ai.service';
import { KnowledgeService } from '../bot/knowledge.service';
import { ZodPipe } from '../common/zod.pipe';
import { SiteBrainService } from './site-brain.service';
import type { ItemPatch, SiteInput } from './site-brain.service';
import { SECTIONS } from './site-rules';

const brandId = z.union([z.literal(''), z.null(), z.string().uuid()]).optional().transform((value) => value || null);
const createSchema = z.object({
  url: z.string().trim().min(4, 'Paste the website address').max(500),
  brand_id: brandId,
  auto_refresh: z.boolean().optional(),
});
const updateSchema = z.object({
  brand_id: z.union([z.literal(''), z.null(), z.string().uuid()]).optional().transform((value) => (value === undefined ? undefined : value || null)),
  auto_refresh: z.boolean().optional(),
});
const itemSchema = z.object({
  section: z.enum(SECTIONS).optional(),
  title: z.string().trim().min(1).max(120).optional(),
  summary: z.string().trim().max(1500).optional(),
  facts: z.array(z.string().trim().min(1).max(240)).max(12).optional(),
  price: z.string().trim().max(60).nullable().optional().transform((value) => (value === undefined ? undefined : value || null)),
  hidden: z.boolean().optional(),
});
const askSchema = z.object({ question: z.string().trim().min(2, 'Type a question').max(300) });
const listSchema = z.object({ brand_id: z.string().uuid().optional() });

/** Phase 17: Website Brain screens. */
@Roles(Role.SUPER_ADMIN, Role.SELLER)
@Controller('site-brain')
export class SiteBrainController {
  constructor(private readonly sites: SiteBrainService) {}

  @Get()
  list(@Query(new ZodPipe(listSchema as never)) query: { brand_id?: string }) {
    return this.sites.list(query.brand_id);
  }

  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.sites.detail(id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  create(@CurrentUser() user: AuthUser, @Body(new ZodPipe(createSchema as never)) body: SiteInput) {
    return this.sites.create(body, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Put(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateSchema as never)) body: { brand_id?: string | null; auto_refresh?: boolean }) {
    return this.sites.update(id, body, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.sites.remove(id, user.id);
  }

  @Post(':id/read')
  @HttpCode(200)
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  read(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.sites.startRead(id, user.id);
  }

  @Post(':id/ask')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  ask(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(askSchema as never)) body: { question: string }) {
    return this.sites.ask(id, body.question);
  }

  @Post(':id/items')
  addItem(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(itemSchema as never)) body: ItemPatch) {
    return this.sites.createItem(id, body, user.id);
  }

  @Put('items/:itemId')
  updateItem(@CurrentUser() user: AuthUser, @Param('itemId', ParseUUIDPipe) itemId: string, @Body(new ZodPipe(itemSchema as never)) body: ItemPatch) {
    return this.sites.updateItem(itemId, body, user.id);
  }

  @Delete('items/:itemId')
  removeItem(@CurrentUser() user: AuthUser, @Param('itemId', ParseUUIDPipe) itemId: string) {
    return this.sites.removeItem(itemId, user.id);
  }

  @Post('items/:itemId/accept')
  @HttpCode(200)
  accept(@CurrentUser() user: AuthUser, @Param('itemId', ParseUUIDPipe) itemId: string) {
    return this.sites.decide(itemId, true, user.id);
  }

  @Post('items/:itemId/refuse')
  @HttpCode(200)
  refuse(@CurrentUser() user: AuthUser, @Param('itemId', ParseUUIDPipe) itemId: string) {
    return this.sites.decide(itemId, false, user.id);
  }
}

@Module({
  controllers: [SiteBrainController],
  providers: [SiteBrainService, AiService, KnowledgeService],
})
export class SiteBrainModule {}
