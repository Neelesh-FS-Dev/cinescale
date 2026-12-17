import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';

import type {
  CreateOrderInput,
  PaymentGateway,
  ProviderOrder,
  ProviderRefund,
  RefundInput,
} from './payment-gateway';

/**
 * Local stand-in for a payment provider's API. It is deliberately *stateless*: order and refund
 * ids are derived, not remembered, so several backend instances can share it safely and it
 * behaves like a remote service rather than an in-process mock.
 */
@Injectable()
export class SandboxPaymentGateway implements PaymentGateway {
  readonly name = 'sandbox';

  createOrder(input: CreateOrderInput): Promise<ProviderOrder> {
    return Promise.resolve({
      id: `order_${randomBytes(12).toString('hex')}`,
      amountMinor: input.amountMinor,
      currency: input.currency,
    });
  }

  refund(input: RefundInput): Promise<ProviderRefund> {
    // Same (payment, idempotency key) always yields the same refund id: a retry is a no-op.
    const digest = createHash('sha256')
      .update(`${input.providerPaymentId}:${input.idempotencyKey}`)
      .digest('hex');
    return Promise.resolve({ id: `rfnd_${digest.slice(0, 24)}`, amountMinor: input.amountMinor });
  }
}
