# ADR-0005: Transactional outbox with leased, retried delivery

**Context.** A booking confirmation must trigger side effects: notifications, a refund call, analytics. If
the database commit succeeds but the side effect is lost, or the side effect happens for a commit that
rolled back, the system disagrees with itself.

**Decision.**

- Events are written to `OutboxEvent` **inside** the business transaction. Commit both, or neither.
- A relay claims a batch with a 30-second lease (`FOR UPDATE SKIP LOCKED`), dispatches each event, and marks
  it `PUBLISHED`. A failure schedules a retry with exponential backoff and jitter, capped at 60 s.
- After `OUTBOX_MAX_ATTEMPTS` (default 8) the event becomes `DEAD` and stays visible in `/admin/outbox`.
- Delivery is **at least once**, so each consumer must be idempotent.

**Alternatives rejected.**

- _Publish to a broker after commit._ A crash between commit and publish loses the event.
- _Publish before commit._ A rollback leaves an event for something that never happened.
- _Change data capture (Debezium)._ The right answer at scale; more infrastructure than the current stage needs.
  The outbox table is the same design, so moving to CDC later is a relay change.

**Consequences.**

- Dispatch is currently in-process. Notification and analytics consumers are log stand-ins. RabbitMQ is the
  planned transport (Phase 3).
- The refund consumer is idempotent: the provider refund key is the payment id.
- The DEAD path is not yet covered by an end-to-end test (see `progress.md`).
