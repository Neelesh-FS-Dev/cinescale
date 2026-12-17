# ADR-0001: Modular monolith

**Context.** The booking platform has seats, holds, payments, refunds and events that must agree with one
another. The invariants span several tables at once: a seat is held only by a live booking, and a booking
is confirmed only with a captured payment.

**Decision.** One NestJS application, split into feature modules (`auth`, `catalog`, `booking`, `payments`,
`outbox`, `sandbox`, `admin`, `health`) that share one PostgreSQL database.

**Alternatives rejected.**

- _Microservices from day one._ Each invariant would become a distributed transaction or a saga with
  compensations. That is far more code to get wrong, for no measured benefit yet.
- _A single file of routes._ Works, but makes the seams between modules invisible.

**Consequences.**

- A reservation is one database transaction. Atomicity comes from `COMMIT`, not from a protocol.
- Modules still talk through services, so a module can be extracted later if a measurement justifies it.
- The booking module writes seat rows directly. That coupling is accepted and documented in `architecture.md`.
- One database is the scaling limit. ADR-0002 explains why that is acceptable for seat inventory.
