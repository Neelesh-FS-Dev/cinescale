import { Controller, Headers, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';

import { Errors } from '../common/app-error';
import { SIGNATURE_HEADER } from './webhook-signature';
import { WebhookService, type WebhookOutcome } from './webhook.service';

/** Public endpoint called by the payment provider. Authenticity comes from the HMAC, not a token. */
@Controller('webhooks')
export class WebhooksController {
  constructor(private readonly webhooks: WebhookService) {}

  @Post('payments')
  @HttpCode(200)
  async receive(
    @Req() req: Request & { rawBody?: Buffer },
    @Headers(SIGNATURE_HEADER) signature: string | undefined,
  ): Promise<{ received: true; outcome: WebhookOutcome }> {
    if (!req.rawBody) throw Errors.validation('Raw request body is unavailable');
    return this.webhooks.receive(req.rawBody, signature);
  }
}
