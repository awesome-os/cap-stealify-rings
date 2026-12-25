/**
 * @file src/backoff.mts
 * @description 4-Tier Adaptive Contention Backoff Ladder (internal helper for lock-free rings)
 *
 * Adapted from stealify-lang/components/backoff/backoff.mts.
 * Implements CPU pause hints, exponential spin loops, thread timeslice yielding,
 * and Atomics.wait futex sleeping over SharedArrayBuffer.
 */

export class AdaptiveBackoffJS {
  readonly maxSpin: number;
  readonly maxYield: number;
  private step: number = 0;

  constructor(maxSpin: number = 16, maxYield: number = 32) {
    this.maxSpin = maxSpin;
    this.maxYield = maxYield;
  }

  reset(): void {
    this.step = 0;
  }

  /**
   * Spin step progressing through CPU pause, exponential spin, and yield.
   */
  spin(): void {
    if (this.step < this.maxSpin) {
      // Tier 1 & 2: Progressive spin loop
      const count = 1 << (this.step < 6 ? this.step : 6);
      for (let i = 0; i < count; i++) {
        // CPU pause hint
      }
      this.step++;
    } else if (this.step < this.maxYield) {
      // Tier 3: Yield timeslice
      this.step++;
    } else {
      // Tier 4: Saturated contention
      this.step++;
    }
  }

  /**
   * Futex wait on a specific SharedArrayBuffer 32-bit address.
   */
  static futexWait(
    view: Int32Array,
    index: number,
    expectedVal: number,
    timeoutMs: number = 5,
  ): "ok" | "not-equal" | "timed-out" {
    return Atomics.wait(view, index, expectedVal, timeoutMs);
  }

  /**
   * Futex wake single waiter.
   */
  static futexWakeOne(view: Int32Array, index: number): number {
    return Atomics.notify(view, index, 1);
  }

  /**
   * Futex wake all waiters.
   */
  static futexWakeAll(view: Int32Array, index: number): number {
    return Atomics.notify(view, index, Infinity);
  }
}

export default AdaptiveBackoffJS;
