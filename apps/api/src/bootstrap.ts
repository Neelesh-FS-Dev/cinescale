import type { INestApplication } from '@nestjs/common';
import helmet from 'helmet';

import { ApiExceptionFilter } from './common/http-exception.filter';
import { requestIdHandler } from './common/request-id.middleware';
import { APP_CONFIG, type AppConfig } from './config/config';

export const API_PREFIX = 'api/v1';

/**
 * Applies the HTTP-level policy shared by the real server and the integration tests, so tests
 * exercise exactly the same pipeline as production.
 */
export function configureApp(app: INestApplication): INestApplication {
  const config = app.get<AppConfig>(APP_CONFIG);
  app.use(requestIdHandler);
  app.use(helmet());
  app.enableCors({
    origin: config.ALLOWED_ORIGINS,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Request-Id'],
    exposedHeaders: ['X-Request-Id', 'Idempotent-Replayed', 'Retry-After'],
  });
  app.setGlobalPrefix(API_PREFIX);
  app.useGlobalFilters(new ApiExceptionFilter());
  return app;
}
