# Interview questions and answers

Written for: you, preparing to explain this project in a system-design or backend interview. Answers
point at the code, the tests and the measurements, so you can show evidence rather than assert.

---

## A. Walk me through the system

**Q: Give me the one-minute version.**
A booking platform with a NestJS modular monolith on PostgreSQL. The database's row locks decide who gets a
seat. A reservation (a "hold") is one transaction: lock the seats in a fixed order, re-check them, create the
booking, mark the seats held, write an outbox event and store the idempotency response, then commit. Payment
is a separate flow: the provider calls a signed, deduplicated webhook that confirms the booking in one
transaction, or refunds the money if the seats are gone. Background workers expire holds and deliver events.

**Q: Walk me through a seat reservation end to end.**
`POST /shows/:id/holds` with an `Idempotency-Key`. Inside one transaction: insert the key (a duplicate
blocks until the first commit, then replays); read the database clock; check the show has not started;
lock the requested seats `ORDER BY seatId FOR UPDATE`; reject with `409` and the blocked labels if any
seat is taken and not lapsed; insert the booking as `RESERVED` with `expiresAt`; insert `BookingSeat`
rows; set each `ShowSeat` to `HELD`; enqueue `booking.reserved`; store the response; commit. Code:
`src/booking/holds.service.ts`.

**Q: Why a modular monolith and not microservices?**
Because the invariants span bookings, seats, idempotency keys and payments, and one database transaction
enforces all of them at once. Microservices would turn each into a saga with compensations. ADR-0001.
The modules are separated so one can be extracted when a measurement justifies it.

**Q: What are the main data tables?**
`ShowSeat` (one row per seat per show; the inventory lock), `Booking`, `BookingSeat` (what was bought,
immutable), `Payment`, `IdempotencyKey`, `WebhookEvent`, `OutboxEvent`. See `architecture.md` section 3.

---

## B. Concurrency

**Q: How do you prevent double booking?**
The lock does the work. `SELECT … FOR UPDATE` on the seat rows makes concurrent reservations queue, and
availability is checked **after** the lock, not before. The other pieces are supporting. A unique index on
`(showId, seatId)` means a seat exists once per show, so there is only one lock to take. A `CHECK` constraint
stops a seat row from being stored in an inconsistent state, such as `HELD` with no owner. It does not stop two
bookings from claiming one seat, so it is not the defence. I checked this by removing the lock for one run: 32 of
300 customers were granted the same seat (`scenarios.md`, scenario 1). An
independent checker also counts double claims directly in the database after
every load run. The checker has reported zero in every run.

**Q: What happens when 1,000 people try to book the same seat at once?**
Exactly one succeeds. In the paced run (200 requests per second), 1 was granted and 1,000 were rejected with
`409`, with 0 double claims and p95 of 4.1 ms. See `benchmarks.md`.

**Q: Why not Redis locks (`SET NX`)?**
A Redis lock can expire while its holder is still working, and then a second writer proceeds. Fencing tokens
fix that, but the database still has to check them, so the database is the real authority and Redis would be a
second system that can disagree. The reservation path has no Redis dependency at all. ADR-0002.

**Q: Why not optimistic concurrency with a version column?**
It is correct, but on a hot seat every loser retries and the retries collide again. Pessimistic locks make the
queue explicit and bounded by the lock timeout.

**Q: What isolation level do you use, and why not `SERIALIZABLE`?**
`READ COMMITTED`, the PostgreSQL default, with explicit row locks. `SERIALIZABLE` would also prevent double
booking, but every transaction in the system would then need to retry on serialization failures. Explicit locks
limit contention to the seats that are actually contested.

**Q: How do you avoid deadlocks?**
Two rules. Seats are always locked in ascending id order. Across tables the order is payment → booking →
seats, and the webhook, cancellation and refund paths all follow it. The deadlock test runs two requests that
lock the same seats in opposite orders and checks that both complete. ADR-0003.

**Q: Your lock order is a convention. What stops someone breaking it?**
Nothing at the database level. It is enforced by code review and written down in ADR-0003, and that is the
main risk of the design. A static check or a lint rule would be the next step.

**Q: What happens when a hot show gets many more requests than it can serve?**
Requests queue on the row locks. Measured: a single instance stayed correct under 2,000 offered requests per
second (no 5xx, no double claims) but latency rose to about 344 ms at p95, because requests waited.

**Q: How do you handle a lock that is held too long?**
The transaction has a 10-second limit, and waiting for a connection has a 5-second limit. Lock timeouts,
deadlocks and serialization failures return `503 SERVICE_BUSY` with `Retry-After: 1`, which is the honest
answer: try again.

**Q: What is the seat map, and is it consistent with reservations?**
The seat map is a read. It can be a little stale, because the reservation transaction is what decides. A
customer who clicks on a seat that was just taken gets `409 SEATS_UNAVAILABLE`, with the labels of the seats
that are gone. The map is advisory; the lock is authoritative.

---

## C. Idempotency and retries

**Q: A client retries a request after a timeout. What happens?**
The same `Idempotency-Key` for the same user returns the stored response with `Idempotent-Replayed: true`,
and no second booking is created. If the first attempt is still running, the retry gets `409` and should
retry later. Tests: 20 identical concurrent retries produce exactly one booking.

**Q: The same key with a different body?**
`422 IDEMPOTENCY_KEY_REUSED`. Silently doing something else would be worse than refusing. The request hash is
computed over canonical JSON, so reordered fields still count as the same request.

**Q: Why store idempotency keys in PostgreSQL and not Redis?**
Because the key and the booking must commit together. With Redis, a crash between the two leaves a key with no
booking, or a booking with no key. ADR-0004.

**Q: What if the first attempt fails halfway?**
The whole transaction rolls back, including the key, so the client can retry with the same key. A test injects a
failure at the commit point and then checks that the retry succeeds.

**Q: Do idempotency keys expire?**
Not yet. The table grows without bound, and a retention job is on the roadmap before production.

---

## D. Payments

**Q: How does a payment confirm a booking?**
The provider calls `POST /webhooks/payments` with a signature over the raw body. The API checks the HMAC-SHA256
in constant time, validates the payload, and inserts the provider event id into `WebhookEvent`, so a repeat is
recognised. Then, in one transaction, it locks the payment, the booking and the seats, and confirms the booking
if the seats are still ours. Code: `src/payments/webhook.service.ts`.

**Q: What if the same webhook arrives ten times at once?**
The first insert of the event id wins. Nine return `duplicate`. The booking is confirmed once. Test: _ten
identical webhook deliveries confirm the booking exactly once._

**Q: The customer paid, but the seats are gone. What happens?**
The booking becomes `FAILED` with a reason, the payment moves `CAPTURED → REFUND_PENDING`, and a
`payment.refund_requested` event is queued. The outbox relay calls the provider's refund with the payment id as
the idempotency key, so a retry cannot refund twice. The money is returned, and the customer is not charged for
seats they do not have.

**Q: What if the captured amount does not match the order?**
It is refunded. The webhook is not trusted to match the order. Test: _refunds when the amount captured does not match._

**Q: What if a payment arrives after the hold expired?**
If every seat is still free or still ours, the booking is confirmed as a late rescue (`lateConfirmed = true`). If
any seat has been taken, the payment is refunded. Checkout itself refuses an expired hold with `410 HOLD_EXPIRED`,
so the customer is not charged for a reservation the system has already released. ADR-0006.

**Q: Why is the refund outside the database transaction?**
Because it calls an external system that can be slow or down. Holding database locks while waiting for it would
block seats for everyone. The decision is committed first; the outbox does the call and retries it.

**Q: What does the circuit breaker do?**
It wraps gateway calls. After 5 failures it opens for 10 seconds and fails fast with `503
PAYMENT_PROVIDER_UNAVAILABLE`, so a dead provider does not tie up requests. Reservations are not affected.
Honest limit: the breaker state is per process, so each instance learns about an outage separately.

**Q: How do you verify webhooks from a real provider?**
The sandbox uses a shared HMAC secret. A real provider such as Razorpay uses its own scheme; the verification
lives behind a small interface, so the switch is an adapter change. That adapter has not been built yet.

---

## E. Time and expiry

**Q: How does a hold expire?**
Two mechanisms. Correctness: a hold whose `heldUntil` is in the past is treated as free by the next reservation,
under the same row lock, so expiry does not wait for a worker. Tidiness: a sweeper sets expired bookings to
`EXPIRED` and frees their seats, using `FOR UPDATE SKIP LOCKED` so several instances can run it without waiting.
Test: _the sweeper expires reservations exactly once even when several sweeps run at once._

**Q: Whose clock decides expiry?**
The database's. Instances can have clocks that disagree, but every decision reads `now()` from PostgreSQL inside
the transaction. ADR-0007.

**Q: Tell me about the timezone bug.**
Expiries were off by 5.5 hours. The development machine runs in India Standard Time, and sessions without a UTC
pin stored times shifted by that offset. The fix pins every session to UTC, pins the process to UTC, and reads the
database clock as epoch seconds. A regression test checks a hold lasts exactly its TTL. It is the best example of
why "it works on my machine" is not a test. `architecture.md` section 9.

---

## F. Reliability and failure

**Q: What happens if the app crashes mid-reservation?**
The transaction never commits, so nothing is held. The client retries with the same key.

**Q: What happens if the database fails during commit?**
Nothing partial remains, because the commit is atomic. The response is `500 INTERNAL` with no internals leaked.
Test: _rolls back the whole reservation when the database fails mid-transaction._ The test injects the
failure in the outbox write, just before commit.

**Q: What happens to events if the relay crashes?**
Events are claimed with a 30-second lease. If the worker dies, the lease expires and another worker picks them up.
Delivery is at least once, so consumers must be idempotent. After 8 failed attempts an event becomes `DEAD` and
shows in `/admin/outbox`.

**Q: What have you not tested in the failure area?**
The `DEAD` path has no end-to-end test. There is no test with a real database outage or failover; the rollback
test injects a failure instead. Redis-related failure is not testable yet, because nothing uses Redis.

**Q: How do readiness and liveness differ here?**
`/health` is liveness: the process is up. `/health/ready` runs `SELECT 1`: the load balancer should stop sending
traffic when the database is unreachable.

**Q: How does shutdown work?**
`enableShutdownHooks()` runs Nest's shutdown sequence on SIGTERM. Interval workers finish their current tick
before stopping. Rolling deploys are not built yet.

---

## G. Scale and load

**Q: What did you measure for 1,000 users?**
Three runs, each on one laptop with the API, PostgreSQL and k6 on the same machine:

- 1,000 customers race for one seat, paced at 200 per second: 1 granted, 1,000 rejected, 0 double claims, p95 4.1 ms.
  (k6 recorded 1,001 iterations for this run, one more than the 1,000 intended. The counts still account for every request.)
- The same 1,000 in a one-second burst: 1 granted, 1,000 rejected, 0 double claims, p95 3.0 ms.
- An unpaced start of 1,000 virtual users: 77 connections were reset before reaching the API, because macOS caps the
  listen backlog at 128. That run is reported, and the paced runs replace it.

**Q: What is the bottleneck?**
Under load the single Node process is saturated (around 100–120% of one core), and the hot seat rows queue
transactions. Raising the connection pool from 20 to 50 did not change throughput, which disproved the first
hypothesis. Postgres wait sampling showed lock waits on transaction ids.

**Q: Why did adding a second instance make it slower?**
More instances put more transactions on the same hot rows, so more of them queue. Throughput fell from about 1,880
to about 1,380 requests per second, and p95 rose from 344 ms to 1,804 ms. Correctness held: no double claims, no
5xx. The lesson is that horizontal scaling does not help when one show is the hot spot. The remedies are admission
control, shorter transactions, and a waiting room.

**Q: How would you reach 100,000 users?**
I have not measured 100,000, and I should not claim it. The plan that the measurements point to: a waiting room
that admits a bounded number of customers per show, so the lock queue stays short; shorter transactions, with
prices and validation done before the lock; Redis for distributed rate limits and the waiting room; read replicas
or a cache for browsing; and per-show sharding if one show's traffic still exceeds one primary. Each step needs its
own measurement before and after.

**Q: Why are the load numbers so low for a "production" claim?**
They are a single-laptop baseline, with client, server and database sharing 10 cores. They show behaviour under
contention and that invariants hold, not production capacity. Separate hardware is needed for that claim.

**Q: How do you know the numbers are not made up?**
Every number in the benchmark summary is generated from the saved k6 output and invariant reports by
`load-tests/summarise.mjs`. The invariant checker reads the database directly. The raw JSON is in
`docs/benchmarks/results/`.

---

## H. Security

**Q: How do passwords and tokens work?**
Passwords use bcrypt at cost 10. Login returns the same `401` for an unknown email and a wrong password, and the
dummy hash keeps the timing the same. JWTs are HS256; the secret must be at least 32 characters, or the server
refuses to start. Roles are `CUSTOMER`, `THEATRE_MANAGER` and `SUPER_ADMIN`, enforced by a guard.

**Q: Can one customer see another customer's booking?**
No. A booking that belongs to someone else returns `404`, not `403`, so the API does not reveal which ids exist.
Super admins are the one exception. Test: _hides other customers' bookings (404, not 403) but lets a super admin
cancel._

**Q: What about brute force and scraping?**
Per-client throttling (600 requests per minute by default), login limited to 20 per minute and registration to 10,
and body size capped at 100 kB. Honest limit: the throttler's store is in-process, so the real limit is N times the
budget across N instances. Redis is the fix.

**Q: What about webhooks?**
The signature covers the raw body bytes, and comparison is constant-time. A forged or altered body returns `401`
and changes nothing. Tests cover a single changed byte, a missing signature, and a wrong secret.

**Q: What is not secured yet?**
No CAPTCHA or bot detection. The sandbox payment endpoint is disabled in production. There is no key rotation
mechanism, and the dev secrets in `.env.example` are placeholders.

---

## I. Testing

**Q: How is the test suite organised?**
61 tests across 10 files. Unit tests (27) cover state machines, the circuit breaker, signatures, hashing, config
and money formatting. Integration tests (34) run against a real PostgreSQL database and start real API instances
over HTTP. `docs/test-catalogue.md` lists every test by name.

**Q: Why run concurrency tests against real PostgreSQL and not a mock?**
A mock cannot reproduce row locks, deadlocks or a unique index blocking a second insert. Those behaviours are the
thing being tested.

**Q: Why do the tests use two instances?**
To show that correctness does not depend on being one process. Two instances share no memory, so anything they
agree on must live in the database.

**Q: How do you stop tests from wiping a real database?**
Test helpers refuse any database URL whose name does not end in `_test`, and the global setup runs migrations
against that database only.

**Q: What is not tested?**
The `DEAD` outbox path end to end, database outages and failover, auth and catalogue validation edge cases, the
database-level `CHECK` constraints by direct SQL, and anything involving Redis, RabbitMQ or WebSockets, which do not
exist yet.

---

## J. Trade-offs and what I would change

**Q: What is the biggest design risk?**
The lock order across tables is a convention, not a constraint. A future path that locks in another order would
reintroduce deadlocks, and only a test would catch it.

**Q: What would you do differently?**
Start the waiting room and the Redis-backed rate limiter earlier, since the measurements point straight at them.
Write the outbox `DEAD` path test first. Add a retention job for idempotency keys before anything else reaches production.

**Q: Why Prisma?**
Typed queries, and a migration history that is easy to read. The cost: the `CHECK` constraints and the lock queries are
hand-written SQL, and the generator had to be chosen carefully because of the module system (ADR-0008).

**Q: Why NestJS?**
Dependency injection, modules and guards that match this design. The cost: dependency injection needs decorator
metadata, so the build and test tools have to emit it. That is why the tests use SWC and development uses `tsc`.

**Q: Why a single laptop for load tests?**
It was the only hardware available. The results are reported as a local baseline. Repeating them on separate
hardware is the first step before any capacity claim.

---

## K. Honest status

**Q: What is done and what is not?**
Seven of the 15 scenarios are done with tests, five are partial, three are not built. `scenarios.md` gives the
details. The web apps (customer, theatre, admin, playground), Redis, RabbitMQ, WebSockets, observability,
Docker, Kubernetes, Terraform and CI are not built yet. `roadmap.md` has the phases.
