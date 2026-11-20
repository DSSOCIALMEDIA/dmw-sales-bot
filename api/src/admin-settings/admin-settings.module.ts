import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Module,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.decorators';
import { ZodPipe } from '../common/zod.pipe';
import { AdminSettingsService } from './admin-settings.service';
import type {
  CreateUserInput,
  UpdateUserInput,
  VersionedKind,
} from './admin-settings.service';
import type { BotSettingsData } from './settings.schemas';
import {
  botSettingsSchema,
  policiesSchema,
  publishSchema,
  rateCardSchema,
} from './settings.schemas';

const password = z.string().min(10, 'Use at least 10 characters').max(200);
const createUserSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().email(),
  password,
  role: z.enum(Role),
});
const updateUserSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    role: z.enum(Role),
    is_active: z.boolean(),
    password,
  })
  .partial();
const restoreSchema = z.object({ base_version: z.number().int().min(1) });

const publishers = {
  'rate-card': new ZodPipe(publishSchema(rateCardSchema)),
  policies: new ZodPipe(publishSchema(policiesSchema)),
};
const KINDS = { 'rate-card': 'rate-card', policies: 'policies' } as const;

@Roles(Role.SUPER_ADMIN)
@Controller('admin')
export class AdminSettingsController {
  constructor(
    private readonly settings: AdminSettingsService,
    private readonly audit: AuditService,
  ) {}

  @Get('bot-settings')
  botSettings() {
    return this.settings.botSettings();
  }

  @Put('bot-settings')
  saveBotSettings(
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(botSettingsSchema)) body: BotSettingsData,
  ) {
    return this.settings.saveBotSettings(user, body);
  }

  @Get('users')
  users() {
    return this.settings.users();
  }

  @Post('users')
  createUser(
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(createUserSchema)) body: CreateUserInput,
  ) {
    return this.settings.createUser(user, body);
  }

  @Patch('users/:id')
  updateUser(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(updateUserSchema)) body: UpdateUserInput,
  ) {
    return this.settings.updateUser(user, id, body);
  }

  @Get('audit-log')
  auditLog(@Query('take', new DefaultValuePipe(100), ParseIntPipe) take: number) {
    return this.audit.list(Math.min(Math.max(take, 1), 500));
  }

  @Get(':kind')
  active(@Param('kind', new ParseEnumPipe(KINDS)) kind: VersionedKind) {
    return this.settings.active(kind);
  }

  @Get(':kind/versions')
  versions(@Param('kind', new ParseEnumPipe(KINDS)) kind: VersionedKind) {
    return this.settings.versions(kind);
  }

  @Get(':kind/versions/:version')
  version(
    @Param('kind', new ParseEnumPipe(KINDS)) kind: VersionedKind,
    @Param('version', ParseIntPipe) version: number,
  ) {
    return this.settings.version(kind, version);
  }

  @Post(':kind')
  publish(
    @CurrentUser() user: AuthUser,
    @Param('kind', new ParseEnumPipe(KINDS)) kind: VersionedKind,
    @Body() body: unknown,
  ) {
    return this.settings.publish(kind, user, publishers[kind].transform(body) as never);
  }

  @Post(':kind/versions/:version/restore')
  restore(
    @CurrentUser() user: AuthUser,
    @Param('kind', new ParseEnumPipe(KINDS)) kind: VersionedKind,
    @Param('version', ParseIntPipe) version: number,
    @Body(new ZodPipe(restoreSchema)) body: { base_version: number },
  ) {
    return this.settings.restore(kind, user, version, body.base_version);
  }
}

@Module({
  controllers: [AdminSettingsController],
  providers: [AdminSettingsService],
})
export class AdminSettingsModule {}
