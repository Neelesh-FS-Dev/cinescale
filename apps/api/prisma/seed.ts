process.env['TZ'] = 'UTC';
/* Local development seed. Idempotent: does nothing when theatres already exist. */
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';

import { createPgAdapter } from '../src/prisma/pg-adapter';
import { createMovie, createScreen, createShow } from './fixtures';

const DAYS_AHEAD = 7;
const SHOW_HOURS_IST: readonly number[] = [10, 14, 18, 21.5];

const MOVIES: { title: string; genres: string[]; durationMinutes: number }[] = [
  { title: 'Midnight Orbit', genres: ['Sci-Fi', 'Thriller'], durationMinutes: 141 },
  { title: 'The Last Projectionist', genres: ['Drama'], durationMinutes: 118 },
  { title: 'Saffron Tides', genres: ['Romance', 'Drama'], durationMinutes: 132 },
  { title: 'Neon Harbour', genres: ['Action'], durationMinutes: 124 },
  { title: 'Paper Mountains', genres: ['Animation', 'Family'], durationMinutes: 96 },
];

const THEATRES = [
  { theatreName: 'Lumen Cinemas Indiranagar', city: 'Bengaluru' },
  { theatreName: 'Marquee Cinemas Koramangala', city: 'Bengaluru' },
  { theatreName: 'Reel House Bandra', city: 'Mumbai' },
];

/** 10:00 IST on the given day, expressed in UTC. IST is UTC+05:30 with no DST. */
function istDateTime(day: Date, hour: number): Date {
  const y = day.getUTCFullYear();
  const m = String(day.getUTCMonth() + 1).padStart(2, '0');
  const d = String(day.getUTCDate()).padStart(2, '0');
  const hh = Math.floor(hour);
  const mm = hour % 1 === 0.5 ? '30' : '00';
  return new Date(`${y}-${m}-${d}T${String(hh).padStart(2, '0')}:${mm}:00+05:30`);
}

async function main(): Promise<void> {
  const url = process.env['DATABASE_URL'];
  if (!url) throw new Error('DATABASE_URL is not set');
  const prisma = new PrismaClient({ adapter: createPgAdapter(url) });

  try {
    if ((await prisma.theatre.count()) > 0) {
      console.log('Seed skipped: data already present.');
      return;
    }

    const accounts = [
      {
        email: 'admin@cinescale.local',
        name: 'Platform Admin',
        role: 'SUPER_ADMIN' as const,
        password: 'Admin@12345',
      },
      {
        email: 'manager@cinescale.local',
        name: 'Theatre Manager',
        role: 'THEATRE_MANAGER' as const,
        password: 'Manager@12345',
      },
      {
        email: 'demo@cinescale.local',
        name: 'Demo Customer',
        role: 'CUSTOMER' as const,
        password: 'Demo@12345',
      },
    ];
    for (const account of accounts) {
      await prisma.user.upsert({
        where: { email: account.email },
        update: {},
        create: {
          email: account.email,
          name: account.name,
          role: account.role,
          passwordHash: await bcrypt.hash(account.password, 10),
        },
      });
    }

    const movieIds: string[] = [];
    for (const movie of MOVIES) {
      movieIds.push(await createMovie(prisma, movie));
    }

    const today = new Date();
    const screens: Awaited<ReturnType<typeof createScreen>>[] = [];
    for (const theatre of THEATRES) {
      screens.push(await createScreen(prisma, theatre));
    }

    let showCount = 0;
    for (const screen of screens) {
      for (let dayOffset = 0; dayOffset < DAYS_AHEAD; dayOffset += 1) {
        const day = new Date(
          Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + dayOffset),
        );
        for (const [slot, hour] of SHOW_HOURS_IST.entries()) {
          const movieId = movieIds[(dayOffset + slot) % movieIds.length];
          if (!movieId) throw new Error('no movie scheduled for this slot');
          await createShow(prisma, {
            movieId,
            screenId: screen.screenId,
            seatIds: screen.seatIds,
            startsAt: istDateTime(day, hour),
          });
          showCount += 1;
        }
      }
    }
    console.log(`Seeded ${THEATRES.length} theatres, ${MOVIES.length} movies, ${showCount} shows.`);
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
