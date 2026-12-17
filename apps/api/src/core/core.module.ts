import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';

import { loadConfig, APP_CONFIG, type AppConfig } from '../config/config';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { OutboxService } from '../outbox/outbox.service';
import { PrismaModule } from '../prisma/prisma.module';

/**
 * Cross-cutting infrastructure shared by every feature module: configuration, persistence,
 * JWT verification, idempotency, the outbox writer and rate limiting.
 */
@Global()
@Module({
  imports: [
    PrismaModule,
    JwtModule.registerAsync({
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => ({
        secret: config.JWT_SECRET,
        signOptions: { expiresIn: config.JWT_EXPIRES_IN_SECONDS },
      }),
    }),
    ThrottlerModule.forRootAsync({
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => ({
        throttlers: [{ name: 'default', ttl: 60_000, limit: config.RATE_LIMIT_PER_MINUTE }],
      }),
    }),
  ],
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadConfig() },
    IdempotencyService,
    OutboxService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
  exports: [APP_CONFIG, JwtModule, IdempotencyService, OutboxService, ThrottlerModule],
})
export class CoreModule {}
