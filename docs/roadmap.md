# Roadmap

Phases are ordered by what the measurements point to, not by how interesting each piece is. Each phase
ends with a measurement, and no phase is marked done without its tests.

## Phase 1 — Core booking correctness (done)

- Seat holds, atomic multi-seat reservation, fixed lock order, database CHECK constraints
- Idempotency keys, signed and deduplicated webhooks, sandbox payment gateway
- Refund and late-payment paths; cancellations with a cutoff
- Outbox with leased, retried delivery; circuit breaker around the gateway
- 61 automated tests against real PostgreSQL; laptop load runs with invariant checks

## Phase 2 — Shared state and the hot path (next)

- Redis for rate limits (shared across instances), seat-map cache and waiting-room tokens
- Waiting room: admit a bounded number of customers per show, the measured fix for hot-show contention
- Experiment: shorter reservation transactions (validate and price before the lock)
- Razorpay test-mode adapter, behind the same gateway interface
- Tests: Redis outage (scenario 8), Postgres outage and restart (scenario 9), the outbox DEAD path
- Idempotency-key retention job

**Exit criterion:** a repeated load run shows the two-instance throughput no longer below the one-instance
throughput, with invariants intact.

## Phase 3 — Events, realtime and observability

- RabbitMQ as the outbox transport, with notification and analytics consumers
- WebSocket seat updates with a periodic full-refresh fallback (scenario 7)
- OpenTelemetry traces, Prometheus metrics, Grafana dashboards
- Load runs that report the observability data alongside latency

## Phase 4 — Products

- Customer web app (Next.js): built in basic form (browse, pick seats, checkout, bookings). Next: live seat updates, tests, and token storage in httpOnly cookies
- Theatre portal: shows, pricing, bookings for their screens
- Super-admin portal: bookings, outbox health, refunds
- Engineering playground: reproduce each scenario from the UI, with live measured results

## Phase 5 — Packaging and delivery

- Docker images and docker-compose for local runs
- GitHub Actions CI: format, lint, typecheck, test, build, and a short load smoke test
- Kubernetes manifests and Helm chart; Terraform modules
- Zero-downtime rolling deploys (scenario 15), expand-then-contract migrations

**Approval gate:** provisioning any cloud resource needs the owner's approval first. Local Docker and
Kubernetes (for example kind) do not.

## Phase 6 — Scale experiments

- Repeat the load runs on separate hardware, with variance from repeated runs
- Attempt the 100,000-user target only on infrastructure that has been approved; report whatever is measured
