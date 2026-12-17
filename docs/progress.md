# Progress tracker

Snapshot: 2026-12-17. Update this file whenever a scenario, a test or a benchmark changes.

## Quality gates (last run)

| Gate                                          | Result                                             |
| --------------------------------------------- | -------------------------------------------------- |
| TypeScript typecheck (`apps/api`)             | Pass                                               |
| ESLint (whole repo, `npm run lint`)           | Pass (exit 0)                                      |
| Prettier (whole repo, `npm run format:check`) | Pass                                               |
| Unit tests                                    | 27 / 27 pass (3 files)                             |
| Integration tests                             | 34 / 34 pass (7 files, real PostgreSQL)            |
| Load runs with invariant checks               | 7 checked runs pass; 1 superseded run has no check |

`npm run check` (format, lint, typecheck, 61 tests, build) exits 0 after the final edits.

## Scenarios

Seven done, five partial, three not built. Details and evidence: [scenarios.md](scenarios.md).

| #   | Scenario                                    | Status    |
| --- | ------------------------------------------- | --------- |
| 1   | Concurrent seat booking                     | Done      |
| 2   | Temporary holds with expiry                 | Done      |
| 3   | Atomic multi-seat booking                   | Done      |
| 4   | Payment succeeded, booking failed           | Done      |
| 5   | Duplicate webhooks and requests             | Done      |
| 6   | Traffic spikes                              | Partial   |
| 7   | Real-time seat availability                 | Not built |
| 8   | Redis failure and caching                   | Not built |
| 9   | Database failure                            | Partial   |
| 10  | Multi-instance concurrency                  | Partial   |
| 11  | Cancellations and refunds                   | Done      |
| 12  | Bot protection, rate limiting, waiting room | Partial   |
| 13  | Discovery caching                           | Partial   |
| 14  | Payment after hold expiry                   | Done      |
| 15  | Zero-downtime deployment                    | Not built |

## Components

| Component                                                                       | Status    | Notes                                                                   |
| ------------------------------------------------------------------------------- | --------- | ----------------------------------------------------------------------- |
| Shared contracts (`packages/contracts`)                                         | Built     | Zod schemas and error codes                                             |
| API: auth, catalogue, holds, bookings, payments, outbox, sandbox, admin, health | Built     | NestJS modular monolith                                                 |
| Database schema, migrations, CHECK constraints                                  | Built     | Three databases: dev, test, load                                        |
| Seed data                                                                       | Built     | 3 theatres, 5 movies, 84 shows; fixed dev logins                        |
| Customer web app (`apps/web`, Next.js)                                          | Built     | Browse, seat map and hold, sandbox payment, bookings; polling, not live |
| Theatre portal, super-admin portal, engineering playground                      | Not built | Phase 4                                                                 |
| Redis-backed rate limiting, cache, waiting room                                 | Not built | Phase 2                                                                 |
| RabbitMQ transport for outbox events                                            | Not built | Phase 3 (dispatch is in-process today)                                  |
| WebSocket seat updates                                                          | Not built | Phase 3                                                                 |
| Razorpay test-mode adapter                                                      | Not built | Phase 2; sandbox gateway is the only adapter                            |
| OpenTelemetry, Prometheus, Grafana                                              | Not built | Phase 3; request ids and logs only                                      |
| Docker images, docker-compose                                                   | Not built | Phase 5                                                                 |
| Kubernetes, Helm, Terraform                                                     | Not built | Phase 5; needs approval before any cloud resource                       |
| GitHub Actions CI                                                               | Not built | `.github/workflows` is empty                                            |
| Git history                                                                     | None      | Nothing is committed yet; the repository is all untracked files         |

## Known issues and open items

1. **pg driver warning.** The log shows "Calling client.query() when the client is already executing a
   query is deprecated" during test and load runs. The cause has not been found. It has not affected any
   result, but it should be explained before the code is shared.
2. **Outbox DEAD path is untested end to end.** Backoff bounds are unit-tested; a refund that fails eight
   times has no test.
3. **Rate limits are per instance** (in-memory store). Fixed by Redis storage in Phase 2.
4. **Idempotency keys never expire.** A retention job is needed before production.
5. **Circuit breaker state is per process.** Each instance learns about a provider outage separately.
6. **Lock order is a convention**, not enforced by the database (ADR-0003).
7. **Failure-mode gaps:** no database outage or failover test; error mapping for each Postgres code is
   implemented but not tested individually.
8. **Test gaps:** auth edge cases, catalogue validation, direct SQL tests of the CHECK constraints.
9. **503 log level:** done. Expected backpressure logs at `warn`; real 5xx still log as errors.
10. **Load runner hard-codes a local database URL**, and the k6 default targets port 4100.
11. **Load numbers are a single-laptop baseline.** 100,000 users was not attempted.
12. **Nothing committed.** Commit only when asked. Local secrets (`.env`) and generated load tokens
    (`load-tests/.generated/`) are git-ignored and must stay that way.

## Next actions

1. Keep `npm run check` green. It passes now; run it before any commit.
2. Write the DEAD-path test and a Postgres outage test (scenario 9).
3. Add a retention job for idempotency keys.
4. Plan Phase 2 (see [roadmap.md](roadmap.md)) and get approval before any paid infrastructure.
