import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { existsSync } from 'fs';
import { join } from 'path';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { DevErrorFilter } from './common/dev-error.filter';
import { env } from './common/env';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true, // Webhook signatures are checked against the exact bytes.
  });
  app.set('trust proxy', 1); // Render sits in front of the API.
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          // Previews and proofs are shown from blob: links made in the browser.
          imgSrc: ["'self'", 'data:', 'blob:'],
          styleSrc: ["'self'", "'unsafe-inline'"],
          fontSrc: ["'self'", 'data:'],
          connectSrc: ["'self'", 'wss:', 'ws:'],
          scriptSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: null,
        },
      },
    }),
  );
  serveDashboard(app);
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new DevErrorFilter(app.getHttpAdapter()));
  app.enableCors({
    origin: env.CORS_ORIGIN.split(',').map((origin) => origin.trim()),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type'],
  });
  app.enableShutdownHooks();
  try {
    await app.listen(env.PORT);
  } catch (error) {
    if ((error as { code?: string }).code === 'EADDRINUSE') {
      console.error(`\nPort ${env.PORT} is busy: an old API window is still running.\nClose all black windows (or double-click stop-bot), then double-click start-bot again.\n`);
      process.exit(1);
    }
    throw error;
  }
  console.log(`API running on http://localhost:${env.PORT}/api`);
}

/**
 * Live (Render): the API also serves the built dashboard, so everything runs on one https address.
 * Locally the folder does not exist and the dashboard runs with ng serve as before.
 */
function serveDashboard(app: NestExpressApplication) {
  const folder = process.env.WEB_DIST ?? join(__dirname, '..', '..', 'web', 'dist', 'web', 'browser');
  if (!existsSync(join(folder, 'index.html'))) return;
  app.useStaticAssets(folder, { index: false, maxAge: '7d', setHeaders: (res, file) => file.endsWith('.html') && res.setHeader('Cache-Control', 'no-cache') });
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/socket.io')) return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(join(folder, 'index.html'));
  });
  console.log(`Dashboard served from ${folder}`);
}

void bootstrap();
