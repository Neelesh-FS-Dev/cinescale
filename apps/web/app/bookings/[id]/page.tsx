'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import type { Booking, PaymentOrder } from '@cinescale/contracts';

import { Countdown } from '../../../components/Countdown';
import { StatusBadge } from '../../../components/StatusBadge';
import { apiRequest, messageOf } from '../../../lib/api';
import { formatMoney, formatShowDateTime } from '../../../lib/format';
import { signInHref } from '../../../lib/navigation';
import { useSession } from '../../../lib/session';

const PAYMENT_TEXT: Record<string, string> = {
  CREATED: 'Not paid yet',
  CAPTURED: 'Paid',
  REFUND_PENDING: 'Refund in progress',
  REFUNDED: 'Refunded',
  FAILED: 'Last payment attempt was declined',
};

export default function BookingDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { session, ready } = useSession();

  const [booking, setBooking] = useState<Booking | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (token: string): Promise<void> => {
      try {
        setBooking(await apiRequest<Booking>(`/bookings/${id}`, { token }));
        setError(null);
      } catch (err) {
        setError(messageOf(err));
      }
    },
    [id],
  );

  useEffect(() => {
    if (!ready) return;
    if (!session) {
      router.replace(signInHref(`/bookings/${id}`));
      return;
    }
    void load(session.token);
  }, [ready, session, id, load, router]);

  // The hold can run out while the page is open. Reload once the countdown ends so the
  // status reflects the sweep that releases the seats.
  const onElapsed = useCallback(() => {
    window.setTimeout(() => {
      if (session) void load(session.token);
    }, 1500);
  }, [load, session]);

  // Runs an action with the session token, then shows its result.
  async function run(task: (token: string) => Promise<string>): Promise<void> {
    if (!session) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await task(session.token));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  function pay(outcome: 'captured' | 'failed'): void {
    void run(async (token) => {
      const order = await apiRequest<PaymentOrder>(`/bookings/${id}/checkout`, {
        method: 'POST',
        token,
      });
      // The sandbox stands in for the payment provider and sends a signed webhook back.
      await apiRequest<unknown>(`/sandbox/orders/${order.orderId}/pay`, {
        method: 'POST',
        token,
        body: { outcome },
      });
      await load(token);
      return outcome === 'captured'
        ? 'Payment captured. Your seats are confirmed.'
        : 'The sandbox declined the payment. You can try again before the hold runs out.';
    });
  }

  function cancel(): void {
    if (!window.confirm('Cancel this booking? Seats are released and any payment is refunded.')) {
      return;
    }
    void run(async (token) => {
      await apiRequest<Booking>(`/bookings/${id}/cancel`, { method: 'POST', token });
      await load(token);
      return 'Booking cancelled.';
    });
  }

  if (error && !booking) {
    return (
      <>
        <div className="alert error">{error}</div>
        <Link href="/bookings">Back to my bookings</Link>
      </>
    );
  }
  if (!booking) return <p className="muted">Loading booking…</p>;

  const canPay = booking.status === 'RESERVED' && booking.payment?.status !== 'CAPTURED';
  const canCancel = booking.status === 'RESERVED' || booking.status === 'CONFIRMED';
  const reference = booking.id.slice(0, 8).toUpperCase();

  return (
    <>
      <div className="toolbar">
        <div>
          <h1>{booking.movieTitle}</h1>
          <p className="lead">
            {booking.theatreName} · {booking.screenName} · {formatShowDateTime(booking.startsAt)}
          </p>
        </div>
        <StatusBadge status={booking.status} />
      </div>

      {notice ? <div className="alert info">{notice}</div> : null}
      {error ? <div className="alert error">{error}</div> : null}

      <div className="stack">
        {booking.status === 'RESERVED' && booking.expiresAt ? (
          <section className="card">
            <h2>Seats held for</h2>
            <Countdown until={booking.expiresAt} onElapsed={onElapsed} />
            <p className="meta" style={{ marginTop: 8 }}>
              Pay before the timer ends, or the seats are released for other customers.
            </p>
          </section>
        ) : null}

        <section className="card">
          <h2>Booking</h2>
          <dl className="details">
            <dt>Reference</dt>
            <dd className="ticket-code">{reference}</dd>
            <dt>Seats</dt>
            <dd>{booking.seats.join(', ')}</dd>
            <dt>Total</dt>
            <dd>{formatMoney(booking.totalMinor)}</dd>
            <dt>Payment</dt>
            <dd>
              {booking.payment
                ? (PAYMENT_TEXT[booking.payment.status] ?? booking.payment.status)
                : 'No payment'}
            </dd>
            {booking.status === 'FAILED' && booking.failureReason ? (
              <>
                <dt>Reason</dt>
                <dd>{booking.failureReason}</dd>
              </>
            ) : null}
            {booking.lateConfirmed ? (
              <>
                <dt>Note</dt>
                <dd>Paid after the hold ran out; seats were still free, so they were confirmed.</dd>
              </>
            ) : null}
          </dl>

          {booking.status === 'EXPIRED' ? (
            <p className="muted" style={{ marginTop: 16 }}>
              This hold ran out and the seats were released.{' '}
              <Link href="/">Choose seats again</Link>.
            </p>
          ) : null}
          {booking.status === 'CANCELLED' ? (
            <p className="muted" style={{ marginTop: 16 }}>
              This booking was cancelled.
            </p>
          ) : null}

          {canPay || canCancel ? (
            <div className="actions">
              {canPay ? (
                <>
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => {
                      pay('captured');
                    }}
                  >
                    Pay {formatMoney(booking.totalMinor)} (sandbox)
                  </button>
                  <button
                    type="button"
                    className="button ghost"
                    disabled={busy}
                    onClick={() => {
                      pay('failed');
                    }}
                  >
                    Simulate a declined payment
                  </button>
                </>
              ) : null}
              {canCancel ? (
                <button type="button" className="button danger" disabled={busy} onClick={cancel}>
                  Cancel booking
                </button>
              ) : null}
            </div>
          ) : null}
        </section>
      </div>
    </>
  );
}
