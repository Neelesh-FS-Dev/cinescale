# Architecture decision records

| ADR                                                        | Decision                                                          | Status   |
| ---------------------------------------------------------- | ----------------------------------------------------------------- | -------- |
| [0001](0001-modular-monolith.md)                           | Modular monolith, one deployable, one database                    | Accepted |
| [0002](0002-postgres-row-locks-as-inventory-truth.md)      | PostgreSQL row locks, not Redis locks, decide seat ownership      | Accepted |
| [0003](0003-lock-order-and-skip-locked.md)                 | Fixed lock order; `SKIP LOCKED` for background workers            | Accepted |
| [0004](0004-idempotency-keys-in-database.md)               | Idempotency keys stored in PostgreSQL with a unique index         | Accepted |
| [0005](0005-transactional-outbox.md)                       | Transactional outbox with leased, retried delivery                | Accepted |
| [0006](0006-holds-lazy-reclaim-and-late-payment-policy.md) | Holds reclaimed lazily plus by a sweeper; late-payment rescue     | Accepted |
| [0007](0007-utc-and-database-clock.md)                     | UTC sessions and the database clock for every time decision       | Accepted |
| [0008](0008-tooling-prisma-vitest-swc.md)                  | Prisma 7 with `prisma-client-js`; Vitest with SWC; TypeScript 5.9 | Accepted |

Format: context, decision, alternatives rejected, consequences. An ADR is changed by writing a new one
that supersedes it, not by editing history.
