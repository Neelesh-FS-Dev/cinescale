import { Injectable } from '@nestjs/common';
import type { Movie, SeatMap, TheatreShowtimes } from '@cinescale/contracts';

import { Errors } from '../common/app-error';
import { PrismaService } from '../prisma/prisma.service';

const IST_OFFSET = '+05:30';
const LIST_LIMIT = 60;

/** Day boundaries for showtimes are India Standard Time, which has no DST. */
export function istDayRange(date: string): { start: Date; end: Date } {
  const start = new Date(`${date}T00:00:00${IST_OFFSET}`);
  if (Number.isNaN(start.getTime())) throw Errors.validation('date must be YYYY-MM-DD');
  return { start, end: new Date(start.getTime() + 24 * 60 * 60 * 1000) };
}

@Injectable()
export class CatalogService {
  constructor(private readonly prisma: PrismaService) {}

  async listMovies(city?: string): Promise<Movie[]> {
    const movies = await this.prisma.movie.findMany({
      where: {
        shows: {
          some: {
            startsAt: { gt: new Date() },
            ...(city
              ? { screen: { theatre: { city: { equals: city, mode: 'insensitive' } } } }
              : {}),
          },
        },
      },
      orderBy: { title: 'asc' },
      take: LIST_LIMIT,
    });
    return movies.map(toMovieDto);
  }

  async getMovie(movieId: string): Promise<Movie> {
    const movie = await this.prisma.movie.findUnique({ where: { id: movieId } });
    if (!movie) throw Errors.notFound('Movie');
    return toMovieDto(movie);
  }

  async showtimes(movieId: string, date: string, city?: string): Promise<TheatreShowtimes[]> {
    const { start, end } = istDayRange(date);
    const shows = await this.prisma.show.findMany({
      where: {
        movieId,
        startsAt: { gte: start, lt: end },
        ...(city ? { screen: { theatre: { city: { equals: city, mode: 'insensitive' } } } } : {}),
      },
      include: { screen: { include: { theatre: true } } },
      orderBy: { startsAt: 'asc' },
    });
    if (shows.length === 0) return [];

    const availability = await this.availability(shows.map((s) => s.id));

    const byTheatre = new Map<string, TheatreShowtimes>();
    for (const show of shows) {
      const theatre = show.screen.theatre;
      let group = byTheatre.get(theatre.id);
      if (!group) {
        group = {
          theatre: {
            id: theatre.id,
            name: theatre.name,
            city: theatre.city,
            address: theatre.address,
          },
          shows: [],
        };
        byTheatre.set(theatre.id, group);
      }
      const counts = availability.get(show.id) ?? { available: 0, total: 0 };
      group.shows.push({
        id: show.id,
        startsAt: show.startsAt.toISOString(),
        screenName: show.screen.name,
        availableSeats: counts.available,
        totalSeats: counts.total,
      });
    }
    return [...byTheatre.values()];
  }

  async seatMap(showId: string): Promise<SeatMap> {
    const show = await this.prisma.show.findUnique({
      where: { id: showId },
      include: {
        movie: true,
        screen: { include: { theatre: true } },
        prices: true,
        seats: { include: { seat: true } },
      },
    });
    if (!show) throw Errors.notFound('Show');

    const now = new Date();
    const priceByCategory = new Map(show.prices.map((p) => [p.category, p.amountMinor]));
    const seats = show.seats
      .map((inv) => {
        const priceMinor = priceByCategory.get(inv.seat.category);
        if (priceMinor === undefined) throw Errors.conflict('Show is missing a seat price');
        // An expired hold is shown as available. This mirrors the reservation rule in
        // isSeatReservable, so the map never offers a seat the server would refuse.
        const expired = inv.status === 'HELD' && inv.heldUntil !== null && inv.heldUntil <= now;
        return {
          seatId: inv.seat.id,
          row: inv.seat.row,
          number: inv.seat.number,
          category: inv.seat.category,
          priceMinor,
          status: expired ? ('AVAILABLE' as const) : inv.status,
        };
      })
      .sort((a, b) => a.row.localeCompare(b.row) || a.number - b.number);

    return {
      showId: show.id,
      movieTitle: show.movie.title,
      screenName: show.screen.name,
      theatreName: show.screen.theatre.name,
      startsAt: show.startsAt.toISOString(),
      rows: [...new Set(seats.map((s) => s.row))],
      seats,
      serverTime: now.toISOString(),
    };
  }

  private async availability(
    showIds: string[],
  ): Promise<Map<string, { available: number; total: number }>> {
    const rows = await this.prisma.$queryRaw<
      { showId: string; available: number; total: number }[]
    >`
      SELECT "showId",
             COUNT(*) FILTER (WHERE status = 'AVAILABLE' OR (status = 'HELD' AND "heldUntil" <= now()))::int AS available,
             COUNT(*)::int AS total
      FROM "ShowSeat"
      WHERE "showId" = ANY(${showIds}::uuid[])
      GROUP BY "showId"`;
    return new Map(rows.map((r) => [r.showId, { available: r.available, total: r.total }]));
  }
}

function toMovieDto(movie: {
  id: string;
  title: string;
  synopsis: string;
  durationMinutes: number;
  language: string;
  genres: string[];
  certificate: string;
  releaseDate: Date;
}): Movie {
  return {
    id: movie.id,
    title: movie.title,
    synopsis: movie.synopsis,
    durationMinutes: movie.durationMinutes,
    language: movie.language,
    genres: movie.genres,
    certificate: movie.certificate,
    releaseDate: movie.releaseDate.toISOString().slice(0, 10),
  };
}
