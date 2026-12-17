import './config/timezone';
import 'dotenv/config';
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';

import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { APP_CONFIG, type AppConfig } from './config/config';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    // Raw bytes are kept for webhook signature verification.
    rawBody: true,
    bufferLogs: true,
  });
  app.useBodyParser('json', { limit: '100kb' });
  const config = app.get<AppConfig>(APP_CONFIG);
  configureApp(app);
  app.enableShutdownHooks();
  await app.listen(config.PORT);
  Logger.log(`CineScale API listening on :${config.PORT}`, 'Bootstrap');
}

void bootstrap();
