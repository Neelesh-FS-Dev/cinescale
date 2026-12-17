/**
 * Port between the booking domain and a payment provider. The sandbox implements it today;
 * a Razorpay test-mode adapter can implement the same interface without touching the domain.
 */
export interface CreateOrderInput {
  amountMinor: number;
  currency: string;
  /** Our booking id, so the provider's dashboard can be reconciled with ours. */
  receipt: string;
}

export interface ProviderOrder {
  id: string;
  amountMinor: number;
  currency: string;
}

export interface RefundInput {
  providerPaymentId: string;
  amountMinor: number;
  /** Providers must treat repeated calls with the same key as one refund. */
  idempotencyKey: string;
}

export interface ProviderRefund {
  id: string;
  amountMinor: number;
}

export interface PaymentGateway {
  readonly name: string;
  createOrder(input: CreateOrderInput): Promise<ProviderOrder>;
  refund(input: RefundInput): Promise<ProviderRefund>;
}

export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');
