import { Module } from '@nestjs/common';

import { PAYMENT_GATEWAY } from './payment-gateway';
import { PaymentsService } from './payments.service';
import { SandboxPaymentGateway } from './sandbox-gateway';
import { WebhookService } from './webhook.service';
import { WebhooksController } from './payments.controllers';

@Module({
  controllers: [WebhooksController],
  providers: [
    { provide: PAYMENT_GATEWAY, useExisting: SandboxPaymentGateway },
    SandboxPaymentGateway,
    PaymentsService,
    WebhookService,
  ],
  exports: [PaymentsService, WebhookService],
})
export class PaymentsModule {}
