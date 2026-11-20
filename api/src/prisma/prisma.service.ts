import { Global, Injectable, Module, OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { env } from '../common/env';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor() {
    super({
      adapter: new PrismaPg({
        connectionString: env.DATABASE_URL,
        max: 10,
        // Opening a new database connection over a slow or distant network can take
        // a few seconds, so keep connections open and reuse them between requests.
        idleTimeoutMillis: 5 * 60_000,
        connectionTimeoutMillis: 30_000,
        keepAlive: true,
      }),
      // The default is 2 seconds to start a transaction, which is too short
      // when the database is far away. Wait longer instead of failing.
      transactionOptions: { maxWait: 20_000, timeout: 30_000 },
    });
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}

@Global()
@Module({ providers: [PrismaService], exports: [PrismaService] })
export class PrismaModule {}
