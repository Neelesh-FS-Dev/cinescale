// Prepares load-test fixtures: 1000 customers with signed tokens and two dedicated shows.
// Runs against a dedicated database (cinescale_loadtest), never against development data.
import { createHmac, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, '..', 'apps', 'api', 'package.json'));
const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');

const url = process.env.DATABASE_URL;
const secret = process.env.JWT_SECRET;
const USERS = Number(process.env.LOAD_USERS ?? 1000);
if (!url || !url.endsWith('/cinescale_loadtest'))
  throw new Error('Set DATABASE_URL to the cinescale_loadtest database');
if (!secret) throw new Error('Set JWT_SECRET (same value the API uses)');

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: url, options: '-c timezone=UTC' }),
});
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function sign(claims) {
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({
    ...claims,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 86400,
  });
  const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

const rows = 'ABCDEFGHIJ'.split('');
const categoryFor = (row) => (row <= 'B' ? 'RECLINER' : row <= 'F' ? 'PREMIUM' : 'STANDARD');

await prisma.$executeRawUnsafe(
  'TRUNCATE TABLE "OutboxEvent","WebhookEvent","IdempotencyKey","Payment","BookingSeat","ShowSeat","Booking","ShowPrice","Show","Movie","Seat","Screen","Theatre","User" RESTART IDENTITY CASCADE',
);

const users = [];
for (let i = 0; i < USERS; i += 1) {
  users.push({
    id: randomUUID(),
    email: `load-${i}@cinescale.test`,
    name: `Load ${i}`,
    passwordHash: 'not-used-for-token-auth',
  });
}
await prisma.user.createMany({ data: users });

const theatre = await prisma.theatre.create({
  data: { name: 'Load Theatre', city: 'Loadville', address: 'Benchmark Street' },
});
const screen = await prisma.screen.create({ data: { theatreId: theatre.id, name: 'Screen 1' } });
const seatRows = rows.flatMap((row) =>
  Array.from({ length: 12 }, (_, n) => ({
    id: randomUUID(),
    screenId: screen.id,
    row,
    number: n + 1,
    category: categoryFor(row),
  })),
);
await prisma.seat.createMany({ data: seatRows });
const movie = await prisma.movie.create({
  data: {
    title: 'Load Film',
    synopsis: 'Benchmark fixture',
    durationMinutes: 100,
    language: 'English',
    genres: ['Test'],
    certificate: 'U',
    releaseDate: new Date('2026-01-01'),
  },
});

async function makeShow(startsAt) {
  const show = await prisma.show.create({
    data: { movieId: movie.id, screenId: screen.id, startsAt },
  });
  await prisma.showPrice.createMany({
    data: [
      { showId: show.id, category: 'STANDARD', amountMinor: 22000 },
      { showId: show.id, category: 'PREMIUM', amountMinor: 35000 },
      { showId: show.id, category: 'RECLINER', amountMinor: 60000 },
    ],
  });
  await prisma.showSeat.createMany({
    data: seatRows.map((s) => ({ showId: show.id, seatId: s.id })),
  });
  return show.id;
}

const startsAt = new Date(Date.now() + 2 * 86400_000);
const contestedShow = await makeShow(startsAt);
const rushShow = await makeShow(new Date(startsAt.getTime() + 3600_000));
const seatF5 = seatRows.find((s) => s.row === 'F' && s.number === 5).id;

const fixtures = {
  generatedAt: new Date().toISOString(),
  users: users.map((u) => ({ id: u.id, token: sign({ sub: u.id, role: 'CUSTOMER' }) })),
  contested: { showId: contestedShow, seatId: seatF5 },
  rush: {
    showId: rushShow,
    seatIds: seatRows.map((s) => s.id),
    seatLabels: seatRows.map((s) => `${s.row}${s.number}`),
  },
};
mkdirSync(join(here, '.generated'), { recursive: true });
writeFileSync(join(here, '.generated', 'fixtures.json'), JSON.stringify(fixtures));
console.log(`prepared ${users.length} users, 2 shows (${seatRows.length} seats each)`);
await prisma.$disconnect();
