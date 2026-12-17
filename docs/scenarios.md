# The 15 engineering scenarios

Each scenario states the problem, the naive approach and why it fails, what CineScale does, the tests
that prove it, what was measured, and what is still missing. Status is one of:

- **Done**: implemented and proven by automated tests (and load tests where the scenario is about load).
- **Partial**: a real part is built and tested; the rest of the scenario is named, not built.
- **Not built**: designed or planned, no working code.

| #   | Scenario                                    | Status                                                                                         |
| --- | ------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 1   | Concurrent seat booking                     | **Done** (tests + 1,000-user k6)                                                               |
| 2   | Temporary holds with expiry                 | **Done**                                                                                       |
| 3   | Atomic multi-seat booking                   | **Done**                                                                                       |
| 4   | Payment succeeded, booking failed           | **Done** (refund paths)                                                                        |
| 5   | Duplicate webhooks and duplicate requests   | **Done**                                                                                       |
| 6   | Traffic spikes                              | **Partial** (measured to ~1.9k req/s on one laptop; no waiting room, no autoscaling)           |
| 7   | Real-time seat availability                 | **Not built** (REST seat map only; no WebSocket or SSE)                                        |
| 8   | Redis failure and caching                   | **Not built** (Redis runs locally but no code uses it yet)                                     |
| 9   | Database failure                            | **Partial** (rollback at the commit point tested; no real outage or failover test)             |
| 10  | Multi-instance concurrency                  | **Partial** (two instances tested for correctness; no load balancer or orchestrator)           |
| 11  | Cancellations and refunds                   | **Done**                                                                                       |
| 12  | Bot protection, rate limiting, waiting room | **Partial** (rate limiting tested; no bot detection, no waiting room; limits are per instance) |
| 13  | Discovery caching                           | **Partial** (indexes in place; no cache layer; not load-tested)                                |
| 14  | Payment after hold expiry                   | **Done**                                                                                       |
| 15  | Zero-downtime deployment                    | **Not built** (graceful shutdown hooks only; no rolling deploy)                                |

Totals: 7 done, 5 partial, 3 not built.

---

## 1. Concurrent seat booking

**Problem.** Many customers try to reserve the same seat at the same moment.

**Naive approach.** `SELECT status FROM seats WHERE id = ?`, check `AVAILABLE` in application code,
then `UPDATE … SET status = 'HELD'`. Two requests both read `AVAILABLE` before either writes, and
both succeed. That is a double booking, and it appears only under load, so it passes manual testing.

**What we built.**

- `lockShowSeats` (`src/common/db.ts`) runs `SELECT … WHERE seatId = ANY(…) ORDER BY seatId FOR UPDATE`.
  The second requester blocks until the first commits, then reads the committed state.
- Availability is checked **after** the lock. Expired holds count as free (see scenario 2).
- Any seat that is not reservable rejects the whole request with `409 SEATS_UNAVAILABLE` and the labels
  of the blocked seats (`src/booking/holds.service.ts`).
- A `CHECK` constraint in PostgreSQL makes an inconsistent seat row impossible to store. It does not stop two
  bookings from claiming one seat; the lock does (see the experiment below).

**Tests.** `test/integration/seat-reservation.spec.ts`:

- _scenario 1: exactly one of 300 simultaneous customers gets a contested seat._ The 300 requests are
  split across two running API instances, so the proof covers cross-instance races.
- _shares one database across instances: a hold on instance A is visible to instance B at once._

**Measured** (k6, one laptop, API + Postgres + k6 on the same machine; `docs/benchmarks/SUMMARY.md`):

| Run                                          | Attempts | Granted | Rejected | Double claims |    p95 |
| -------------------------------------------- | -------: | ------: | -------: | ------------: | -----: |
| 1,000 customers race one seat, paced 200 rps |    1,001 |       1 |    1,000 |             0 | 4.1 ms |
| 1,000 customers race one seat, burst in 1 s  |    1,001 |       1 |    1,000 |             0 | 3.0 ms |

**Gaps.** The 1,000-user unpaced start produced 77 connection resets from the macOS listen backlog
(128), which the server never saw. Those runs are reported but superseded by the paced runs.

**Experiment: the lock is what prevents the double booking.** The seat-lock query was temporarily changed
to drop its `FOR UPDATE` clause (one line, nothing else), and the scenario 1 test was run. Result: the test
failed with `expected 32 to be 1`. **32 of 300 customers were granted the same seat.** The file was then
restored and confirmed identical to the original. Without the lock, the availability check and the write are
separate steps, and requests interleave between them. (Log: `scratchpad/race-no-lock.log`.)

## 2. Temporary holds with expiry

**Problem.** A customer who selects seats and walks away must not block those seats forever, and a
payment that arrives late must still be handled correctly.

**Naive approach.** A cron job that resets seats every minute. Seats stay blocked for up to a minute
after expiry, and a crashed job leaves them blocked indefinitely.

**What we built.** Two mechanisms, deliberately redundant:

1. **Lazy reclaim.** A hold is a `ShowSeat` with `heldUntil`. Any reader treats `heldUntil <= now()`
   as free (`isSeatReservable`, `src/booking/state-machines.ts`). Correctness never waits for the sweeper.
2. **Sweeper** (`sweepExpiredHolds`, `src/booking/bookings.service.ts`). Every `HOLD_SWEEP_INTERVAL_MS`
   it claims expired `RESERVED` bookings with `FOR UPDATE SKIP LOCKED`, sets them `EXPIRED`, and frees
   only the seats still attached to them. `SKIP LOCKED` lets several instances sweep without waiting.

- `now()` is the database clock (epoch-based), so instances with different clocks agree.

**Tests.** `expiry.spec.ts`: a lapsed hold is shown as available and can be taken before the sweeper
runs; the sweeper expires reservations exactly once even when several sweeps run concurrently; an
expired reservation cannot be paid for. `clock.spec.ts`: a hold lasts exactly `HOLD_TTL_SECONDS`.

**Trade-off.** A hold lasts 8 minutes (`HOLD_TTL_SECONDS=480`). Longer holds protect checkout;
shorter holds release seats faster. This is a product decision, set by configuration.

## 3. Atomic multi-seat booking

**Problem.** A group wants seats 5, 6 and 7. If seat 6 is taken, the group must not end up with 5
and 7 with no way to know they are split.

**Naive approach.** Reserve seats one at a time. A failure on the third seat leaves two held, which
is partial state the client cannot easily undo.

**What we built.** All seats are locked in one transaction, in ascending id order, and either all are
reserved or none are. The request is rejected with the full list of blocked seats. A reservation is
capped at 10 seats (`MAX_SEATS_PER_BOOKING`), and the `Booking_seatCount_range` constraint enforces it in the database.

**Tests.** `seat-reservation.spec.ts`:

- _overlapping multi-seat requests are all-or-nothing and never double-book_ (150 overlapping requests).
- _never deadlocks when requests lock the same seats in opposite orders._ Two requests take the same
  seats in reverse order; both complete, and neither hangs.
- _rolls back the whole reservation when the database fails mid-transaction._

**Measured.** The k6 ticket-rush scenario requests **two** seats per attempt from a 120-seat show.
At 5,000 attempts and 1,000 rps: 59 bookings granted, 4,942 rejected, 0 double claims, and 118 seats
held plus 2 available (120 in total).

## 4. Payment succeeded, booking failed

**Problem.** The customer pays, but the seats are gone: the hold expired and someone else took them,
or the reservation was cancelled. The money has been captured, so it must come back.

**Naive approach.** Confirm the booking whatever state it is in, or drop the payment silently.

**What we built.** The webhook processor (`src/payments/webhook.service.ts`) decides in one transaction:

- If the booking is live (or expired but the seats are still free, see scenario 14) and the amount
  matches, confirm it.
- Otherwise release any seats still held, set the booking `FAILED` with a reason, and move the payment
  `CAPTURED → REFUND_PENDING`, queueing `payment.refund_requested` in the outbox.
- The refund call runs **outside** that transaction in the outbox relay, so a slow provider cannot hold
  database locks. Refunds use the payment id as the idempotency key, so a retry cannot refund twice.

**Tests.** `payments.spec.ts`:

- _a captured payment for a reservation cancelled before payment is refunded automatically_ (scenario 4).
- _refunds when the amount captured does not match the order._
- _ignores a webhook for an order we never issued, without changing state._

**Gap.** A refund that keeps failing reaches `DEAD` after 8 attempts and is visible in `/admin/outbox`.
The backoff bounds are unit-tested; there is no end-to-end test of the DEAD path yet.

## 5. Duplicate webhooks and duplicate requests

**Problem.** Payment providers and mobile clients retry. The same event or the same request arrives
many times, sometimes at the same instant.

**Naive approach.** Check a "processed" flag, then act. Two concurrent deliveries both see the flag
unset and both act.

**What we built.**

- **Requests:** `Idempotency-Key` is required on holds. `INSERT … ON CONFLICT DO NOTHING` on
  `(userId, key)` means a concurrent duplicate blocks on the index until the first transaction commits,
  then replays the stored response with `Idempotent-Replayed: true`. The same key with a different body
  returns `422 IDEMPOTENCY_KEY_REUSED`. A failed attempt rolls the key back, so a retry is allowed.
- **Webhooks:** `WebhookEvent.id` is the provider's event id, inserted with `ON CONFLICT DO NOTHING`
  as the first statement of the transaction. A repeat returns `duplicate`.
- **Orders:** a repeated checkout returns the existing provider order (`checkout is idempotent`).

**Tests.** `idempotency.spec.ts`: _20 identical retries that arrive together produce exactly one booking_;
_rejects a reused key carrying a different body with 422_; _scopes keys to the user_. `payments.spec.ts`:
_ten identical webhook deliveries confirm the booking exactly once_; _a different event id for an
already-captured order is ignored_.

## 6. Traffic spikes

**Problem.** A popular release opens bookings and tens of thousands of people arrive in a minute.

**Naive approach.** Let every request hit the database and let it fail under load.

**What we built.** Traffic is bounded at three points: the per-client throttler (scenario 12), a
connection pool with a fixed size (`DATABASE_POOL_MAX`), and transaction timeouts (`TX_OPTIONS` in
`src/common/db.ts`: 5 s to get a pooled connection, 10 s for the whole transaction, lock waits included).
When a timeout or deadlock occurs, the client gets `503 SERVICE_BUSY` with `Retry-After: 1` instead of a
stack trace. Note that a rejected hold still takes the seat locks and reads the rows, so a spike of
losing requests costs real database time. That cost is what the measurements below quantify.

**Measured** (`docs/benchmarks/SUMMARY.md`, one laptop, the same machine as the client):

- Sustained 995 requests/s with p95 3.5 ms and zero 5xx responses (5,000-attempt run).
- At an offered 2,000 rps against one instance, the system achieved about 1,880 rps with p95 344 ms and
  **zero 5xx**. Latency rose because requests queued, but no request was lost to a server error.
  The k6 client dropped 449 iterations because it reached its VU limit.

**Gaps.** No waiting room (scenario 12), no autoscaling, and no measurement on separate hardware.
The laptop shares CPU between client, API and database, so these are a local baseline.

## 7. Real-time seat availability

**Problem.** Customers watch a seat map. When someone else takes a seat, it should change on their
screen without a manual refresh.

**Status: not built.** The seat map is a REST call (`GET /shows/:id/seat-map`) that returns the
effective status and a server time. Nothing pushes changes.

**Planned.** Publish seat-change events from the outbox to a WebSocket gateway, with a periodic full
refresh as a fallback so that a dropped socket cannot leave a stale map. The map is advisory: the
reservation itself still decides, and a stale map costs at worst a `409`.

## 8. Redis failure and caching

**Problem.** Redis is fast but not authoritative. If it fails or is stale, the system must not
double-book or lose money.

**Status: not built.** Redis 8 runs locally but no code uses it. This is deliberate: the reservation
path has no Redis client at all, so it cannot depend on Redis. When Redis arrives (Phase 2) it will be
used for distributed rate limits, the waiting room and the seat-map cache. The test for this scenario
(stop Redis mid-load, confirm bookings still succeed and the map degrades to the database) cannot
exist until there is something to stop.

## 9. Database failure

**Problem.** The database becomes slow, drops connections, or fails over.

**What we built.**

- **Atomicity:** a failure at any point rolls back the whole reservation; a retry with the same key works.
  Tested by making the outbox write fail after the seats are updated.
- **Error mapping:** Prisma `P2028`/`P2034` and Postgres `40P01` (deadlock), `40001` (serialization) and
  `55P03` (lock not available) become `503 SERVICE_BUSY` with `Retry-After`. Unknown errors become a
  generic `500 INTERNAL` with no internals leaked (`src/common/http-exception.filter.ts`).
- **Readiness:** `GET /health/ready` runs `SELECT 1`, so a load balancer stops sending traffic to an
  instance whose database is unreachable.

**Gaps.** The error mapping is implemented but not separately tested with each code. There is no test
with a real database outage, restart, or failover (the rollback test injects a failure).

## 10. Multi-instance concurrency

**Problem.** Two or more API processes run at once. Any state held in process memory breaks.

**What we built.** No instance holds state that matters. The seat rows, idempotency keys, webhook
log and outbox are all in PostgreSQL, so instances are interchangeable.

**Tests.** Two instances run in the same test process. _A hold on instance A is visible to instance B
at once._ The 300-customer race above is split across them.

**Measured.** Two instances at 2,000 offered rps: no double claims, no 5xx, and the invariants held,
but **throughput fell** from about 1,880 to about 1,380 rps and p95 rose from 344 ms to 1,804 ms.
Postgres wait sampling showed `Lock:transactionid` waits. More instances put more transactions on the
same hot rows. This is the most useful finding in the project: adding instances does not help when the
bottleneck is row contention on one show. See `docs/benchmarks/SUMMARY.md` and `interview-qa.md`.

**Gaps.** No load balancer, no orchestrator, and no test of an instance crashing mid-transaction.

## 11. Cancellations and refunds

**Problem.** Customers cancel. Seats must come back, the refund must be issued exactly once, and
cancellation must follow a clear rule about when it is allowed.

**What we built.** Cancellation (`src/booking/bookings.service.ts`) locks payment → booking → seats,
then:

- Refuses a `CONFIRMED` booking inside the cutoff window (`CANCELLATION_CUTOFF_MINUTES`, default 120)
  with `409 CANCELLATION_WINDOW_CLOSED`.
- Returns seats to `AVAILABLE`, sets the booking `CANCELLED`, and queues a refund if the payment was captured.
- Cancelling twice is a no-op: one refund, one cancellation event.
- A stranger gets `404`, not `403`, so the API does not reveal which booking ids exist. A super admin may cancel any booking.

**Tests.** `cancellation.spec.ts` (5 tests): refund and seat restoration; cutoff refusal; 404 for other
customers and admin override; double cancel is a no-op; releasing an unpaid reservation with no refund.

## 12. Bot protection, rate limiting and waiting room

**Problem.** Scripts buy every seat, or try passwords at speed, or flood the API.

**What we built.**

- A global throttler (`ThrottlerGuard`), keyed by client IP, with a default of `RATE_LIMIT_PER_MINUTE`
  (600 in development).
- Stricter limits on auth: registration 10 per minute, login 20 per minute.
- Login returns the same generic `401` for an unknown email and a wrong password, and takes the same
  time in both cases (a dummy bcrypt hash is compared when the user does not exist).
- Body size limit (100 kB), helmet headers, and a CORS allowlist.
- Rate-limit tests (`rate-limit.spec.ts`): the 6th request in a minute returns `429 RATE_LIMITED`; health
  probes are exempt; login hits its limit with repeated wrong passwords.

**Gaps (important).**

- **Limits are per instance.** The throttler uses its in-memory store, so N instances allow roughly N times
  the budget. Redis-backed storage fixes this and is planned.
- **No bot detection** (no CAPTCHA, device signals or proof of work).
- **No waiting room.** A waiting room would queue customers during a spike and admit them in batches; it
  is the right fix for scenario 6 and is not built.

## 13. Discovery caching

**Problem.** Browsing movies and showtimes is far more frequent than booking. Serving every browse from
the primary database wastes capacity.

**What we built.** Indexes for the discovery queries: `Theatre(city)`, `Movie(title)`,
`Show(movieId, startsAt)`, and `ShowSeat(showId, status)`. Showtimes come from one raw SQL query that
counts available seats per show, including holds that have already lapsed. Dates are interpreted as India
Standard Time day ranges (`istDayRange`).

**Gaps.** No cache layer, so every browse hits the database. Not load-tested. Caching would use Redis
with short TTLs; the trade-off is that a cached showtime can be stale, which is acceptable for browsing
but never for the reservation itself, which always reads the primary.

## 14. Payment after hold expiry

**Problem.** A customer pays after their hold has expired. The seats may still be free, or someone else
may have bought them.

**What we built.**

- **Checkout** refuses with `410 HOLD_EXPIRED` for an expired reservation, so the customer is not charged
  for a booking the system has already decided to release.
- **Webhook (late payment):** if a captured payment arrives after expiry but the seats are still free or
  still ours, the booking is confirmed with `lateConfirmed = true` (a rescue, scenario 14a). If any seat was
  taken, the payment is refunded (scenario 14b).

**Tests.** `expiry.spec.ts`:

- _14a: payment after expiry is honoured when the seats are still free._
- _14b: payment after expiry is refunded when another customer has taken a seat._
- _a payment that lands before the sweeper runs, on a seat still ours, is confirmed as a normal payment._
- _an expired reservation cannot be paid for._

**Policy note.** Honouring a late payment favours the customer, and it costs nothing in inventory because
the rule checks the seats under lock. The policy is a product choice; the code makes it one place.

## 15. Zero-downtime deployment

**Problem.** Deploying must not drop bookings or fail the requests in flight.

**Status: not built.** What exists: `enableShutdownHooks()` so that Nest runs its shutdown sequence on
SIGTERM; the interval workers wait for in-flight ticks to finish before stopping; and the migration
command `prisma migrate deploy` is separate from app start.

**Planned.** Rolling deploys behind a load balancer, readiness gating, expand-then-contract migrations
(so old and new code run against the same schema), and a Kubernetes rollout with a pod disruption budget.
Each step needs cloud infrastructure, which requires approval before it is provisioned.
