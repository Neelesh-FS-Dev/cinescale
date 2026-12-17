import { describe, expect, it } from 'vitest';

import { api, startApi, stopInstances, withEnv } from '../helpers/harness';

describe('rate limiting (scenario 12, first layer)', () => {
  it('returns 429 with a stable error code once a client exceeds its per-minute budget', async () => {
    const instance = await withEnv({ RATE_LIMIT_PER_MINUTE: '5' }, () => startApi());
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 7; i += 1) {
        const res = await api(instance.url, 'GET', '/movies');
        statuses.push(res.status);
      }
      expect(statuses.slice(0, 5).every((s) => s === 200)).toBe(true);
      expect(statuses[5]).toBe(429);

      const limited = await api(instance.url, 'GET', '/movies');
      expect(limited.status).toBe(429);
      expect(limited.body.error.code).toBe('RATE_LIMITED');

      // Health probes are exempt so orchestrators are never locked out by traffic.
      const health = await api(instance.url, 'GET', '/health');
      expect(health.status).toBe(200);
    } finally {
      await stopInstances([instance]);
    }
  });

  it('applies a stricter budget to login than to browsing (brute-force protection)', async () => {
    const instance = await startApi();
    try {
      let last = 0;
      for (let i = 0; i < 25; i += 1) {
        const res = await api(instance.url, 'POST', '/auth/login', {
          body: { email: 'nobody@test.local', password: 'wrong-password' },
        });
        last = res.status;
        if (last === 429) break;
      }
      expect(last).toBe(429);
    } finally {
      await stopInstances([instance]);
    }
  });
});
