import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { type AppConfig, APP_CONFIG } from '../config/config';
import { IntervalWorker } from '../common/interval-worker';
import { PrismaService } from '../prisma/prisma.service';
import { OutboxDispatcher } from './outbox.dispatcher';

/** How long a claimed event is leased to one relay before another may pick it up. */
const LEASE_SECONDS = 30;
const MAX_BACKOFF_MS = 60_000;

interface ClaimedEvent {
  id: string;
  aggregateId: string;
  type: string;
  payload: unknown;
  attempts: number;
}

/** Exponential backoff with jitter, capped, so retries from many instances spread out. */
export function retryDelayMs(attempt: number): number {
  const base = Math.min(MAX_BACKOFF_MS, 500 * 2 ** Math.max(0, attempt - 1));
  return Math.round(base * (0.5 + Math.random() / 2));
}

/**
 * Delivers outbox events at least once. Each batch is claimed with FOR UPDATE SKIP LOCKED and
 * leased for LEASE_SECONDS, so the transaction is short and a crashed relay's events are picked
 * up again. Failed deliveries back off; after OUTBOX_MAX_ATTEMPTS they are marked DEAD for an
 * operator to inspect.
 */
@Injectable()
export class OutboxRelay implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('OutboxRelay');
  private worker: IntervalWorker | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly dispatcher: OutboxDispatcher,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    if (!this.config.WORKERS_ENABLED) return;
    this.worker = new IntervalWorker('outbox', this.config.OUTBOX_POLL_INTERVAL_MS, () =>
      this.drain(),
    );
    this.worker.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.stop();
  }

  /** Claims and delivers one batch. Returns the number of events attempted. */
  async drain(batchSize = 50): Promise<number> {
    const claimed = await this.prisma.$queryRaw<ClaimedEvent[]>`
      UPDATE "OutboxEvent"
      SET attempts = attempts + 1,
          "nextAttemptAt" = now() + make_interval(secs => ${LEASE_SECONDS})
      WHERE id IN (
        SELECT id FROM "OutboxEvent"
        WHERE status = 'PENDING' AND "nextAttemptAt" <= now()
        ORDER BY "createdAt"
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, "aggregateId", type, payload, attempts`;

    for (const event of claimed) {
      try {
        await this.dispatcher.dispatch({
          id: event.id,
          aggregateId: event.aggregateId,
          type: event.type,
          payload: event.payload,
        });
        await this.prisma.outboxEvent.update({
          where: { id: event.id },
          data: { status: 'PUBLISHED', publishedAt: new Date(), lastError: null },
        });
      } catch (error) {
        await this.recordFailure(event, error);
      }
    }
    return claimed.length;
  }

  private async recordFailure(event: ClaimedEvent, error: unknown): Promise<void> {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    const exhausted = event.attempts >= this.config.OUTBOX_MAX_ATTEMPTS;
    if (exhausted) {
      this.logger.error(
        `outbox event ${event.id} (${event.type}) is dead after ${event.attempts} attempts: ${message}`,
      );
    }
    await this.prisma.outboxEvent.update({
      where: { id: event.id },
      data: exhausted
        ? { status: 'DEAD', lastError: message }
        : {
            status: 'PENDING',
            lastError: message,
            nextAttemptAt: new Date(Date.now() + retryDelayMs(event.attempts)),
          },
    });
  }
}
