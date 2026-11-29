/**
 * Polling with a deadline instead of fixed sleeps: the platform is eventually
 * consistent (NATS projections, outbox relays, detector ticks).
 */
import { config } from './config.js';

export interface EventuallyOptions {
  /** Deadline, ms (default E2E_WAIT_MS). */
  readonly timeoutMs?: number;
  /** Pause between attempts, ms. */
  readonly intervalMs?: number;
  /** What is awaited, for the failure message. */
  readonly what: string;
}

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Calls `probe` until it returns a value other than `undefined`, `null` or
 * `false` (or stops throwing), then returns that value. Fails with the last
 * error or result after the deadline.
 */
export async function eventually<T>(
  probe: () =>
    Promise<T | undefined | null | false> | T | undefined | null | false,
  options: EventuallyOptions,
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? config.waitMs;
  const intervalMs = options.intervalMs ?? 500;
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      const value = await probe();
      if (value !== undefined && value !== null && value !== false)
        return value;
      last = value;
    } catch (error) {
      last = error;
    }
    if (Date.now() >= deadline) {
      const detail =
        last instanceof Error
          ? last.message
          : JSON.stringify(last)?.slice(0, 800);
      throw new Error(
        `timed out after ${timeoutMs} ms waiting for ${options.what}: ${detail}`,
      );
    }
    await sleep(intervalMs);
  }
}
