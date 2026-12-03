import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { Role } from '@prisma/client';
import { z } from 'zod';
import { CurrentUser, Public, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.decorators';
import { ZodPipe } from '../common/zod.pipe';
import { PlatformsService } from './platforms.service';
import type { PlatformInput } from './platforms.service';

const platformSchema = z.object({
  name: z.string().trim().min(2).max(60),
  slug: z.string().trim().max(40).optional(),
  brand_id: z.string().uuid().nullable().default(null),
  mode: z.enum(['AUTO', 'DRAFT']).default('AUTO'),
  enabled: z.boolean().default(true),
  reply_url: z.string().trim().max(500).nullable().default(null).transform((value) => value || null),
  reply_header: z.string().max(600).nullable().optional(),
});

/** Phase 16: other chat apps through a webhook. Only the super admin adds or changes them. */
@Roles(Role.SUPER_ADMIN)
@Controller('platforms')
export class PlatformsController {
  constructor(private readonly platforms: PlatformsService) {}

  @Get()
  list() {
    return this.platforms.list();
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body(new ZodPipe(platformSchema as never)) body: PlatformInput) {
    return this.platforms.create(body, user.id);
  }

  @Put(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(platformSchema as never)) body: PlatformInput) {
    return this.platforms.update(id, body, user.id);
  }

  @Post(':id/keys')
  @HttpCode(200)
  newKeys(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.platforms.newKeys(id, user.id);
  }

  @Post(':id/test')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  test(@Param('id', ParseUUIDPipe) id: string) {
    return this.platforms.test(id);
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.platforms.remove(id, user.id);
  }
}

/**
 * The address each platform posts client messages to:
 * POST /api/webhooks/custom/<short name> with the key in the X-DMW-Key header (or ?key=).
 */
@SkipThrottle()
@Controller('webhooks/custom')
export class PlatformWebhookController {
  constructor(private readonly platforms: PlatformsService) {}

  @Public()
  @Post(':slug')
  @HttpCode(200)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  receive(@Param('slug') slug: string, @Body() body: unknown, @Headers('x-dmw-key') headerKey?: string, @Query('key') queryKey?: string) {
    return this.platforms.receive(String(slug).toLowerCase().slice(0, 40), headerKey || queryKey, body);
  }
}
