import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Role } from '@prisma/client';
import { z } from 'zod';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.decorators';
import { ZodPipe } from '../common/zod.pipe';
import { LeadsService } from '../leads/leads.service';
import { FollowupsService } from './followups.service';

const pauseSchema = z.object({ paused: z.boolean() });

@Roles(Role.SUPER_ADMIN, Role.SELLER)
@Controller()
export class FollowupsController {
  constructor(
    private readonly followups: FollowupsService,
    private readonly leads: LeadsService,
  ) {}

  private scope(user: AuthUser) {
    return user.role === Role.SELLER ? user.id : null;
  }

  @Get('followups/manual')
  manual(@CurrentUser() user: AuthUser) {
    return this.followups.manualTasks(this.scope(user));
  }

  @Get('followups/scheduled')
  scheduled(@CurrentUser() user: AuthUser) {
    return this.followups.scheduled(this.scope(user));
  }

  @Get('followups/recent')
  recent(@CurrentUser() user: AuthUser) {
    return this.followups.recent(this.scope(user));
  }

  @Get('leads/:id/followups')
  async forLead(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.leads.detail(user, id);
    return this.followups.forLead(id);
  }

  @Post('leads/:id/followups/pause')
  @HttpCode(200)
  async pause(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(pauseSchema as never)) body: { paused: boolean }) {
    await this.leads.detail(user, id);
    return this.followups.pause(id, body.paused, user.id);
  }

  @Post('followups/:id/done')
  @HttpCode(200)
  async done(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.leads.detail(user, await this.followups.leadIdOf(id));
    await this.followups.markDone(id, user.id);
    return { ok: true };
  }

  @Post('followups/:id/cancel')
  @HttpCode(200)
  async cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.leads.detail(user, await this.followups.leadIdOf(id));
    await this.followups.cancel(id, user.id);
    return { ok: true };
  }
}
