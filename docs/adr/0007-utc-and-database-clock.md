# ADR-0007: UTC sessions and the database clock for time decisions

**Context.** Hold expiry, cutoffs and show start times are compared against "now". Several app instances may
run on machines with different clocks and time zones.

**Decision.**

- Every time decision uses the database's clock (`extract(epoch from now())`), read inside the transaction.
- Every pooled Prisma connection sets `timezone=UTC` (`createPgAdapter`), and the process pins `TZ=UTC`.
- Money and times are stored as `timestamptz`, and money as integer paise.
- Business dates (show days) are interpreted in IST explicitly (`istDayRange`).

**Why it matters.** This decision was learned the hard way: a session in an India time zone stored times
5.5 hours off, so holds expired early or late. A regression test checks that a hold lasts exactly its TTL and
that the database and application clocks agree within a second (`clock.spec.ts`). See `architecture.md` section 9.

**Alternatives rejected.**

- _The application clock._ Instances can disagree by seconds, and a hold could appear live on one instance
  and expired on another.
- _`timestamp` without a zone._ Silently drops the offset; that is exactly the failure above.

**Consequences.** A time-zone change in the database server cannot shift expiries, because sessions are pinned.
