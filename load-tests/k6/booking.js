// k6 load scenarios for seat reservation. Measures what the server does; the invariants are
// checked afterwards from the database by verify.mjs.
/* global __ENV, open */ // k6 runtime globals, not Node globals
//
//   SCENARIO=contested  1000 customers race for one seat, one attempt each
//   SCENARIO=rush       1000 customers, 2000 attempts over the whole 120-seat show
import http from 'k6/http';
import exec from 'k6/execution';
import { Counter, Trend } from 'k6/metrics';

const fixtures = JSON.parse(open('../.generated/fixtures.json'));
// BASE_URLS=a,b spreads requests round-robin across several backend instances.
const BASES = (__ENV.BASE_URLS || __ENV.BASE_URL || 'http://127.0.0.1:4100/api/v1').split(',');
const SCENARIO = __ENV.SCENARIO || 'contested';
const RUN = __ENV.RUN_ID || `${Date.now()}`;
const USERS = fixtures.users.length;

const granted = new Counter('holds_granted_201');
const rejected = new Counter('holds_rejected_409');
const busy = new Counter('holds_busy_503');
const unexpected = new Counter('holds_unexpected_status');
const holdLatency = new Trend('hold_latency_ms', true);

const RATE = Number(__ENV.RATE || (SCENARIO === 'rush' ? 400 : 200));
const DURATION = __ENV.DURATION || '5s';

// Arrivals are paced (constant-arrival-rate) because macOS caps the listen backlog at 128: a
// 1000-connection instantaneous burst overflows it. The rate is recorded with every result.
const scenarios = {
  contested: {
    executor: 'constant-arrival-rate',
    rate: RATE,
    timeUnit: '1s',
    duration: DURATION,
    preAllocatedVUs: 300,
    maxVUs: 1000,
    exec: 'contested',
  },
  rush: {
    executor: 'constant-arrival-rate',
    rate: RATE,
    timeUnit: '1s',
    duration: DURATION,
    preAllocatedVUs: 400,
    maxVUs: 1000,
    exec: 'rush',
  },
};

export const options = {
  scenarios: { [SCENARIO]: scenarios[SCENARIO] },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

function record(res) {
  holdLatency.add(res.timings.duration);
  if (res.status === 201) granted.add(1);
  else if (res.status === 409) rejected.add(1);
  else if (res.status === 503) busy.add(1);
  else unexpected.add(1, { status: String(res.status) });
}

function attempt(seatIds, tag) {
  const i = exec.scenario.iterationInTest;
  const user = fixtures.users[i % USERS];
  const res = http.post(
    `${BASES[i % BASES.length]}/shows/${tag.showId}/holds`,
    JSON.stringify({ seatIds }),
    {
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${user.token}`,
        'idempotency-key': `k6-${RUN}-${i}`,
      },
      tags: { scenario: SCENARIO },
    },
  );
  record(res);
}

export function contested() {
  attempt([fixtures.contested.seatId], { showId: fixtures.contested.showId });
}

export function rush() {
  const pool = fixtures.rush.seatIds;
  const a = Math.floor(Math.random() * pool.length);
  let b = Math.floor(Math.random() * pool.length);
  if (b === a) b = (a + 1) % pool.length;
  attempt([pool[a], pool[b]], { showId: fixtures.rush.showId });
}

export function handleSummary(data) {
  return { stdout: JSON.stringify(data.metrics, null, 2) + '\n' };
}
