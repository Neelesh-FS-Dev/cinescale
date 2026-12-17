# ADR-0003: Fixed lock order; `SKIP LOCKED` for background workers

**Context.** Many transactions lock several rows. Two transactions that lock the same rows in opposite
orders can deadlock.

**Decision.**

1. Seats are always locked in ascending `seatId` order (`lockShowSeats`, `ORDER BY seatId FOR UPDATE`).
2. Across tables the order is **payment → booking → seats**. Webhook, cancellation and refund paths follow it.
3. Background workers (the hold sweeper and the outbox relay) claim work with `FOR UPDATE SKIP LOCKED`, so
   several instances process different rows and none waits.

**Alternatives rejected.**

- _Let PostgreSQL detect deadlocks and retry._ Detection works, but each deadlock costs a rollback and a
  visible failure. Ordering prevents them in the first place. Deadlock retries are still mapped to
  `503 SERVICE_BUSY` as a backstop.
- _Advisory locks._ Work, but they are invisible in the schema and easy to forget.

**Consequences.**

- Test `seat-reservation.spec.ts` (_never deadlocks when requests lock the same seats in opposite orders_)
  checks the seat-level rule.
- The table-level order is a convention enforced by code review and documented here; it is not checked by
  the database. Adding a new path that locks in another order would break it silently. This is the main
  risk of this decision.
