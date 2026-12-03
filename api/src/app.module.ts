import { Controller, Get, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AdminSettingsModule } from './admin-settings/admin-settings.module';
import { AuditModule } from './audit/audit.service';
import { Public } from './auth/auth.decorators';
import { JwtAuthGuard, RolesGuard } from './auth/auth.guards';
import { AuthModule } from './auth/auth.module';
import { LeadsModule } from './leads/leads.module';
import { PrismaModule, PrismaService } from './prisma/prisma.service';
import { SiteBrainModule } from './site-brain/site-brain.controller';

/** Raised with every update. The dashboard compares it to spot an old API window that is still running. */
export const API_BUILD = 20;

/** http://localhost:3000/api: a simple "running" page instead of 404. */
@Controller()
class RootController {
  @Public()
  @Get()
  root() {
    return { status: 'ok', message: 'DMW Sales Bot API is running. Open the dashboard at http://localhost:4200', health: '/api/health' };
  }
}

@Controller('health')
class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get()
  async health() {
    await this.prisma.$queryRaw`SELECT 1`;
    return { status: 'ok', build: API_BUILD };
  }
}

@Module({
  imports: [
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),
    PrismaModule,
    AuditModule,
    AuthModule,
    LeadsModule, // Before AdminSettingsModule, whose /admin/:kind route is broad.
    AdminSettingsModule,
    SiteBrainModule,
  ],
  controllers: [RootController, HealthController],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
