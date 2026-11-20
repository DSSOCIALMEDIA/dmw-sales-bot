import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Role } from '@prisma/client';
import { z } from 'zod';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.decorators';
import { AnalyticsService } from '../analytics/analytics.service';
import { ZodPipe } from '../common/zod.pipe';
import { TrainingService } from './training.service';

const listSchema = z.object({
  days: z.coerce.number().int().min(1).max(90).default(7),
  filter: z.enum(['unrated', 'all', 'bad']).default('unrated'),
});
const rateSchema = z.object({
  rating: z.enum(['GOOD', 'BAD']),
  rewrite: z.string().trim().max(2000).optional().or(z.literal('')).transform((value) => value || undefined),
});
const lostSchema = z.object({
  reason: z.string().trim().min(1).max(80),
  note: z.string().trim().max(200).optional().or(z.literal('')).transform((value) => value || undefined),
});
const promptSchema = z.object({ body: z.string().trim().min(200, 'The prompt is too short').max(20_000) });

@Roles(Role.SUPER_ADMIN, Role.SELLER)
@Controller('training')
export class TrainingController {
  constructor(private readonly training: TrainingService) {}

  @Get('replies')
  replies(@Query(new ZodPipe(listSchema as never)) query: { days: number; filter: 'unrated' | 'all' | 'bad' }) {
    return this.training.replies(query.days, query.filter);
  }

  @Post('replies/:id')
  @HttpCode(200)
  rate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(rateSchema as never)) body: { rating: 'GOOD' | 'BAD'; rewrite?: string }) {
    return this.training.rate(user, id, body.rating, body.rewrite);
  }

  @Get('lost')
  lost(@Query('days') days?: string) {
    return this.training.lostChats(Math.min(Math.max(Number(days) || 30, 1), 180));
  }

  @Post('lost/:id')
  @HttpCode(200)
  setLost(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(lostSchema as never)) body: { reason: string; note?: string }) {
    return this.training.setLostReason(user, id, body.reason, body.note);
  }

  @Get('prompts')
  prompts() {
    return this.training.prompts();
  }

  @Get('prompts/:version')
  prompt(@Param('version', ParseIntPipe) version: number) {
    return this.training.prompt(version);
  }

  @Roles(Role.SUPER_ADMIN)
  @Post('prompts')
  draft(@CurrentUser() user: AuthUser, @Body(new ZodPipe(promptSchema as never)) body: { body: string }) {
    return this.training.createDraft(user, body.body);
  }

  @Roles(Role.SUPER_ADMIN)
  @Put('prompts/:version')
  update(@CurrentUser() user: AuthUser, @Param('version', ParseIntPipe) version: number, @Body(new ZodPipe(promptSchema as never)) body: { body: string }) {
    return this.training.updateDraft(user, version, body.body);
  }

  @Roles(Role.SUPER_ADMIN)
  @Post('prompts/:version/publish')
  @HttpCode(200)
  publish(@CurrentUser() user: AuthUser, @Param('version', ParseIntPipe) version: number) {
    return this.training.publish(user, version);
  }

  @Roles(Role.SUPER_ADMIN)
  @Post('prompts/:version/test')
  test(@CurrentUser() user: AuthUser, @Param('version', ParseIntPipe) version: number) {
    return this.training.startRun(user, version);
  }

  @Get('runs/:id')
  run(@Param('id', ParseUUIDPipe) id: string) {
    return this.training.run(id);
  }
}

@Roles(Role.SUPER_ADMIN)
@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  @Get()
  report(@Query('weeks') weeks?: string) {
    return this.analytics.report(Math.min(Math.max(Number(weeks) || 8, 1), 26));
  }
}
