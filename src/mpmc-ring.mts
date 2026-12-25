/**
 * @file src/mpmc-ring.mts
 * @description Zero-Copy Multi-Producer Multi-Consumer (MPMC) Turn-Sequenced Ring Buffer
 *
 * Adapted from stealify-lang/components/mpmc-ring/mpmc-ring.mts.
 * Implements fully concurrent, lock-free, cache-isolated multi-worker FIFO queue
 * based on Dmitry Vyukov's bounded MPMC queue algorithm adapted for SharedArrayBuffer.
 *
 * Invariants per slot i (8 bytes: int32 turn, uint32 offset):
 * - Slot writable when: turn == head_ticket
 * - Slot readable when: turn == tail_ticket + 1
 * - Slot recycle on read: turn = tail_ticket + capacity
 *
 * Memory Layout (64-byte hardware cache-line isolated):
 * Offset 0x00: [ Capacity (u32) ][ Mask (u32) ][ Pad to 64B ... ]  -> Line 0 (Static config)
 * Offset 0x40: [ Head Ticket (Atomic Int32)   ][ Pad to 64B ... ]  -> Line 1 (Producers CAS Target)
 * Offset 0x80: [ Tail Ticket (Atomic Int32)   ][ Pad to 64B ... ]  -> Line 2 (Consumers CAS Target)
 * Offset 0xC0: [ Array of 8-Byte Slots: (turn: int32, offset: u32) ] Line 3+ (Slot Array)
 */

import { AdaptiveBackoffJS } from "./backoff.mts";

export const MPMC_HEADER_CAPACITY_IDX = 0;  // 0x00
export const MPMC_HEADER_MASK_IDX     = 1;  // 0x04
export const MPMC_HEAD_LINE_IDX       = 16; // 0x40 (64-byte line 1)
export const MPMC_TAIL_LINE_IDX       = 32; // 0x80 (64-byte line 2)
export const MPMC_SLOTS_START_IDX     = 48; // 0xC0 (192 bytes / 4)

export class MpmcRingBufferJS {
  readonly sab: SharedArrayBuffer;
  readonly i32: Int32Array;
  readonly u32: Uint32Array;
  readonly capacity: number;
  readonly mask: number;

  /**
   * Calculate required SharedArrayBuffer byte size for an MPMC ring of given capacity.
   */
  static byteSizeFor(capacity: number): number {
    if ((capacity & (capacity - 1)) !== 0 || capacity < 2) {
      throw new Error(`MpmcRingBuffer: Capacity must be a power of two >= 2 (got ${capacity})`);
    }
    // 192 bytes header + (capacity * 8 bytes for turn + offset)
    return 192 + (capacity * 8);
  }

  /**
   * @param sab - Backing SharedArrayBuffer
   * @param capacity - Power-of-two capacity (e.g. 1024, 4096)
   * @param initialize - Set to true by the bootstrap worker
   */
  constructor(sab: SharedArrayBuffer, capacity: number = 1024, initialize: boolean = false) {
    if ((capacity & (capacity - 1)) !== 0 || capacity < 2) {
      throw new Error(`MpmcRingBuffer: Capacity must be a power of two >= 2 (got ${capacity})`);
    }

    const minRequired = MpmcRingBufferJS.byteSizeFor(capacity);
    if (sab.byteLength < minRequired) {
      throw new Error(`MpmcRingBuffer: Buffer too small (needed ${minRequired} bytes, got ${sab.byteLength})`);
    }

    this.sab = sab;
    this.i32 = new Int32Array(sab);
    this.u32 = new Uint32Array(sab);

    if (initialize) {
      this.u32[MPMC_HEADER_CAPACITY_IDX] = capacity;
      this.u32[MPMC_HEADER_MASK_IDX] = capacity - 1;
      Atomics.store(this.i32, MPMC_HEAD_LINE_IDX, 0);
      Atomics.store(this.i32, MPMC_TAIL_LINE_IDX, 0);

      // Initialize slot turns: slot i gets turn = i
      for (let i = 0; i < capacity; i++) {
        const slotIdx = MPMC_SLOTS_START_IDX + (i * 2);
        this.i32[slotIdx] = i; // turn
        this.u32[slotIdx + 1] = 0; // offset
      }
    }

    this.capacity = this.u32[MPMC_HEADER_CAPACITY_IDX];
    this.mask = this.u32[MPMC_HEADER_MASK_IDX];
  }

  /**
   * Multi-Producer Push: Thread-safe across multiple concurrent workers.
   * @param offset - 32-bit arena offset
   * @returns true on success, false if full
   */
  tryPush(offset: number): boolean {
    const backoff = new AdaptiveBackoffJS(8, 16);
    while (true) {
      const head = Atomics.load(this.i32, MPMC_HEAD_LINE_IDX);
      const slotIndex = MPMC_SLOTS_START_IDX + ((head & this.mask) * 2);
      const turn = Atomics.load(this.i32, slotIndex);

      const diff = (turn - head) | 0;

      if (diff === 0) {
        // Slot is open for writing at this turn; attempt to claim head ticket
        if (Atomics.compareExchange(this.i32, MPMC_HEAD_LINE_IDX, head, (head + 1) | 0) === head) {
          // Successfully acquired ticket: write payload
          this.u32[slotIndex + 1] = offset >>> 0;
          // Publish turn = head + 1 so consumers can read
          Atomics.store(this.i32, slotIndex, (head + 1) | 0);
          return true;
        }
        // CAS failed: another producer won the race; retry loop
      } else if (diff < 0) {
        // Buffer is full (slot turn belongs to a prior cycle not yet consumed)
        return false;
      } else {
        // Head was updated or slot is transitioning; spin briefly
        backoff.spin();
      }
    }
  }

  /**
   * Blocking push with adaptive futex backoff.
   */
  pushBlocking(offset: number, timeoutMs: number = Infinity): boolean {
    const backoff = new AdaptiveBackoffJS(16, 32);
    const startTime = Date.now();
    while (!this.tryPush(offset)) {
      if (timeoutMs !== Infinity && (Date.now() - startTime) >= timeoutMs) {
        return false;
      }
      backoff.spin();
    }
    return true;
  }

  /**
   * Multi-Consumer Pop: Thread-safe across multiple concurrent workers.
   * @returns 32-bit offset or null if empty
   */
  tryPop(): number | null {
    const backoff = new AdaptiveBackoffJS(8, 16);
    while (true) {
      const tail = Atomics.load(this.i32, MPMC_TAIL_LINE_IDX);
      const slotIndex = MPMC_SLOTS_START_IDX + ((tail & this.mask) * 2);
      const turn = Atomics.load(this.i32, slotIndex);

      const diff = (turn - ((tail + 1) | 0)) | 0;

      if (diff === 0) {
        // Slot contains valid data for this turn; attempt to claim tail ticket
        if (Atomics.compareExchange(this.i32, MPMC_TAIL_LINE_IDX, tail, (tail + 1) | 0) === tail) {
          // Acquired ticket: read payload
          const offset = this.u32[slotIndex + 1];
          // Recycle slot for next generational cycle: tail + capacity
          Atomics.store(this.i32, slotIndex, (tail + this.capacity) | 0);
          return offset;
        }
        // CAS failed: another consumer won the race; retry loop
      } else if (diff < 0) {
        // Buffer is empty (producer hasn't published turn == tail + 1 yet)
        return null;
      } else {
        // Tail was updated or producer is mid-write; spin briefly
        backoff.spin();
      }
    }
  }

  /**
   * Blocking pop with adaptive futex backoff.
   */
  popBlocking(timeoutMs: number = Infinity): number | null {
    const backoff = new AdaptiveBackoffJS(16, 32);
    const startTime = Date.now();
    while (true) {
      const val = this.tryPop();
      if (val !== null) return val;
      if (timeoutMs !== Infinity && (Date.now() - startTime) >= timeoutMs) {
        return null;
      }
      backoff.spin();
    }
  }

  /**
   * Approximate size of unread elements.
   */
  size(): number {
    const head = Atomics.load(this.i32, MPMC_HEAD_LINE_IDX);
    const tail = Atomics.load(this.i32, MPMC_TAIL_LINE_IDX);
    return Math.max(0, (head - tail) | 0);
  }

  isEmpty(): boolean {
    return this.size() === 0;
  }
}

export default MpmcRingBufferJS;
