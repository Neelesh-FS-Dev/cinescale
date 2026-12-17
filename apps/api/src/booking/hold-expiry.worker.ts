import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';

import { type AppConfig, APP_CONFIG } from '../config/config';
import { IntervalWorker } from '../common/interval-worker';
import { BookingsService } from './bookings.service';

/** Periodically frees seats whose hold has lapsed. Correctness does not depend on it running. */
@Injectable()
export class HoldExpiryWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('HoldExpiryWorker');
  private worker: IntervalWorker | undefined;

  constructor(
    private readonly bookings: BookingsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    if (!this.config.WORKERS_ENABLED) return;
    this.worker = new IntervalWorker(
      'hold-expiry',
      this.config.HOLD_SWEEP_INTERVAL_MS,
      async () => {
        const expired = await this.bookings.sweepExpiredHolds();
        if (expired > 0) this.logger.log(`expired ${expired} reservation(s)`);
      },
    );
    this.worker.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.stop();
  }
}
