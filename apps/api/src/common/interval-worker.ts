import { Logger } from '@nestjs/common';

/**
 * Runs `task` on a fixed interval. Ticks never overlap: if a run is still in progress when the
 * next tick fires, that tick is skipped. `stop()` waits for the in-flight run to finish.
 */
export class IntervalWorker {
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;
  private readonly logger: Logger;

  constructor(
    readonly name: string,
    private readonly intervalMs: number,
    private readonly task: () => Promise<unknown>,
  ) {
    this.logger = new Logger(`worker:${name}`);
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.intervalMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.inFlight;
  }

  /** Runs one iteration immediately (used by tests and by the interval). */
  async tick(): Promise<void> {
    if (this.inFlight) return;
    this.inFlight = this.task()
      .then(() => undefined)
      .catch((error: unknown) => {
        this.logger.error(
          `iteration failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      })
      .finally(() => {
        this.inFlight = undefined;
      });
    await this.inFlight;
  }
}
