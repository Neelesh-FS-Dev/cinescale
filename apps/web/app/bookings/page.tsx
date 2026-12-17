'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { Booking } from '@cinescale/contracts';

import { apiRequest, messageOf } from '../../lib/api';
import { formatMoney, formatShowDateTime } from '../../lib/format';
import { signInHref } from '../../lib/navigation';
import { useSession } from '../../lib/session';
import { StatusBadge } from '../../components/StatusBadge';

export default function BookingsPage() {
  const { session, ready } = useSession();
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ready || !session) return;
    let cancelled = false;
    async function load(token: string): Promise<void> {
      try {
        const list = await apiRequest<Booking[]>('/bookings', { token });
        if (!cancelled) setBookings(list);
      } catch (err) {
        if (!cancelled) setError(messageOf(err));
      }
    }
    void load(session.token);
    return () => {
      cancelled = true;
    };
  }, [ready, session]);

  if (!ready) return null;
  if (!session) {
    return (
      <div className="card auth">
        <h1>My bookings</h1>
        <p className="lead">Sign in to see your bookings.</p>
        <Link className="button" href={signInHref('/bookings')}>
          Sign in
        </Link>
      </div>
    );
  }

  return (
    <>
      <h1>My bookings</h1>
      <p className="lead">Your seats, payments and cancellations.</p>
      {error ? <div className="alert error">{error}</div> : null}
      {bookings === null && !error ? <p className="muted">Loading bookings…</p> : null}
      {bookings?.length === 0 ? (
        <div className="card">
          <p>No bookings yet.</p>
          <Link className="button" href="/">
            Browse movies
          </Link>
        </div>
      ) : null}

      <div className="stack">
        {(bookings ?? []).map((booking) => (
          <Link key={booking.id} href={`/bookings/${booking.id}`} className="card booking-row">
            <div>
              <h2 style={{ marginBottom: 4 }}>{booking.movieTitle}</h2>
              <div className="meta">
                {booking.theatreName} · {booking.screenName} ·{' '}
                {formatShowDateTime(booking.startsAt)}
              </div>
              <div className="meta">
                Seats {booking.seats.join(', ')} · {formatMoney(booking.totalMinor)}
              </div>
            </div>
            <StatusBadge status={booking.status} />
          </Link>
        ))}
      </div>
    </>
  );
}
