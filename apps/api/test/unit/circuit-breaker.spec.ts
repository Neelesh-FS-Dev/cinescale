import { describe, expect, it } from 'vitest';

import { CircuitBreaker } from '../../src/common/circuit-breaker';

function clock(start = 0) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

const failing = (): Promise<never> => Promise.reject(new Error('provider down'));
const succeeding = (): Promise<string> => Promise.resolve('ok');

describe('CircuitBreaker', () => {
  it('opens after the failure threshold and then fails fast without calling the provider', async () => {
    const c = clock();
    const breaker = new CircuitBreaker('gw', {
      failureThreshold: 3,
      resetTimeoutMs: 1000,
      now: c.now,
    });
    for (let i = 0; i < 3; i += 1)
      await expect(breaker.execute(failing)).rejects.toThrow('provider down');
    expect(breaker.getState()).toBe('OPEN');

    let called = false;
    await expect(
      breaker.execute(() => {
        called = true;
        return Promise.resolve('x');
      }),
    ).rejects.toMatchObject({ code: 'PAYMENT_PROVIDER_UNAVAILABLE' });
    expect(called).toBe(false);
  });

  it('lets one trial call through after the reset timeout and closes on success', async () => {
    const c = clock();
    const breaker = new CircuitBreaker('gw', {
      failureThreshold: 1,
      resetTimeoutMs: 1000,
      now: c.now,
    });
    await expect(breaker.execute(failing)).rejects.toThrow();
    expect(breaker.getState()).toBe('OPEN');

    c.advance(1000);
    await expect(breaker.execute(succeeding)).resolves.toBe('ok');
    expect(breaker.getState()).toBe('CLOSED');
  });

  it('reopens immediately when the trial call fails', async () => {
    const c = clock();
    const breaker = new CircuitBreaker('gw', {
      failureThreshold: 1,
      resetTimeoutMs: 500,
      now: c.now,
    });
    await expect(breaker.execute(failing)).rejects.toThrow();
    c.advance(500);
    await expect(breaker.execute(failing)).rejects.toThrow();
    expect(breaker.getState()).toBe('OPEN');
  });

  it('resets the failure count on success, so scattered failures do not trip it', async () => {
    const breaker = new CircuitBreaker('gw', { failureThreshold: 3, resetTimeoutMs: 1000 });
    await expect(breaker.execute(failing)).rejects.toThrow();
    await expect(breaker.execute(failing)).rejects.toThrow();
    await expect(breaker.execute(succeeding)).resolves.toBe('ok');
    await expect(breaker.execute(failing)).rejects.toThrow();
    expect(breaker.getState()).toBe('CLOSED');
  });
});
