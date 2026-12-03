import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Role } from '@prisma/client';
import { z } from 'zod';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.decorators';
import { ZodPipe } from '../common/zod.pipe';
import { ProspectsService } from './prospects.service';
import type { ProfileInput, ProspectQuery, SettingsInput } from './prospects.service';

const list = z.array(z.string().max(120)).max(40).default([]);
const profileSchema = z.object({
  enabled: z.boolean().default(true),
  summary: z.string().max(300).nullable().default(null),
  keywords: list,
  phrases: list,
  subreddits: list,
  tumblr_tags: list,
  exclude: list,
  countries: list,
  sources: list,
  min_score: z.coerce.number().int().min(0).max(100).default(40),
});
const settingsSchema = z.object({
  bluesky_handle: z.string().trim().max(120).nullable().default(null),
  bluesky_password: z.string().max(200).nullable().optional(),
  tumblr_key: z.string().max(200).nullable().optional(),
  scan_minutes: z.coerce.number().int().min(30).max(1440).default(120),
});
const querySchema = z.object({
  brand_id: z.string().uuid().optional(),
  status: z.enum(['NEW', 'SENT', 'IGNORED']).optional(),
  source: z.enum(['REDDIT', 'BLUESKY', 'TUMBLR']).optional(),
  country: z.string().trim().length(2).optional(),
  min_score: z.coerce.number().int().min(0).max(100).optional(),
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).max(1000).optional(),
});

/** Phase 15: Interested People. People who asked in public for what a brand sells. */
@Roles(Role.SUPER_ADMIN, Role.SELLER)
@Controller('prospects')
export class ProspectsController {
  constructor(private readonly prospects: ProspectsService) {}

  @Get()
  list(@Query(new ZodPipe(querySchema as never)) query: ProspectQuery) {
    return this.prospects.list(query);
  }

  @Get('settings')
  settings() {
    return this.prospects.settings();
  }

  @Roles(Role.SUPER_ADMIN)
  @Put('settings')
  saveSettings(@CurrentUser() user: AuthUser, @Body(new ZodPipe(settingsSchema as never)) body: SettingsInput) {
    return this.prospects.saveSettings(body, user.id);
  }

  @Get('profiles/:brandId')
  profile(@Param('brandId', ParseUUIDPipe) brandId: string) {
    return this.prospects.profile(brandId);
  }

  @Roles(Role.SUPER_ADMIN)
  @Put('profiles/:brandId')
  saveProfile(@CurrentUser() user: AuthUser, @Param('brandId', ParseUUIDPipe) brandId: string, @Body(new ZodPipe(profileSchema as never)) body: ProfileInput) {
    return this.prospects.saveProfile(brandId, body, user.id);
  }

  @Roles(Role.SUPER_ADMIN)
  @Post('profiles/:brandId/suggest')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  suggest(@Param('brandId', ParseUUIDPipe) brandId: string) {
    return this.prospects.suggest(brandId);
  }

  @Post('profiles/:brandId/scan')
  @HttpCode(200)
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  scan(@CurrentUser() user: AuthUser, @Param('brandId', ParseUUIDPipe) brandId: string) {
    return this.prospects.scanBrand(brandId, user.id);
  }

  @Post(':id/send')
  @HttpCode(200)
  send(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.prospects.send(user, id);
  }

  @Post(':id/ignore')
  @HttpCode(200)
  ignore(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.prospects.setStatus(user, id, 'IGNORED');
  }

  @Post(':id/restore')
  @HttpCode(200)
  restore(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.prospects.setStatus(user, id, 'NEW');
  }
}
