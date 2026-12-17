# ADR-0002: PostgreSQL row locks decide seat ownership

**Context.** Seat inventory is the one thing that must never be double-booked. Candidate tools:
PostgreSQL row locks, Redis `SET NX` locks, or Redis with a Lua script.

**Decision.** Seat ownership is decided by `SELECT … FOR UPDATE` on `ShowSeat` rows, in the same transaction
that creates the booking. Redis is not in this path and is never the source of truth.

**Alternatives rejected.**

- _Redis `SET NX` with a TTL._ A lock can expire while its holder is still working, and a second writer can
  then proceed. Fencing tokens fix that, but they must still be checked at the database, so the database
  becomes the authority anyway. Redis would add a second system that can disagree with the first.
- _Optimistic concurrency with a version column._ Correct, but a hot seat turns into a retry storm: every
  loser retries, and the retries contend again.
- _`SERIALIZABLE` isolation._ Correct, but every transaction in the system must then handle serialization
  failures. Explicit locks confine the contention to the seats being fought over.

**Consequences.**

- Correctness does not depend on Redis, so a Redis outage cannot double-book (scenario 8).
- The cost is throughput on one hot show: all reservations for a show queue on its seat rows. Measured in
  `benchmarks.md`: adding instances did not raise throughput for one show.
- A `CHECK` constraint makes the seat states self-consistent even if the application has a bug (ADR-0008
  covers how migrations carry it).
