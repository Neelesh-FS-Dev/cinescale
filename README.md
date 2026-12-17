# CineScale

Production-grade movie ticket booking platform (work in progress).

CineScale is a learning and engineering project: a ticket booking system built to show how seat
inventory, payments, idempotency, expiry and load behave under real contention. It is a modular monolith on
PostgreSQL today. The reasoning is in [docs/](docs/).

## Status

- Core booking, payments (sandbox), cancellations, expiry and events: built and tested.
- 15 engineering scenarios: 7 done, 5 partial, 3 not built. See [docs/scenarios.md](docs/scenarios.md).
- Customer web app (`apps/web`, Next.js): built. Browse, hold seats, pay in the sandbox, manage bookings.
- Theatre and admin portals, the engineering playground, Redis, RabbitMQ, WebSockets, observability and infrastructure: not built yet. See [docs/roadmap.md](docs/roadmap.md).

## Documentation

| Document                                                 | What it covers                                                                           |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| [docs/architecture.md](docs/architecture.md)             | How the system is built: modules, data, state machines, sequences, concurrency, failures |
| [docs/scenarios.md](docs/scenarios.md)                   | The 15 scenarios, their status, and the evidence for each                                |
| [docs/adr/](docs/adr/)                                   | Architecture decision records and their trade-offs                                       |
| [docs/benchmarks.md](docs/benchmarks.md)                 | Load-test method, findings and limits                                                    |
| [docs/benchmarks/SUMMARY.md](docs/benchmarks/SUMMARY.md) | Generated results table from the raw k6 output                                           |
| [docs/test-catalogue.md](docs/test-catalogue.md)         | Every automated test, by name                                                            |
| [docs/interview-qa.md](docs/interview-qa.md)             | Interview questions and answers about the design                                         |
| [docs/progress.md](docs/progress.md)                     | Status tracker and open items                                                            |

## Running locally

Prerequisites: Node.js (see `.nvmrc`; tested on Node 26), PostgreSQL 16. Redis is not needed yet.

```bash
npm install
cp apps/api/.env.example apps/api/.env      # then set JWT_SECRET and PAYMENT_WEBHOOK_SECRET
createdb cinescale && createdb cinescale_test && createdb cinescale_loadtest

cd apps/api
npx prisma migrate deploy
npm run db:seed                              # idempotent; creates sample theatres, movies and shows
npm run dev                                  # API on http://localhost:4000/api/v1

cd ../web
npm run dev                                  # customer app on http://localhost:3100
```

The customer app calls the API, so its origin must be in the API's `ALLOWED_ORIGINS` (set in `apps/api/.env`, default `http://localhost:3100`). Port 3000 is often taken by other local apps, which is why the web app does not use it.

Seeded local logins (development only, change before any shared deployment):
`demo@cinescale.local` (customer), `manager@cinescale.local` (theatre manager),
`admin@cinescale.local` (super admin).

Tests and checks:

```bash
npm test --workspace apps/api                # 61 tests against cinescale_test
npm run typecheck
npm run lint
```

Load tests are described in [docs/benchmarks.md](docs/benchmarks.md).

## Secrets

Real secrets live in `apps/api/.env`, which is git-ignored. Do not commit it. The values in
`.env.example` are placeholders.
