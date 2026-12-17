import { randomUUID } from 'node:crypto';

import {
  api,
  drainOutbox,
  makeShow,
  makeUser,
  prisma,
  sendWebhook,
  type RunningApi,
  type TestShow,
  type TestUser,
} from './harness';

export interface ReservedBooking {
  bookingId: string;
  orderId: string;
  amountMinor: number;
  user: TestUser;
  show: TestShow;
}

/** Holds seats and creates a payment order for them, using the public API only. */
export async function reserveAndCheckout(
  instance: RunningApi,
  labels: string[],
  options: { show?: TestShow; user?: TestUser; startsInMinutes?: number } = {},
): Promise<ReservedBooking> {
  const show = options.show ?? (await makeShow({ startsInMinutes: options.startsInMinutes }));
  const user = options.user ?? (await makeUser());
  const seatIds = labels.map((label) => {
    const id = show.seatByLabel.get(label);
    if (!id) throw new Error(`no seat ${label}`);
    return id;
  });
  const hold = await api(instance.url, 'POST', `/shows/${show.showId}/holds`, {
    token: user.token,
    key: `flow-${randomUUID()}`,
    body: { seatIds },
  });
  if (hold.status !== 201)
    throw new Error(`hold failed: ${hold.status} ${JSON.stringify(hold.body)}`);
  const bookingId = (hold.body as { id: string }).id;
  const checkout = await api<{ orderId: string; amountMinor: number }>(
    instance.url,
    'POST',
    `/bookings/${bookingId}/checkout`,
    { token: user.token },
  );
  if (checkout.status !== 200)
    throw new Error(`checkout failed: ${checkout.status} ${JSON.stringify(checkout.body)}`);
  return {
    bookingId,
    orderId: checkout.body.orderId,
    amountMinor: checkout.body.amountMinor,
    user,
    show,
  };
}

export async function capture(instance: RunningApi, booking: ReservedBooking): Promise<string> {
  const paymentId = `pay_${randomUUID()}`;
  const res = await sendWebhook(instance.url.replace(/\/api\/v1$/, '/api/v1'), {
    orderId: booking.orderId,
    paymentId,
    amountMinor: booking.amountMinor,
    outcome: 'captured',
  });
  if (res.status !== 200)
    throw new Error(`capture failed: ${res.status} ${JSON.stringify(res.body)}`);
  return (res.body as { outcome: string }).outcome;
}

export async function paymentStatus(bookingId: string) {
  return prisma.payment.findUnique({ where: { bookingId } });
}

export async function settle(instance: RunningApi): Promise<void> {
  await drainOutbox(instance.app);
}

export { makeShow, makeUser };
