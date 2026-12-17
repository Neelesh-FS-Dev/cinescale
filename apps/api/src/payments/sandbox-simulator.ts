import { randomUUID } from 'node:crypto';
import type { PaymentWebhook } from '@cinescale/contracts';

import { signPayload } from './webhook-signature';

/**
 * Builds a webhook exactly as the sandbox provider would send it: a JSON body plus an HMAC over
 * the raw bytes. Routing it through the real webhook endpoint keeps the simulated path identical
 * to production's.
 */
export function buildSignedPaymentWebhook(
  secret: string,
  input: {
    orderId: string;
    paymentId: string;
    amountMinor: number;
    outcome: 'captured' | 'failed';
    eventId?: string;
  },
): { rawBody: Buffer; signature: string } {
  const body: PaymentWebhook = {
    id: input.eventId ?? `evt_${randomUUID()}`,
    event: input.outcome === 'captured' ? 'payment.captured' : 'payment.failed',
    payload: {
      orderId: input.orderId,
      paymentId: input.paymentId,
      amountMinor: input.amountMinor,
    },
  };
  const rawBody = Buffer.from(JSON.stringify(body), 'utf8');
  return { rawBody, signature: signPayload(secret, rawBody) };
}
