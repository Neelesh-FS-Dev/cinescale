'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { Movie, TheatreShowtimes } from '@cinescale/contracts';

import { apiRequest, messageOf } from '../lib/api';
import { formatShowTime, upcomingDays, type DayOption } from '../lib/format';

const CITIES = ['Bengaluru', 'Mumbai'] as const;
type City = (typeof CITIES)[number];

interface Listing {
  movie: Movie;
  theatres: TheatreShowtimes[];
}

export default function MoviesPage() {
  const [city, setCity] = useState<City>('Bengaluru');
  const [days, setDays] = useState<DayOption[]>([]);
  const [date, setDate] = useState<string | null>(null);
  const [listings, setListings] = useState<Listing[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);

  // The date options depend on the current day, so they are created after the first render.
  useEffect(() => {
    const options = upcomingDays(7);
    setDays(options);
    setDate(options[0]?.key ?? null);
  }, []);

  useEffect(() => {
    if (date === null) return;
    let cancelled = false;

    async function load(): Promise<void> {
      setStatus('loading');
      try {
        const movies = await apiRequest<Movie[]>(`/movies?city=${encodeURIComponent(city)}`);
        const results = await Promise.all(
          movies.map(async (movie) => {
            const theatres = await apiRequest<TheatreShowtimes[]>(
              `/movies/${movie.id}/showtimes?city=${encodeURIComponent(city)}&date=${date}`,
            );
            return { movie, theatres: theatres.filter((t) => t.shows.length > 0) };
          }),
        );
        if (cancelled) return;
        setListings(results.filter((listing) => listing.theatres.length > 0));
        setError(null);
        setStatus('ready');
      } catch (err) {
        if (cancelled) return;
        setError(messageOf(err));
        setStatus('error');
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [city, date]);

  return (
    <>
      <div className="toolbar">
        <div>
          <h1>Now showing</h1>
          <p className="lead">Pick a showtime, choose your seats and hold them while you pay.</p>
        </div>
        <div className="chips" role="group" aria-label="City">
          {CITIES.map((name) => (
            <button
              key={name}
              type="button"
              className="chip"
              aria-pressed={name === city}
              onClick={() => {
                setCity(name);
              }}
            >
              {name}
            </button>
          ))}
        </div>
      </div>

      <div className="chips" role="group" aria-label="Date" style={{ marginBottom: 24 }}>
        {days.map((day) => (
          <button
            key={day.key}
            type="button"
            className="chip"
            aria-pressed={day.key === date}
            onClick={() => {
              setDate(day.key);
            }}
          >
            {day.label}
          </button>
        ))}
      </div>

      {status === 'error' && error ? <div className="alert error">{error}</div> : null}
      {status === 'loading' ? <p className="muted">Loading showtimes…</p> : null}
      {status === 'ready' && listings.length === 0 ? (
        <p className="muted">No shows on this day in {city}.</p>
      ) : null}

      {listings.map(({ movie, theatres }) => (
        <article key={movie.id} className="card movie">
          <div className="movie-head">
            <h2>{movie.title}</h2>
            <span className="meta">
              {movie.certificate} · {movie.durationMinutes} min · {movie.language} ·{' '}
              {movie.genres.join(', ')}
            </span>
          </div>
          <p className="muted">{movie.synopsis}</p>

          {theatres.map((entry) => (
            <div key={entry.theatre.id} className="theatre">
              <div className="theatre-name">{entry.theatre.name}</div>
              <div className="meta">{entry.theatre.address}</div>
              <div className="showtimes">
                {entry.shows.map((show) => (
                  <Link key={show.id} href={`/shows/${show.id}`} className="showtime">
                    <span style={{ fontWeight: 700 }}>{formatShowTime(show.startsAt)}</span>
                    <small>
                      {show.screenName} · {show.availableSeats} of {show.totalSeats} seats free
                    </small>
                  </Link>
                ))}
              </div>
            </div>
          ))}
        </article>
      ))}
    </>
  );
}
