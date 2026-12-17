# Load test method and findings

The results table is generated from the raw k6 output: see [benchmarks/SUMMARY.md](benchmarks/SUMMARY.md).
This document explains what was measured, how, what the numbers mean, and what they do not prove.

## 1. What was measured

Two scenarios, both against `POST /shows/:id/holds` (the reservation endpoint, the hardest one):

- **Contested seat.** Each virtual customer requests the same single seat once. Correct behaviour: one
  customer gets it, everyone else is refused.
- **Ticket rush.** Customers request random pairs of seats from a 120-seat show, many times. Correct
  behaviour: no seat is ever double-claimed, and the seats are fully accounted for at the end.

Every run also checks **invariants directly in the database** (`load-tests/verify.mjs`), after the load
stops, and fails the run if any are broken:

1. No seat is claimed by two live bookings (double claim).
2. No seat is owned by a booking that is no longer live (cancelled, expired or failed).
3. Every seat in a live booking is owned by inventory for that booking.

A latency number without these checks would be meaningless, because a fast system that double-books is
broken. The invariant result is recorded beside each run as `*.invariants.json`.

## 2. Environment and its limits

| Item           | Value                                                                               |
| -------------- | ----------------------------------------------------------------------------------- |
| Machine        | One Apple-silicon Mac, 10 cores                                                     |
| API            | `node dist/main.js` (production build), one process per instance                    |
| Database       | PostgreSQL 16, local, pool size 20 unless stated                                    |
| Load generator | k6 v2.4.0, constant arrival rate, on the same machine                               |
| Kernel         | macOS listen backlog `somaxconn=128`                                                |
| Rate limit     | Raised to 10,000,000 per minute so the limiter does not hide the database behaviour |
| Hold TTL       | 480 seconds                                                                         |

**These numbers are a local baseline, not a capacity claim.** The client, the API and the database
compete for the same 10 cores, and the macOS backlog caps simultaneous connections. The results are useful
for _relative_ comparisons (one instance vs two; pool 20 vs 50) and for _correctness under contention_.
They must not be quoted as production throughput.

## 3. Results

Read [SUMMARY.md](benchmarks/SUMMARY.md) for the table. The findings:

**Correctness held in every checked run.** Seven of the eight runs have a recorded invariant check, and all
seven report zero double claims and pass every invariant. The eighth (the unpaced start, below) has no
invariant record, because it was superseded by the paced runs before the checker was run against it. This is the
result that matters most: contention was real (hundreds of requests per seat), and the checked runs never sold a
seat twice.

**Contested seat, paced.** At 200 requests per second, one customer was granted the seat and 1,000 were
refused. p50 2.7 ms, p95 4.1 ms, p99 33 ms.

**Contested seat, burst.** The same 1,000 customers in one second: p50 1.1 ms, p95 3.0 ms. The median is
lower than in the paced run. The cause was not investigated.

**Unpaced start of 1,000 virtual users.** 77 connections were reset by the operating system before they
reached the API. This is a client-side limit (the listen backlog of 128), not an application error, and no
request reached Node. It is reported in the table as "lost before server" so it is not hidden. The paced runs
replace it as the basis for the findings.

**Ticket rush, moderate rate.** At 400 rps (2,000 attempts) and 1,000 rps (5,000 attempts), latency stayed
low: p95 3.0 ms and 3.5 ms, with zero 5xx responses.

**Ticket rush, at saturation.** At an offered 2,000 rps (10,000 attempts), the system achieved about 1,880
rps. p95 rose to about 344 ms and p99 to about 352 ms. There were **no 5xx responses**; the latency is queueing.
The k6 client dropped about 449 iterations because it reached its virtual-user cap.

## 4. Experiments that changed the conclusion

Three hypotheses were tested at the same offered rate (2,000 rps), because the first explanation was not
the right one.

| Hypothesis                       | Change                                   | Result                                                        | Conclusion                                    |
| -------------------------------- | ---------------------------------------- | ------------------------------------------------------------- | --------------------------------------------- |
| The connection pool is too small | Pool 20 → 50                             | Throughput unchanged (~1,878 rps); p95 352 ms                 | **Rejected.** The pool is not the bottleneck. |
| More capacity helps              | Two API instances, same database         | Throughput fell to ~1,377 rps; p95 1,804 ms                   | **Rejected.** Adding instances made it worse. |
| Lock waits explain the drop      | Sampled Postgres wait events during load | `Lock:transactionid` waits seen, alongside CPU-bound backends | **Supported**, with a small sample.           |

The two-instance result is the most important one in the project. Both instances were correct (no double
claims), but they sent more transactions to the same rows at the same time, so the queue lengthened. Horizontal
scaling does not help when one show is the hot spot. The remedies are to keep the queue short by admitting a
bounded number of customers per show (a waiting room), to shorten the time each transaction holds its locks,
and to shard by show when one primary cannot keep up.

The wait sampling used only ten snapshots at half-second intervals. It points at the cause but does not measure
how much of the time is spent waiting. A longer capture would be needed to size it.

## 5. What is not proven

- **100,000 users was not attempted.** The laptop cannot generate that load and run the database at the same
  time. Any claim about it would be fabricated, so none is made.
- **No cloud or separate hardware was used.** Running in the cloud would provision paid resources, which
  needs approval first.
- **The "1,000 users" figure is 1,000 customers and 1,000 requests, not 1,000 concurrent sessions.** Each
  virtual customer made one or a few requests. Real sessions also browse and wait, which this test does not model.
- **No failure injection under load.** Database restarts, killed instances and network partitions were not
  run during a load test.
- **Single run each.** Each scenario ran once. Repeat runs would show variance, which is needed before quoting
  percentiles with confidence.

## 6. Reproducing a run

Start the API on the load-test database, on port 4100 (the k6 script's default):

```
cd apps/api && npm run build
DATABASE_URL=postgresql://<you>@localhost:5432/cinescale_loadtest \
JWT_SECRET=load-test-secret-that-is-long-enough-123 \
RATE_LIMIT_PER_MINUTE=10000000 PORT=4100 node dist/main.js
```

Then, from the repository root:

```
SCENARIO=contested RATE=200 DURATION=5s ./load-tests/run.sh contested-seat-1000-paced-200rps
SCENARIO=rush      RATE=2000 DURATION=5s ./load-tests/run.sh ticket-rush-10000-attempts-2000rps
```

Notes on reproducing:

- `run.sh` hard-codes the local database URL as the Homebrew default user. Change it for another machine.
- `run.sh` prepares fixtures (1,000 users, two shows) by truncating `cinescale_loadtest`. Never point it at a
  database you care about; it refuses databases that are not named for load testing.
- After a run, regenerate the table with `node load-tests/summarise.mjs`.
