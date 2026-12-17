import { describe, expect, it } from 'vitest';

import { hashRequest } from '../../src/idempotency/idempotency.service';
import { signPayload, verifyPayloadSignature } from '../../src/payments/webhook-signature';
import { retryDelayMs } from '../../src/outbox/outbox.relay';
import { istDayRange } from '../../src/catalog/catalog.service';
import { loadConfig } from '../../src/config/config';
import { requireIdempotencyKey } from '../../src/common/http-helpers';
import { formatMinor } from '@cinescale/contracts';

const SECRET = 'a-webhook-secret-value';

describe('webhook signatures', () => {
  const body = Buffer.from('{"id":"evt_1"}');

  it('accepts a correct signature over the exact bytes', () => {
    expect(verifyPayloadSignature(SECRET, body, signPayload(SECRET, body))).toBe(true);
  });

  it('rejects a signature when a single byte of the body changes', () => {
    const signature = signPayload(SECRET, body);
    expect(verifyPayloadSignature(SECRET, Buffer.from('{"id":"evt_2"}'), signature)).toBe(false);
  });

  it('rejects a missing, malformed or wrong-length signature', () => {
    expect(verifyPayloadSignature(SECRET, body, undefined)).toBe(false);
    expect(verifyPayloadSignature(SECRET, body, 'nothex')).toBe(false);
    expect(verifyPayloadSignature(SECRET, body, 'ab')).toBe(false);
  });

  it('rejects a signature made with a different secret', () => {
    expect(verifyPayloadSignature(SECRET, body, signPayload('other-secret-value', body))).toBe(
      false,
    );
  });
});

describe('request hashing', () => {
  it('is independent of object key order, so retries with reordered JSON are recognised', () => {
    expect(hashRequest({ a: 1, b: [2, { c: 3, d: 4 }] })).toBe(
      hashRequest({ b: [2, { d: 4, c: 3 }], a: 1 }),
    );
  });

  it('changes when the content changes', () => {
    expect(hashRequest({ seatIds: ['a'] })).not.toBe(hashRequest({ seatIds: ['b'] }));
  });
});

describe('retry backoff', () => {
  it('grows with attempts and never exceeds the cap', () => {
    for (let attempt = 1; attempt <= 20; attempt += 1) {
      const delay = retryDelayMs(attempt);
      expect(delay).toBeGreaterThan(0);
      expect(delay).toBeLessThanOrEqual(60_000);
    }
    expect(retryDelayMs(1)).toBeLessThanOrEqual(500);
  });
});

describe('IST day range', () => {
  it('maps a calendar date to India midnight-to-midnight', () => {
    const { start, end } = istDayRange('2030-06-15');
    expect(start.toISOString()).toBe('2030-06-14T18:30:00.000Z');
    expect(end.getTime() - start.getTime()).toBe(24 * 60 * 60 * 1000);
  });

  it('rejects an unparseable date', () => {
    expect(() => istDayRange('not-a-date')).toThrow();
  });
});

describe('configuration', () => {
  const base = {
    DATABASE_URL: 'postgresql://x@localhost/db_test',
    JWT_SECRET: 'x'.repeat(32),
    PAYMENT_WEBHOOK_SECRET: 'y'.repeat(16),
  };

  it('applies safe defaults', () => {
    const config = loadConfig(base);
    expect(config.HOLD_TTL_SECONDS).toBe(480);
    expect(config.ALLOWED_ORIGINS).toEqual(['http://localhost:3000']);
    expect(config.WORKERS_ENABLED).toBe(true);
  });

  it('refuses to boot with a weak JWT secret', () => {
    expect(() => loadConfig({ ...base, JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
  });

  it('parses a comma-separated origin list', () => {
    expect(
      loadConfig({ ...base, ALLOWED_ORIGINS: 'https://a.test, https://b.test' }).ALLOWED_ORIGINS,
    ).toEqual(['https://a.test', 'https://b.test']);
  });
});

describe('idempotency key validation', () => {
  it('accepts a well-formed key and rejects a short or malformed one', () => {
    expect(requireIdempotencyKey('abcdefgh-1')).toBe('abcdefgh-1');
    expect(() => requireIdempotencyKey('short')).toThrow();
    expect(() => requireIdempotencyKey('has spaces in it')).toThrow();
  });
});

describe('money formatting', () => {
  it('formats paise as rupees without floating point error', () => {
    expect(formatMinor(70000)).toBe('₹700');
    expect(formatMinor(22050)).toBe('₹220.50');
  });
});
