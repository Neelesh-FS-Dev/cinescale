# Start here: how CineScale works

This is the orientation: what the project is, how the code is laid out, what happens to one request,
the terms you need, and where to read first. The later parts go deeper.

## 1. What it is

A movie ticket platform in which the hard part is **not selling the same seat twice**, even when a
thousand people click it in the same second, when a client retries, when a payment provider sends the same
webhook ten times, and when a payment arrives after the customer's time ran out.

Everything else (browsing, auth, the admin views) is conventional. The booking core is where the engineering is.

## 2. Repository map

```
cinescale/
├── apps/api/                 NestJS backend (the system so far)
│   ├── src/
│   │   ├── booking/          holds (reserve), bookings, cancel, expiry sweeper   ← the core
│   │   ├── payments/         gateway port, sandbox adapter, checkout, webhooks   ← the core
│   │   ├── common/           row-lock helpers (db.ts), errors, breaker, workers
│   │   ├── outbox/           event writer, relay (leases, retries), dispatcher
│   │   ├── idempotency/      request keys stored in PostgreSQL
│   │   ├── auth/  catalog/  sandbox/  admin/  health/
│   │   └── config/           environment validation (zod); timezone pin
│   ├── prisma/               schema, migrations (with hand-written CHECK constraints), seed
│   └── test/                 unit/ and integration/ suites; setup and helpers
├── packages/contracts/       zod schemas and error codes shared by the API and future clients
├── load-tests/               k6 scripts, fixture preparation, invariant verifier, runner
└── docs/                     this documentation (architecture, scenarios, ADRs, benchmarks)
```

## 3. What happens to one request

Take `POST /api/v1/shows/:showId/holds` (reserve seats):

1. **Body parsing**: JSON only, capped at 100 kB. Raw bytes are kept for webhook signatures.
2. **Request id**: every request gets an id, returned in errors and logs.
3. **Security headers and CORS**: helmet, and an allowlist of origins.
4. **Global throttler**: counts requests per client; returns `429` when the budget is spent.
5. **JWT guard** (per controller): verifies the bearer token and attaches the actor.
6. **Validation pipes**: the id must be a UUID; the body is checked against its zod schema.
7. **Controller** (`booking.controllers.ts`): reads the `Idempotency-Key` header, calls the service.
8. **Service** (`holds.service.ts`): one database transaction, described in `architecture.md` §5.1.
9. **Response**: `201` with the booking, or the error envelope `{ error: { code, message, requestId, details } }`.
10. **Errors** of any kind pass through one filter (`http-exception.filter.ts`), which maps them to a status
    and a stable code. Unknown errors return a generic `500` with no internals.

Background work runs beside the API: the **sweeper** (expires lapsed holds) and the **outbox relay**
(delivers events and retries refunds). Both are interval workers that never overlap themselves.

## 4. Terms you will meet

| Term                        | Meaning here                                                                                                    |
| --------------------------- | --------------------------------------------------------------------------------------------------------------- |
| **Show**                    | One screening: a movie at a screen at a time.                                                                   |
| **ShowSeat**                | One seat for one show. This row is what gets locked. Its status is `AVAILABLE`, `HELD` or `BOOKED`.             |
| **Hold**                    | A temporary reservation of seats. It expires after `HOLD_TTL_SECONDS` (480 by default).                         |
| **Booking**                 | The customer's order for seats. Status: `RESERVED`, `CONFIRMED`, `EXPIRED`, `CANCELLED`, `FAILED`.              |
| **Payment**                 | The money side. Status: `CREATED`, `CAPTURED`, `REFUND_PENDING`, `REFUNDED`, `FAILED`.                          |
| **Idempotency key**         | A value the client sends so that a retry of the same request is safe.                                           |
| **Webhook**                 | An HTTP call from the payment provider when a payment succeeds or fails.                                        |
| **Signature (HMAC)**        | A keyed hash over the request body. It proves the sender knows the secret and the body was not altered.         |
| **Row lock** (`FOR UPDATE`) | Until the transaction ends, other transactions wait before changing that row.                                   |
| **`SKIP LOCKED`**           | Take only rows nobody has locked. Lets workers share a queue without waiting on each other.                     |
| **CHECK constraint**        | A database rule, such as "a booked seat has an owner". The database rejects violations.                         |
| **Outbox**                  | A table of events written in the same transaction as the change they describe, then delivered later.            |
| **Lease**                   | A claim on outbox events for a limited time. If the worker dies, the claim expires and someone else takes over. |
| **At-least-once**           | Delivery may repeat. So every consumer must be safe to run twice.                                               |
| **Dead letter (`DEAD`)**    | An event that failed too many times. It stays visible for a person to look at.                                  |
| **Circuit breaker**         | After repeated failures, stop calling a dependency for a while and fail fast.                                   |
| **Late rescue**             | A payment that arrives after the hold expired, confirmed because the seats are still free.                      |
| **Invariant**               | A rule that must always hold, such as "no seat is claimed twice". The load tests check them.                    |
| **p95 / p99**               | The latency that 95% or 99% of requests beat. Tails matter more than averages under contention.                 |

## 5. Where to read the code first

Read in this order. Each file is short enough to follow in one sitting.

1. `apps/api/src/common/db.ts`: `lockShowSeats` (the ordered `FOR UPDATE`) and `dbNow` (the database clock).
2. `apps/api/src/booking/holds.service.ts`: `reserveInTx` is the whole reservation.
3. `apps/api/src/booking/state-machines.ts`: the allowed transitions, and `isSeatReservable`.
4. `apps/api/src/payments/webhook.service.ts`: `onCaptured` (confirm or refund).
5. `apps/api/src/booking/bookings.service.ts`: `cancel` and `sweepExpiredHolds`.
6. `apps/api/src/outbox/outbox.relay.ts`: the leased claim and the retry schedule.
7. `apps/api/prisma/migrations/`: the CHECK constraints at the end of the init migration.

Then read the tests that prove them: `test/integration/seat-reservation.spec.ts` is the most informative.

## 6. How to check a claim yourself

- **Run the tests.** `npm test --workspace apps/api` runs 61 tests against a real PostgreSQL database.
- **Run a load test.** `docs/benchmarks.md` §6 gives the commands. The runner checks the invariants after the run.
- **Read the invariant checker.** `load-tests/verify.mjs` is 50 lines and queries the database directly.
- **Break a rule on purpose.** Remove the `FOR UPDATE` in `lockShowSeats` and run the seat race test. It fails:
  32 of 300 customers were granted the same seat, where the test expects one. That is the evidence that the lock
  is what keeps the seat safe. The CHECK constraints do not do this job.
