import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dbNow } from '../../src/common/db';
import {
  api,
  makeShow,
  makeUser,
  prisma,
  resetDatabase,
  startApi,
  stopInstances,
  type RunningApi,
  withEnv,
} from '../helpers/harness';

/**
 * Regression test: the database clock and the application clock must agree. A driver quirk once
 * shifted database timestamps by the server's UTC offset, which made every hold look hours long.
 */
describe('clock consistency', () => {
  let instance: RunningApi;

  beforeAll(async () => {
    instance = await withEnv({ HOLD_TTL_SECONDS: '300' }, () => startApi());
  });

  afterAll(async () => {
    await stopInstances([instance]);
  });

  beforeEach(async () => {
    await resetDatabase();
  });

  it('the database clock matches the application clock to within a second', async () => {
    const dbClock = await prisma.$transaction((tx) => dbNow(tx));
    expect(Math.abs(dbClock.getTime() - Date.now())).toBeLessThan(1_000);
  });

  it('a hold lasts exactly HOLD_TTL_SECONDS from the moment it was created', async () => {
    const show = await makeShow();
    const user = await makeUser();
    const before = Date.now();
    const res = await api(instance.url, 'POST', `/shows/${show.showId}/holds`, {
      token: user.token,
      key: 'clock-check-0001',
      body: { seatIds: [show.seatByLabel.get('E1')!] },
    });
    const after = Date.now();
    const expiresAt = new Date(res.body.expiresAt).getTime();
    expect(expiresAt).toBeGreaterThanOrEqual(before + 300_000 - 1_000);
    expect(expiresAt).toBeLessThanOrEqual(after + 300_000 + 1_000);
  });
});
