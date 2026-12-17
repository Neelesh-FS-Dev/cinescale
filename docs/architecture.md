# Architecture

This document explains how CineScale is put together and why. Every claim here points at code or
a test that enforces it. The short version: a **modular monolith** on **PostgreSQL** where the
database's row locks are the source of truth for seat inventory, with **idempotency keys**,
**signed and deduplicated webhooks**, a **transactional outbox** for side effects, and
**explicit state machines** guarding every status change.

## 1. Context

```
   Customer browser / app                Payment provider (sandbox today,
            │                             Razorpay test mode later)
            │ HTTPS/JSON                             │ signed webhook (HMAC)
            ▼                                        ▼
   ┌──────────────────────────────────────────────────────────────┐
   │                    CineScale API (NestJS)                    │
   │  auth · catalog · holds · bookings · payments · outbox ·     │
   │  sandbox · admin · health · background workers               │
   └──────────────────────────────────────────────────────────────┘
            │ Prisma (pg adapter, UTC sessions)
            ▼
   ┌──────────────────────────────────────────────────────────────┐
   │ PostgreSQL 16 — source of truth: inventory, bookings,        │
   │ payments, idempotency keys, webhook log, outbox              │
   └──────────────────────────────────────────────────────────────┘
```

Redis, RabbitMQ, the Next.js web apps, observability and Kubernetes are **not built yet**; see
`roadmap.md`. The design deliberately works without them: nothing on the reservation path depends
on a cache or a broker, so their failure cannot double-book a seat.

## 2. Containers and modules (current)

| Module     | Responsibility                                                                             | Key files                 |
| ---------- | ------------------------------------------------------------------------------------------ | ------------------------- |
| `core`     | Global wiring: config, Prisma, JWT, throttling, idempotency, outbox writer                 | `src/core/core.module.ts` |
| `auth`     | Register/login (bcrypt, timing-equalised), JWT issue/verify, roles                         | `src/auth/*`              |
| `catalog`  | Movies, showtimes (IST day ranges), seat map with effective status                         | `src/catalog/*`           |
| `booking`  | Holds (reservation), bookings view, cancellation, expiry sweeper                           | `src/booking/*`           |
| `payments` | Gateway port, sandbox adapter, checkout, refunds, webhook processing                       | `src/payments/*`          |
| `outbox`   | Writer (inside transactions), relay (leased claims, retries, DEAD letters), dispatcher     | `src/outbox/*`            |
| `sandbox`  | Simulates the customer paying; signs a real webhook and routes it through the real handler | `src/sandbox/*`           |
| `admin`    | Super-admin views of bookings and the outbox                                               | `src/admin/*`             |
| `health`   | Liveness and readiness (database ping)                                                     | `src/health/*`            |

Modules talk through services, not tables owned by someone else. The one deliberate exception is
that booking code writes `ShowSeat` rows directly, because seat inventory and the booking that owns
it must change in the same transaction. That is the reason these are not separate services yet.

**Why a modular monolith?** One deployable, one database transaction boundary, no distributed
transactions. The seat-reservation invariant spans bookings, seats, idempotency keys and outbox
rows; keeping them in one database makes that invariant a single `COMMIT`. Services are split only
when they solve a measured problem (for example, the notification workers in Phase 3), not in
advance. See ADR-0001.

## 3. Data model

```
User ──< Booking >── Show >── Movie
           │   │        │
           │   │        └──< ShowPrice (category → paise)
           │   │        └──< ShowSeat >── Seat >── Screen >── Theatre
           │   │               (one row per seat per show: the inventory lock)
           │   └──< BookingSeat   (immutable record of what was bought)
           └── Payment (1:1 with booking; unique provider order id)

IdempotencyKey  (userId, key) UNIQUE       — replays the first successful response
WebhookEvent    id PK = provider event id   — deduplicates provider retries
OutboxEvent     status PENDING|PUBLISHED|DEAD, leased by nextAttemptAt
```

Key tables and constraints (see `apps/api/prisma/schema.prisma` and the hand-written SQL at the end
of the migration):

- `ShowSeat (showId, seatId)` is unique: each seat exists once per show, so it has exactly one lock.
- `ShowSeat.status` is `AVAILABLE | HELD | BOOKED`, with `bookingId` and `heldUntil` tied to it by a
  **CHECK constraint**. `AVAILABLE` must have no owner; `HELD` must have an owner and an expiry;
  `BOOKED` must have an owner and no expiry. Any other combination is rejected by PostgreSQL even if
  application code has a bug.
- `Booking.seatCount` is between 1 and 10, and `totalMinor >= 0`.
- `Payment.bookingId` and `Payment.providerOrderId` are unique, so a booking has one order.
- All timestamps are `timestamptz`. Money is integer minor units (paise). Floating point never holds money.

## 4. State machines

Status changes are rare and important, so each one has an explicit transition table and every change
goes through `assertBookingTransition` / `assertPaymentTransition` (`src/booking/state-machines.ts`).

```
Booking:   RESERVED ──► CONFIRMED ──► CANCELLED
              │  ▲          ▲
              │  └─ EXPIRED ┘  (late rescue: paid after expiry, seats still free)
              ├──► EXPIRED ──► FAILED
              ├──► CANCELLED
              └──► FAILED           (captured money but seats lost; refund follows)

Payment:   CREATED ──► CAPTURED ──► REFUND_PENDING ──► REFUNDED
              │            ▲
              └──► FAILED ─┘        (declined attempt, then success on the same order)

Seat:      AVAILABLE ──► HELD ──► BOOKED ──► AVAILABLE
                          │  ▲
                          └──┘  takeover of a hold whose expiry has passed
```

Terminal states are `CANCELLED`, `FAILED` and `REFUNDED`; nothing leaves them. A test asserts that a
cancelled booking can never be confirmed.

## 5. Sequences

### 5.1 Reserve seats (hold)

```
Client            API (HoldsService)                         PostgreSQL
  │ POST /shows/:id/holds                                        │
  │ Idempotency-Key: k, seatIds: [F5,F6]                         │
  │──────────────►│ BEGIN ─────────────────────────────────────►│
  │               │ INSERT IdempotencyKey ON CONFLICT DO NOTHING │  (duplicate blocks
  │               │   (duplicate? → replay stored response)      │   here until the
  │               │ SELECT now()  (database clock, epoch)        │   first tx commits)
  │               │ SELECT ShowSeat … WHERE seatId = ANY(…)      │
  │               │        ORDER BY seatId FOR UPDATE ──────────►│  row locks, fixed order
  │               │ any seat not AVAILABLE or lapsed? → 409 ─────│ → ROLLBACK
  │               │ INSERT Booking(RESERVED, expiresAt=now+TTL)  │
  │               │ INSERT BookingSeat ×n                        │
  │               │ UPDATE ShowSeat SET HELD, bookingId, heldUntil│
  │               │ INSERT OutboxEvent(booking.reserved)         │
  │               │ UPDATE IdempotencyKey SET response           │
  │               │ COMMIT ─────────────────────────────────────►│  all or nothing
  │◄──────────────│ 201 {booking}                                │
```

If anything fails between the first and last statement, the rollback removes the seat changes, the
booking, the outbox event **and** the idempotency key, so the client can retry with the same key.
`seat-reservation.spec.ts` proves this by injecting a failure in the outbox write, just before commit.

### 5.2 Payment webhook (confirm)

```
Provider ──► POST /webhooks/payments  (raw body, X-CineScale-Signature)
  │ verify HMAC-SHA256(raw body) in constant time        → 401 if wrong
  │ parse + zod-validate payload                         → 400 if malformed
  │ BEGIN
  │   INSERT WebhookEvent(id) ON CONFLICT DO NOTHING     → duplicate? → 200 "duplicate"
  │   SELECT Payment WHERE providerOrderId FOR UPDATE    (lock 1: payment)
  │   if Payment is already CAPTURED/REFUNDED: return "already_processed"  (no locks taken)
  │   SELECT Booking FOR UPDATE                          (lock 2: booking)
  │   SELECT now()
  │   if booking RESERVED (or EXPIRED) and every seat still ours or free:
  │       UPDATE ShowSeat → BOOKED        (lock 3: seats, ordered)
  │       UPDATE Booking → CONFIRMED (lateConfirmed if after expiry)
  │       UPDATE Payment → CAPTURED
  │       INSERT OutboxEvent(booking.confirmed)
  │   else:
  │       release any seats still held by this booking
  │       Booking → FAILED (reason), Payment → CAPTURED → REFUND_PENDING
  │       INSERT OutboxEvent(payment.refund_requested)
  │   UPDATE WebhookEvent SET processedAt
  │ COMMIT
  └► 200 {outcome}
```

The refund itself happens later, in the outbox relay (section 5.5), outside the transaction, because
it calls an external system. A failed refund call is retried; the transaction that decided to refund
is already committed.

### 5.3 Hold expiry

Two mechanisms, deliberately redundant:

1. **Lazy:** a lapsed hold (`heldUntil <= now()`) counts as free for the next reservation or seat map,
   so correctness never waits for the sweeper.
2. **Sweeper:** every `HOLD_SWEEP_INTERVAL_MS` it selects expired `RESERVED` bookings with
   `FOR UPDATE SKIP LOCKED`, marks them `EXPIRED`, frees only the seats still attached to them, and
   writes `booking.expired`. `SKIP LOCKED` lets several instances sweep at once without waiting.

### 5.4 Cancellation and refund

Lock order is payment → booking → seats, the same as the webhook. Cancelling a `CONFIRMED` booking is
refused inside the cutoff window (`CANCELLATION_CUTOFF_MINUTES`). Seats return to `AVAILABLE`, the
payment moves to `REFUND_PENDING`, and `payment.refund_requested` is queued. Cancelling twice is a
no-op: the second call returns the booking as it is.

### 5.5 Outbox relay

```
Relay tick (every OUTBOX_POLL_INTERVAL_MS):
  UPDATE OutboxEvent SET attempts+1, nextAttemptAt = now()+30s          -- lease
  WHERE id IN (SELECT … WHERE status='PENDING' AND nextAttemptAt<=now()
               ORDER BY createdAt LIMIT 50 FOR UPDATE SKIP LOCKED)
  RETURNING …
  for each event:
    dispatch(event)  → success: status=PUBLISHED
                     → failure: attempts < MAX → nextAttemptAt = now()+backoff(jitter)
                                attempts ≥ MAX → status=DEAD (visible in /admin/outbox)
```

The lease is the trick that makes the relay crash-safe: if a worker dies after claiming a batch, the
lease expires after 30 s and another worker picks the events up. Delivery is therefore **at least
once**, so every consumer must be idempotent. The refund consumer is: it calls the provider with the
payment id as its idempotency key, and it returns early if the payment is already `REFUNDED`.

## 6. Concurrency model

This is the most important section for interviews. Full reasoning is in ADR-0003.

**The problem.** Many customers try to reserve the same seat at the same moment. A naive
"check then write" (`SELECT status; if AVAILABLE then UPDATE`) lets two requests both see
`AVAILABLE` and both write. That is a double booking.

**The answer used here: pessimistic row locking inside a short transaction.**

1. `SELECT … FOR UPDATE` on the inventory rows. The second requester blocks until the first commits,
   then reads the committed state and is rejected.
2. Availability is **re-checked after the lock**, never before it.
3. Locks are taken in a **fixed order** (ascending seat id). Two requests that want overlapping seats
   therefore always lock in the same sequence, so they cannot deadlock each other.
4. The lock is the defence against double booking. The CHECK constraint guards something narrower: each
   seat row must be internally consistent. It cannot stop two bookings from claiming one seat, because each
   of those rows is consistent on its own. Removing the lock is what makes two bookings succeed: with the
   lock removed for one run, 32 of 300 customers were granted the same seat (`scenarios.md`, scenario 1).

**Lock order across the whole system:** payment → booking → seat inventory. Every path that touches
more than one follows it. The reservation path is the exception that locks seats first, but it
creates the booking afterwards, so it never waits on a booking row that another path holds.

**Isolation level:** `READ COMMITTED` (PostgreSQL default) plus explicit row locks. `SERIALIZABLE`
would also prevent double booking but produces serialization failures that must be retried everywhere;
explicit locks confine contention to the seats actually being fought over.

**Idempotency and duplicates** use the database's unique indexes, not an application check:
`INSERT … ON CONFLICT DO NOTHING` on `(userId, key)` and on the provider event id. A duplicate blocks
on the index until the first transaction commits, then either replays the stored response or
reports "duplicate". The work runs once.

**Time.** Every expiry decision reads the database clock (`extract(epoch from now())`), so instances
with different clocks agree. The process and every pooled session run in UTC, because a naive
timestamp written from a session in another timezone is stored hours off (section 9, incident 1).

## 7. Failure modes and what happens

| Failure                                  | Behaviour                                                                                 | Evidence                                                                |
| ---------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Two customers race for one seat          | Exactly one 201; the rest 409 `SEATS_UNAVAILABLE`                                         | scenario 1 test; k6 runs                                                |
| App crashes mid-reservation              | Transaction never commits; nothing is held                                                | rollback test                                                           |
| Database error during commit             | 500 `INTERNAL`, no partial state, key not stored, retry works                             | rollback test                                                           |
| Lock contention too long                 | Transaction times out after 5 s wait / 10 s run → 503 `SERVICE_BUSY` with `Retry-After`   | filter maps P2028/P2034/40P01                                           |
| Payment provider down                    | Breaker opens after 5 failures; calls fail fast with 503; reservations unaffected         | circuit-breaker test                                                    |
| Webhook delivered 10× concurrently       | Confirmed once; 9 report `duplicate`                                                      | scenario 5 test                                                         |
| Webhook with a forged signature          | 401, no state change                                                                      | signature tests                                                         |
| Payment captured after hold expired      | Late rescue if seats free; otherwise refund                                               | scenario 14 tests                                                       |
| Payment captured for a cancelled booking | Refunded automatically                                                                    | scenario 4 test                                                         |
| Refund call fails                        | Outbox retries with jittered backoff; `DEAD` after 8 attempts, visible in `/admin/outbox` | backoff bounds unit-tested; **no end-to-end test of the DEAD path yet** |
| Redis down                               | Not applicable yet; nothing on the reservation path uses Redis                            | by design                                                               |
| Second backend instance                  | Shares state through PostgreSQL; sees holds immediately                                   | two-instance test + k6                                                  |

## 8. Scaling model

Measured on one laptop (see `benchmarks.md`):

- A single API process handles about **1,900 hold requests/s** on this machine at p95 ≈ 340 ms when
  saturated; below saturation p95 is under 4 ms.
- The hot path is **CPU-bound in the single Node event loop** and **lock-bound** on hot seats.
  Raising the connection pool from 20 to 50 did not change throughput (disproved hypothesis).
- Adding a second instance against the same database **reduced** throughput to about 1,380/s, because
  more transactions queued on the same row locks (`Lock:transactionid` waits were observed).

What this means for scale:

- **Vertical:** more cores per process needs multiple processes; Node is single-threaded per process.
- **Horizontal:** instances are stateless, so they scale behind a load balancer. The bottleneck moves to
  the database's row locks for hot shows. The remedies are to shorten lock hold time, to reduce the
  number of requests that can reach one show's inventory (waiting room), and to shard by show.
- **Read scale:** the seat map and showtimes are read-heavy and could move to replicas or a cache,
  with the price that a cached map can be stale. Reservations must always read the primary.
- **Rate limits are per instance today.** The throttler uses its default in-memory store, so with N
  instances a client gets roughly N times the configured budget. Redis-backed storage (scenario 12,
  Phase 2) is the fix; until then the limit is a per-process guard, not a global quota.

## 9. Incidents found while building (and what they taught)

1. **Expiries were off by 5.5 hours.** The development machine runs in India Standard Time. Two
   things combined: the driver mis-handled `timestamptz` values carrying a non-UTC offset, and the test
   and seed clients did not pin their session to UTC, so a show at 14:29 UTC was written as 14:29 IST
   and read back as 08:59 UTC. Fix: every Prisma client uses a session with `-c timezone=UTC`, the
   process pins `TZ=UTC`, and the database clock is read as epoch seconds. Regression tests assert that
   a hold lasts exactly its TTL and that the database clock matches the application clock.
2. **NestJS constructor injection silently broke under `tsx` and esbuild.** Those tools do not emit
   decorator metadata, so Nest injected `undefined`. Fix: `nest start` (tsc) for development and the SWC
   plugin for Vitest, both of which emit metadata.
3. **Prisma 7's default generator emitted ESM.** It is incompatible with a CommonJS Nest build. Fix: use
   the `prisma-client-js` generator with the pg driver adapter.
4. **macOS caps the listen backlog at 128.** A burst of 300 simultaneous connections was reset by the
   kernel before reaching Node. Fix in tests: bound the client's sockets. Fix in load tests: pace
   arrivals. Raising the kernel limit needs `sudo` and was deliberately not done.
5. **The webhook processor would have failed its own rescue update.** Setting `bookingId` on rows still
   marked `AVAILABLE` violates the CHECK constraint. Fix: one statement sets status, owner and expiry
   together. This is the kind of bug the constraint exists to surface.
6. **Lock order had to be made explicit.** Payment-side paths (webhook, cancellation, refund request)
   and the seat-side paths (reservation, sweeper) touch the same rows. Two transactions taking those
   locks in opposite orders can deadlock, so the order was written down and applied to every path:
   payment → booking → seats. The reservation path locks seats first, but it creates its booking inside
   the same transaction, so it never waits on a booking row that another path holds. The opposite-order
   test in `seat-reservation.spec.ts` checks the seat-level half of this rule.

## 10. What is deliberately not here yet

Redis (rate limiting store, caching, waiting room), RabbitMQ (cross-service events), WebSockets (live
seat map), the Next.js customer app and the theatre/admin/playground UIs, OpenTelemetry and Prometheus,
Docker images, Kubernetes/Helm, Terraform, GitHub Actions CI, and zero-downtime deployment. Each is
listed with its phase in `roadmap.md`, and `progress.md` says which scenarios are covered.
