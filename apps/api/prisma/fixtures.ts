import type { PrismaClient, SeatCategory } from '@prisma/client';

/** Layout used for every screen: 10 rows (A-J) of 12 seats. */
export const SEAT_ROWS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'] as const;
export const SEATS_PER_ROW = 12;

/** Prices in paise. Stored per show so a theatre can reprice a single show. */
export const DEFAULT_PRICES_MINOR: Record<SeatCategory, number> = {
  STANDARD: 22_000,
  PREMIUM: 35_000,
  RECLINER: 60_000,
};

export function categoryForRow(row: string): SeatCategory {
  if (row === 'A' || row === 'B') return 'RECLINER';
  if (row >= 'C' && row <= 'F') return 'PREMIUM';
  return 'STANDARD';
}

export interface ScreenFixture {
  theatreId: string;
  screenId: string;
  seatIds: string[];
}

/** Creates a theatre, one screen and the full seat layout for it. */
export async function createScreen(
  prisma: PrismaClient,
  input: { theatreName: string; city: string; screenName?: string },
): Promise<ScreenFixture> {
  const theatre = await prisma.theatre.create({
    data: {
      name: input.theatreName,
      city: input.city,
      address: `${input.theatreName}, ${input.city}`,
    },
  });
  const screen = await prisma.screen.create({
    data: { theatreId: theatre.id, name: input.screenName ?? 'Screen 1' },
  });
  const seats = SEAT_ROWS.flatMap((row) =>
    Array.from({ length: SEATS_PER_ROW }, (_, index) => ({
      screenId: screen.id,
      row,
      number: index + 1,
      category: categoryForRow(row),
    })),
  );
  await prisma.seat.createMany({ data: seats });
  const created = await prisma.seat.findMany({
    where: { screenId: screen.id },
    orderBy: [{ row: 'asc' }, { number: 'asc' }],
    select: { id: true },
  });
  return { theatreId: theatre.id, screenId: screen.id, seatIds: created.map((s) => s.id) };
}

export async function createMovie(
  prisma: PrismaClient,
  input: { title: string; genres?: string[]; durationMinutes?: number },
): Promise<string> {
  const movie = await prisma.movie.create({
    data: {
      title: input.title,
      synopsis: `${input.title} is a fictional film used for local development.`,
      durationMinutes: input.durationMinutes ?? 128,
      language: 'English',
      genres: input.genres ?? ['Drama'],
      certificate: 'UA',
      releaseDate: new Date('2026-01-01T00:00:00Z'),
    },
  });
  return movie.id;
}

/**
 * Creates a show on a screen with prices and one inventory row per seat.
 * Inventory rows are created up front, so the reservation path only ever updates them.
 */
export async function createShow(
  prisma: PrismaClient,
  input: {
    movieId: string;
    screenId: string;
    seatIds: string[];
    startsAt: Date;
    prices?: Partial<Record<SeatCategory, number>>;
  },
): Promise<string> {
  const show = await prisma.show.create({
    data: { movieId: input.movieId, screenId: input.screenId, startsAt: input.startsAt },
  });
  const prices = { ...DEFAULT_PRICES_MINOR, ...input.prices };
  await prisma.showPrice.createMany({
    data: (Object.keys(prices) as SeatCategory[]).map((category) => ({
      showId: show.id,
      category,
      amountMinor: prices[category],
    })),
  });
  await prisma.showSeat.createMany({
    data: input.seatIds.map((seatId) => ({ showId: show.id, seatId })),
  });
  return show.id;
}
