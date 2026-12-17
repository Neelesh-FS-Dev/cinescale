'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Booking, SeatCategory, SeatMap, SeatMapSeat } from '@cinescale/contracts';

import { ApiError, apiRequest, messageOf } from '../../../lib/api';
import { formatMoney, formatShowDateTime } from '../../../lib/format';
import { signInHref } from '../../../lib/navigation';
import { clearSession, useSession } from '../../../lib/session';

const MAX_SEATS = 10;
const REFRESH_MS = 10_000;
const CATEGORY_ORDER: SeatCategory[] = ['RECLINER', 'PREMIUM', 'STANDARD'];

type SeatView = 'selected' | 'available' | 'held' | 'booked';

function viewOf(seat: SeatMapSeat, selected: boolean): SeatView {
  if (selected) return 'selected';
  if (seat.status === 'AVAILABLE') return 'available';
  return seat.status === 'HELD' ? 'held' : 'booked';
}

const VIEW_TEXT: Record<SeatView, string> = {
  selected: 'selected',
  available: 'available',
  held: 'held by another customer',
  booked: 'booked',
};

export default function SeatSelectionPage() {
  const { showId } = useParams<{ showId: string }>();
  const router = useRouter();
  const { session, ready } = useSession();

  const [map, setMap] = useState<SeatMap | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One idempotency key per selection: a retry of the same selection reuses it, so it cannot
  // create a second hold.
  const idempotency = useRef<{ seats: string; key: string } | null>(null);

  const loadMap = useCallback(async () => {
    try {
      setMap(await apiRequest<SeatMap>(`/shows/${showId}/seat-map`));
      setLoadError(null);
    } catch (err) {
      setLoadError(messageOf(err));
    }
  }, [showId]);

  useEffect(() => {
    void loadMap();
    const timer = setInterval(() => void loadMap(), REFRESH_MS);
    return () => {
      clearInterval(timer);
    };
  }, [loadMap]);

  const seatsById = useMemo(
    () => new Map((map?.seats ?? []).map((seat): [string, SeatMapSeat] => [seat.seatId, seat])),
    [map],
  );

  // A seat someone else took since the last refresh cannot stay selected.
  useEffect(() => {
    if (!map) return;
    setSelected((previous) => previous.filter((id) => seatsById.get(id)?.status === 'AVAILABLE'));
  }, [map, seatsById]);

  const rows = useMemo(() => {
    if (!map) return [];
    return map.rows.map((row) => ({
      row,
      seats: map.seats.filter((seat) => seat.row === row).sort((a, b) => a.number - b.number),
    }));
  }, [map]);

  const chosen = useMemo(
    () =>
      selected
        .map((id) => seatsById.get(id))
        .filter((seat): seat is SeatMapSeat => seat !== undefined),
    [selected, seatsById],
  );
  const total = chosen.reduce((sum, seat) => sum + seat.priceMinor, 0);

  const prices = useMemo(() => {
    const byCategory = new Map<SeatCategory, number>();
    for (const seat of map?.seats ?? []) {
      if (!byCategory.has(seat.category)) byCategory.set(seat.category, seat.priceMinor);
    }
    return CATEGORY_ORDER.flatMap((category) => {
      const price = byCategory.get(category);
      return price === undefined ? [] : [{ category, price }];
    });
  }, [map]);

  function toggleSeat(seat: SeatMapSeat): void {
    if (seat.status !== 'AVAILABLE') return;
    const isSelected = selected.includes(seat.seatId);
    if (!isSelected && selected.length >= MAX_SEATS) {
      setActionError(`You can hold up to ${MAX_SEATS} seats in one booking.`);
      return;
    }
    setActionError(null);
    setSelected((previous) =>
      previous.includes(seat.seatId)
        ? previous.filter((id) => id !== seat.seatId)
        : [...previous, seat.seatId],
    );
  }

  async function reserve(): Promise<void> {
    if (!map || chosen.length === 0) return;
    if (!session) {
      router.push(signInHref(`/shows/${showId}`));
      return;
    }

    const seatsKey = [...selected].sort().join(',');
    const current = idempotency.current;
    const entry =
      current?.seats === seatsKey ? current : { seats: seatsKey, key: crypto.randomUUID() };
    idempotency.current = entry;

    setBusy(true);
    setActionError(null);
    try {
      const booking = await apiRequest<Booking>(`/shows/${showId}/holds`, {
        method: 'POST',
        token: session.token,
        body: { seatIds: selected },
        idempotencyKey: entry.key,
      });
      router.push(`/bookings/${booking.id}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearSession();
        router.push(signInHref(`/shows/${showId}`));
        return;
      }
      setActionError(
        err instanceof ApiError && err.code === 'SEATS_UNAVAILABLE'
          ? 'Some of those seats were just taken. The map has been refreshed; please choose again.'
          : messageOf(err),
      );
      await loadMap();
    } finally {
      setBusy(false);
    }
  }

  if (loadError && !map) {
    return (
      <>
        <div className="alert error">{loadError}</div>
        <Link href="/">Back to movies</Link>
      </>
    );
  }
  if (!map) return <p className="muted">Loading seat map…</p>;

  const holdLabel =
    chosen.length === 0
      ? 'Choose seats'
      : session
        ? `Hold ${chosen.length} seat${chosen.length === 1 ? '' : 's'}`
        : 'Sign in to hold seats';

  return (
    <>
      <div className="toolbar">
        <div>
          <h1>{map.movieTitle}</h1>
          <p className="lead">
            {map.theatreName} · {map.screenName} · {formatShowDateTime(map.startsAt)}
          </p>
        </div>
        <span className="meta">Seat map refreshes every 10 seconds</span>
      </div>

      <div className="seat-layout">
        <section className="card" aria-label="Seat map">
          <div className="screen" />
          <div className="screen-label">SCREEN</div>

          {rows.map(({ row, seats }) => (
            <div key={row} className="seat-row">
              <span className="row-label">{row}</span>
              {seats.map((seat, index) => {
                const isSelected = selected.includes(seat.seatId);
                const view = viewOf(seat, isSelected);
                return (
                  <Fragment key={seat.seatId}>
                    {index === 6 ? <span className="aisle" aria-hidden="true" /> : null}
                    <button
                      type="button"
                      className={`seat ${seat.category.toLowerCase()} state-${view}`}
                      aria-pressed={isSelected}
                      disabled={seat.status !== 'AVAILABLE'}
                      onClick={() => {
                        toggleSeat(seat);
                      }}
                      aria-label={`Seat ${row}${seat.number}, ${seat.category.toLowerCase()}, ${VIEW_TEXT[view]}, ${formatMoney(seat.priceMinor)}`}
                    >
                      {seat.number}
                    </button>
                  </Fragment>
                );
              })}
            </div>
          ))}

          <div className="legend">
            {prices.map(({ category, price }) => (
              <span key={category} className="legend-item">
                <span className={`seat swatch ${category.toLowerCase()}`} />
                {category.toLowerCase()} {formatMoney(price)}
              </span>
            ))}
            <span className="legend-item">
              <span className="seat swatch legend-selected" /> selected
            </span>
            <span className="legend-item">
              <span className="seat swatch state-held" /> held
            </span>
            <span className="legend-item">
              <span className="seat swatch state-booked" /> booked
            </span>
          </div>
        </section>

        <aside className="card" aria-label="Your selection">
          <h2>Your selection</h2>
          {chosen.length === 0 ? (
            <p className="muted">Click available seats to choose up to {MAX_SEATS}.</p>
          ) : (
            <ul className="summary-list">
              {chosen.map((seat) => (
                <li key={seat.seatId}>
                  {seat.row}
                  {seat.number} · {formatMoney(seat.priceMinor)}
                </li>
              ))}
            </ul>
          )}
          <div className="total">
            <span>Total</span>
            <span>{formatMoney(total)}</span>
          </div>

          {actionError ? <div className="alert error">{actionError}</div> : null}

          <button
            type="button"
            className="button block"
            disabled={busy || chosen.length === 0 || !ready}
            onClick={() => void reserve()}
          >
            {busy ? 'Holding seats…' : holdLabel}
          </button>
          <p className="meta" style={{ marginTop: 12 }}>
            Seats are held for about 8 minutes while you pay. Other customers cannot take them
            during that time.
          </p>
        </aside>
      </div>
    </>
  );
}
