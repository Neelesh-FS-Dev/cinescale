import { ERROR_CODES, type ErrorCode } from '@cinescale/contracts';

/**
 * Domain-level error that the HTTP layer maps to a status code and a stable error code.
 * Services throw these; controllers never build error bodies by hand.
 */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const Errors = {
  validation: (message: string, details?: unknown) =>
    new AppError(400, ERROR_CODES.VALIDATION_FAILED, message, details),
  unauthenticated: (message = 'Authentication required') =>
    new AppError(401, ERROR_CODES.UNAUTHENTICATED, message),
  forbidden: (message = 'You do not have permission to do this') =>
    new AppError(403, ERROR_CODES.FORBIDDEN, message),
  notFound: (what: string) => new AppError(404, ERROR_CODES.NOT_FOUND, `${what} not found`),
  conflict: (message: string, details?: unknown) =>
    new AppError(409, ERROR_CODES.CONFLICT, message, details),
  seatsUnavailable: (seatLabels: string[]) =>
    new AppError(
      409,
      ERROR_CODES.SEATS_UNAVAILABLE,
      `Seats no longer available: ${seatLabels.join(', ')}`,
      { seats: seatLabels },
    ),
  seatNotFound: () =>
    new AppError(404, ERROR_CODES.SEAT_NOT_FOUND, 'One or more seats do not exist for this show'),
  holdExpired: () =>
    new AppError(410, ERROR_CODES.HOLD_EXPIRED, 'Your seat reservation has expired'),
  invalidTransition: (entity: string, from: string, to: string) =>
    new AppError(
      409,
      ERROR_CODES.INVALID_STATE_TRANSITION,
      `${entity} cannot move from ${from} to ${to}`,
    ),
  idempotencyKeyRequired: () =>
    new AppError(
      400,
      ERROR_CODES.IDEMPOTENCY_KEY_REQUIRED,
      'The Idempotency-Key header is required for this request',
    ),
  idempotencyKeyReused: () =>
    new AppError(
      422,
      ERROR_CODES.IDEMPOTENCY_KEY_REUSED,
      'This Idempotency-Key was already used with a different request body',
    ),
  cancellationWindowClosed: () =>
    new AppError(
      409,
      ERROR_CODES.CANCELLATION_WINDOW_CLOSED,
      'This booking can no longer be cancelled online',
    ),
  paymentProviderUnavailable: () =>
    new AppError(
      503,
      ERROR_CODES.PAYMENT_PROVIDER_UNAVAILABLE,
      'The payment provider is temporarily unavailable. Please try again shortly.',
    ),
  serviceBusy: () =>
    new AppError(
      503,
      ERROR_CODES.SERVICE_BUSY,
      'The system is busy processing this request. Please retry.',
    ),
  invalidWebhookSignature: () =>
    new AppError(401, ERROR_CODES.INVALID_WEBHOOK_SIGNATURE, 'Invalid webhook signature'),
};
