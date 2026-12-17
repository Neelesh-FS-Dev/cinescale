// Checks the double-booking invariants directly in the database after a load run.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, '..', 'apps', 'api', 'package.json'));
const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const showId = process.argv[2];
if (!showId) throw new Error('usage: node verify.mjs <showId>');
const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL, options: '-c timezone=UTC' }),
});

const bookings = await prisma.booking.groupBy({
  by: ['status'],
  where: { showId },
  _count: { _all: true },
});
// Seats claimed by live (RESERVED or CONFIRMED) bookings. A seat claimed twice is a double booking.
const doubleClaims = await prisma.$queryRaw`
  SELECT bs."seatId", COUNT(*)::int AS claims
  FROM "BookingSeat" bs JOIN "Booking" b ON b.id = bs."bookingId"
  WHERE b."showId" = ${showId}::uuid AND b.status IN ('RESERVED', 'CONFIRMED')
  GROUP BY bs."seatId" HAVING COUNT(*) > 1`;
const inventory = await prisma.showSeat.groupBy({
  by: ['status'],
  where: { showId },
  _count: { _all: true },
});
// Inventory must agree with the bookings that own it.
const orphanedOwnership = await prisma.$queryRaw`
  SELECT COUNT(*)::int AS n FROM "ShowSeat" ss
  LEFT JOIN "Booking" b ON b.id = ss."bookingId"
  WHERE ss."showId" = ${showId}::uuid AND ss.status <> 'AVAILABLE'
    AND (b.id IS NULL OR b.status NOT IN ('RESERVED', 'CONFIRMED'))`;
const liveSeatsNotOwned = await prisma.$queryRaw`
  SELECT COUNT(*)::int AS n FROM "BookingSeat" bs
  JOIN "Booking" b ON b.id = bs."bookingId"
  JOIN "ShowSeat" ss ON ss."showId" = bs."showId" AND ss."seatId" = bs."seatId"
  WHERE b."showId" = ${showId}::uuid AND b.status IN ('RESERVED', 'CONFIRMED')
    AND ss."bookingId" IS DISTINCT FROM b.id`;

const report = {
  bookingsByStatus: Object.fromEntries(bookings.map((r) => [r.status, r._count._all])),
  inventoryByStatus: Object.fromEntries(inventory.map((r) => [r.status, r._count._all])),
  doubleClaimedSeats: doubleClaims.length,
  seatsOwnedByNonLiveBooking: orphanedOwnership[0].n,
  liveBookingSeatsNotOwnedByInventory: liveSeatsNotOwned[0].n,
};
report.invariantsHold =
  report.doubleClaimedSeats === 0 &&
  report.seatsOwnedByNonLiveBooking === 0 &&
  report.liveBookingSeatsNotOwnedByInventory === 0;
console.log(JSON.stringify(report, null, 2));
await prisma.$disconnect();
process.exitCode = report.invariantsHold ? 0 : 1;
