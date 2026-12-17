import { Body, Controller, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { sandboxPayRequestSchema, type SandboxPayRequest } from '@cinescale/contracts';

import { CurrentActor, JwtAuthGuard } from '../auth/guards';
import type { Actor } from '../auth/types';
import { type AppConfig } from '../config/config';
import { Errors } from '../common/app-error';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { buildSignedPaymentWebhook } from '../payments/sandbox-simulator';
import { WebhookService } from '../payments/webhook.service';
import { Inject } from '@nestjs/common';
import { APP_CONFIG } from '../config/config';

/**
 * Simulates the customer completing payment on the provider's hosted page. It does not bypass
 * anything: it produces a signed webhook and sends it through the same endpoint logic that real
 * provider callbacks use. Disabled in production.
 */
@Controller('sandbox')
@UseGuards(JwtAuthGuard)
export class SandboxController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly webhooks: WebhookService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Post('orders/:orderId/pay')
  @HttpCode(200)
  async pay(
    @CurrentActor() actor: Actor,
    @Param('orderId') orderId: string,
    @Body(new ZodValidationPipe(sandboxPayRequestSchema)) body: SandboxPayRequest,
  ) {
    if (this.config.NODE_ENV === 'production') throw Errors.notFound('Route');

    const payment = await this.prisma.payment.findUnique({
      where: { providerOrderId: orderId },
      include: { booking: true },
    });
    if (!payment || (payment.booking.userId !== actor.id && actor.role !== 'SUPER_ADMIN')) {
      throw Errors.notFound('Payment order');
    }

    const { rawBody, signature } = buildSignedPaymentWebhook(this.config.PAYMENT_WEBHOOK_SECRET, {
      orderId,
      paymentId: `pay_${randomBytes(9).toString('hex')}`,
      amountMinor: payment.amountMinor,
      outcome: body.outcome,
    });
    return this.webhooks.receive(rawBody, signature);
  }
}
