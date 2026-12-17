import { Errors } from './app-error';

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,255}$/;

export function requireIdempotencyKey(value: string | undefined): string {
  if (value === undefined || value === '') throw Errors.idempotencyKeyRequired();
  if (!IDEMPOTENCY_KEY_PATTERN.test(value)) {
    throw Errors.validation(
      'Idempotency-Key must be 8-255 characters from A-Z, a-z, 0-9, ".", "_", ":", "-"',
    );
  }
  return value;
}
