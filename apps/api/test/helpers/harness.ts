import { Agent } from 'undici';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import type { UserRole } from '@cinescale/contracts';
import { createPgAdapter } from '../../src/prisma/pg-adapter';
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';

import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/bootstrap';
import { OutboxRelay } from '../../src/outbox/outbox.relay';
import { BookingsService } from '../../src/booking/bookings.service';
import { createMovie, createScreen, createShow } from '../../prisma/fixtures';
import { buildSignedPaymentWebhook } from '../../src/payments/sandbox-simulator';
import { PAYMENT_GATEWAY, type PaymentGateway } from '../../src/payments/payment-gateway';

export const prisma = new PrismaClient({
  adapter: createPgAdapter(process.env['DATABASE_URL']!, 10),
});

const TABLES = [
  'OutboxEvent',
  'WebhookEvent',
  'IdempotencyKey',
  'Payment',
  'BookingSeat',
  'ShowSeat',
  'Booking',
  'ShowPrice',
  'Show',
  'Movie',
  'Seat',
  'Screen',
  'Theatre',
  'User',
];

export async function resetDatabase(): Promise<void> {
  await prisma.$executeRawUnsafe(
    `TRUNCATE TABLE ${TABLES.map((t) => `"${t}"`).join(', ')} CASCADE`,
  );
}

export interface RunningApi {
  app: INestApplication;
  url: string;
}

/** Boots a full HTTP app on an ephemeral port, sharing the real pipeline with production. */
export async function startApi(options: { gateway?: PaymentGateway } = {}): Promise<RunningApi> {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (options.gateway)
    builder = builder.overrideProvider(PAYMENT_GATEWAY).useValue(options.gateway);
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication({ rawBody: true });
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address() as { port: number };
  return { app, url: `http://127.0.0.1:${address.port}/api/v1` };
}

export async function startInstances(count: number): Promise<RunningApi[]> {
  const instances: RunningApi[] = [];
  for (let i = 0; i < count; i += 1) instances.push(await startApi());
  return instances;
}

export async function stopInstances(instances: RunningApi[]): Promise<void> {
  for (const instance of instances) await instance.app.close();
}

// macOS caps the listen backlog at 128 (kern.ipc.somaxconn). Bounding client sockets keeps bursts within it.
const sharedAgent = new Agent({ connections: 96 });

export interface ApiResponse<T = any> {
  status: number;
  body: T;
  headers: Headers;
}

export interface CallOptions {
  token?: string;
  body?: unknown;
  key?: string;
  rawBody?: string;
  headers?: Record<string, string>;
}

/** Thin fetch wrapper. Never throws on HTTP errors so tests can assert on status codes. */
export async function api<T = any>(
  base: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  options: CallOptions = {},
): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.token) headers['authorization'] = `Bearer ${options.token}`;
  if (options.key) headers['idempotency-key'] = options.key;
  let payload: string | undefined;
  if (options.rawBody !== undefined) {
    payload = options.rawBody;
    headers['content-type'] = 'application/json';
  } else if (options.body !== undefined) {
    payload = JSON.stringify(options.body);
    headers['content-type'] = 'application/json';
  }
  const res = await fetch(base + path, { method, headers, body: payload, dispatcher: sharedAgent });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text.length ? JSON.parse(text) : undefined;
  } catch {
    // Non-JSON responses are returned as text.
  }
  return { status: res.status, body: body as T, headers: res.headers };
}

const jwt = new JwtService({ secret: process.env['JWT_SECRET']! });
let cachedHash: string | undefined;
const PASSWORD = 'Test@12345';

export interface TestUser {
  id: string;
  role: UserRole;
  token: string;
}

/** Creates a user directly in the database and signs a token for them. Much faster than /auth/register. */
export async function makeUser(role: UserRole = 'CUSTOMER', label = 'user'): Promise<TestUser> {
  cachedHash ??= await bcrypt.hash(PASSWORD, 4);
  const user = await prisma.user.create({
    data: {
      email: `${label}-${Math.random().toString(36).slice(2, 10)}@test.local`,
      name: label,
      passwordHash: cachedHash,
      role,
    },
  });
  const token = await jwt.signAsync({ sub: user.id, role });
  return { id: user.id, role, token };
}

export interface TestShow {
  showId: string;
  screenId: string;
  seatIds: string[];
  /** Map of seat label (e.g. "F5") to seat id. */
  seatByLabel: Map<string, string>;
}

/** Creates a fresh theatre, screen and show. `startsInMinutes` controls how soon it starts. */
export async function makeShow(options: { startsInMinutes?: number } = {}): Promise<TestShow> {
  const screen = await createScreen(prisma, {
    theatreName: `Test Theatre ${Math.random().toString(36).slice(2, 7)}`,
    city: 'Testville',
  });
  const movieId = await createMovie(prisma, { title: 'Fixture Film' });
  const startsAt = new Date(Date.now() + (options.startsInMinutes ?? 24 * 60) * 60_000);
  const showId = await createShow(prisma, {
    movieId,
    screenId: screen.screenId,
    seatIds: screen.seatIds,
    startsAt,
  });
  const seats = await prisma.seat.findMany({
    where: { screenId: screen.screenId },
    select: { id: true, row: true, number: true },
  });
  const seatByLabel = new Map(seats.map((s) => [`${s.row}${s.number}`, s.id]));
  return { showId, screenId: screen.screenId, seatIds: screen.seatIds, seatByLabel };
}

/** Drains the outbox until nothing is due. Used to make asynchronous refunds observable. */
export async function drainOutbox(app: INestApplication): Promise<void> {
  const relay = app.get(OutboxRelay);
  for (let i = 0; i < 20; i += 1) {
    const handled = await relay.drain(200);
    if (handled === 0) return;
  }
}

/** Expires every reservation whose hold has lapsed. */
export async function sweepHolds(app: INestApplication): Promise<number> {
  return app.get(BookingsService).sweepExpiredHolds();
}

/** Sends a correctly signed sandbox webhook to a running instance. */
export async function sendWebhook(
  base: string,
  input: {
    orderId: string;
    paymentId: string;
    amountMinor: number;
    outcome: 'captured' | 'failed';
    eventId?: string;
  },
): Promise<ApiResponse> {
  const { rawBody, signature } = buildSignedPaymentWebhook(
    process.env['PAYMENT_WEBHOOK_SECRET']!,
    input,
  );
  return api(base, 'POST', '/webhooks/payments', {
    rawBody: rawBody.toString('utf8'),
    headers: { 'x-cinescale-signature': signature },
  });
}

export async function disconnectPrisma(): Promise<void> {
  await prisma.$disconnect();
}

/**
 * Runs `fn` with environment overrides applied, then restores the previous values. Config is read
 * when the Nest module compiles, so wrap the call that starts the app.
 */
export async function withEnv<T>(vars: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    previous.set(key, process.env[key]);
    process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = value;
    }
  }
}

/** Waits until `ms` milliseconds have passed. Used to let short holds lapse in tests. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
