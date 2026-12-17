import { z } from 'zod';

export const sandboxPayRequestSchema = z.object({
  /** "captured" simulates a successful payment; "failed" a declined one. */
  outcome: z.enum(['captured', 'failed']).default('captured'),
});
export type SandboxPayRequest = z.infer<typeof sandboxPayRequestSchema>;

/** Shape of a payment-provider webhook body (sandbox implements the same contract). */
export const paymentWebhookSchema = z.object({
  id: z.string().min(1).max(120),
  event: z.enum(['payment.captured', 'payment.failed']),
  payload: z.object({
    orderId: z.string().min(1).max(120),
    paymentId: z.string().min(1).max(120),
    amountMinor: z.number().int().positive(),
  }),
});
export type PaymentWebhook = z.infer<typeof paymentWebhookSchema>;
