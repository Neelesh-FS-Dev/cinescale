# ADR-0004: Idempotency keys stored in PostgreSQL

**Context.** Clients retry requests. A retry must not create a second booking, and a reused key with a
different body must not silently do something else.

**Decision.** `IdempotencyKey(userId, key)` has a unique index. The first step of the request
transaction is an insert with `ON CONFLICT DO NOTHING` (Prisma `createMany` with `skipDuplicates`):

- inserted → run the work, store the response in the same transaction;
- conflict → compare the stored request hash (422 `IDEMPOTENCY_KEY_REUSED` if different), replay the stored
  response with `Idempotent-Replayed: true`, or 409 if the first attempt is still in progress.

Failed attempts roll the key back with the rest of the transaction, so the client may retry.

**Alternatives rejected.**

- _Redis `SETNX` with TTL._ Fast, but the key and the booking live in different systems. A crash between
  them leaves a key with no booking (or a booking with no key). One transaction removes that gap.
- _Check-then-insert in application code._ Races under concurrency; this is the bug the unique index prevents.

**Consequences.**

- Keys never expire in this version, so the table grows. A retention job is needed before production; it is
  in the roadmap.
- The request hash uses canonical JSON (sorted keys), so reordered fields are recognised as a retry.
