/**
 * @file src/mpsc-ring.mts
 * @description Zero-Copy Multi-Producer Single-Consumer (MPSC) Turn-Sequenced Ring Buffer
 *
 * Adapted from stealify-lang/components/mpsc-ring/mpsc-ring.mts.
 * Implements wait-free consumer processing with multi-worker concurrent lock-free
 * producer ticketing over SharedArrayBuffer.
 *
 * Layout (64-byte aligned lines + 8-byte turn-sequenced cells):
 * Offset 0x00: [ Capacity (u32) ][ Mask (u32) ][ Pad to 64B ... ]  -> Line 0 (Static config)
 * Offset 0x40: [ Head Ticket (Atomic Int32)   ][ Pad to 64B ... ]  -> Line 1 (Producers CAS Target)
 * Offset 0x80: [ Tail Pointer (Atomic Int32) ][ Pad to 64B ... ]   -> Line 2 (Consumer Private Line)
 * Offset 0xC0: [ Array of 8-Byte Slots: (turn: int32, offset: u32) ] Line 3+ (Slot Array)
 */

import { AdaptiveBackoffJS } from "./backoff.mts";

export const MPSC_HEADER_CAPACITY_IDX = 0;  // 0x00
export const MPSC_HEADER_MASK_IDX     = 1;  // 0x04
export const MPSC_HEAD_LINE_IDX       = 16; // 0x40 (64-byte line 1)
export const MPSC_TAIL_LINE_IDX       = 32; // 0x80 (64-byte line 2)
export const MPSC_SLOTS_START_IDX     = 48; // 0xC0 (192 bytes / 4)

export class MpscRingBufferJS {
  readonly sab: SharedArrayBuffer;
  readonly i32: Int32Array;
  readonly u32: Uint32Array;
  readonly capacity: number;
  readonly mask: number;

  /**
   * Calculate required SharedArrayBuffer byte size for an MPSC ring of given capacity.
   */
  static byteSizeFor(capacity: number): number {
    if ((capacity & (capacity - 1)) !== 0 || capacity < 2) {
      throw new Error(`MpscRingBuffer: Capacity must be a power of two >= 2 (got ${capacity})`);
    }
    // 192 bytes header + (capacity * 8 bytes for turn+offset)
    return 192 + (capacity * 8);
  }

  /**
   * @param sab - Backing SharedArrayBuffer
   * @param capacity - Must be a power of two (e.g. 1024, 4096)
   * @param initialize - Pass true from the bootstrap worker
   */
  constructor(sab: SharedArrayBuffer, capacity: number = 1024, initialize: boolean = false) {
    if ((capacity & (capacity - 1)) !== 0 || capacity < 2) {
      throw new Error(`MpscRingBuffer: Capacity must be a power of two >= 2 (got ${capacity})`);
    }

    const minRequired = MpscRingBufferJS.byteSizeFor(capacity);
    if (sab.byteLength < minRequired) {
      throw new Error(`MpscRingBuffer: Buffer too small (needed ${minRequired} bytes, got ${sab.byteLength})`);
    }

    this.sab = sab;
    this.i32 = new Int32Array(sab);
    this.u32 = new Uint32Array(sab);

    if (initialize) {
      this.u32[MPSC_HEADER_CAPACITY_IDX] = capacity;
      this.u32[MPSC_HEADER_MASK_IDX] = capacity - 1;
      Atomics.store(this.i32, MPSC_HEAD_LINE_IDX, 0);
      Atomics.store(this.i32, MPSC_TAIL_LINE_IDX, 0);

      // Initialize slot turns: slot i gets turn = i
      for (let i = 0; i < capacity; i++) {
        const slotIdx = MPSC_SLOTS_START_IDX + (i * 2);
        this.i32[slotIdx] = i; // turn
        this.u32[slotIdx + 1] = 0; // offset
      }
    }

    this.capacity = this.u32[MPSC_HEADER_CAPACITY_IDX];
    this.mask = this.u32[MPSC_HEADER_MASK_IDX];
  }

  /**
   * Producer Push (Thread-safe across multiple concurrent workers).
   * @param offset - 32-bit arena offset
   * @returns true on success, false if full
   */
  tryPush(offset: number): boolean {
    const backoff = new AdaptiveBackoffJS(8, 16);
    while (true) {
      const head = Atomics.load(this.i32, MPSC_HEAD_LINE_IDX);
      const slotIndex = MPSC_SLOTS_START_IDX + ((head & this.mask) * 2);
      const turn = Atomics.load(this.i32, slotIndex);

      const diff = (turn - head) | 0;

      if (diff === 0) {
        // Slot is open for this exact turn; attempt to claim head ticket
        if (Atomics.compareExchange(this.i32, MPSC_HEAD_LINE_IDX, head, (head + 1) | 0) === head) {
          // Successfully claimed ticket. Write payload:
          this.u32[slotIndex + 1] = offset >>> 0;
          // Release publish: increment turn to head + 1 so consumer can read
          Atomics.store(this.i32, slotIndex, (head + 1) | 0);
          return true;
        }
        // CAS failed: another producer won the race; retry loop
      } else if (diff < 0) {
        // Buffer is full (turn belongs to a previous unread cycle)
        return false;
      } else {
        // Another producer already advanced head but hasn't finalized slot write yet. Spin briefly.
        backoff.spin();
      }
    }
  }

  /**
   * Blocking push with adaptive backoff.
   */
  pushBlocking(offset: number, timeoutMs: number = Infinity): boolean {
    const backoff = new AdaptiveBackoffJS();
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
   * Single Consumer Pop (Must be called by only ONE consumer isolate/thread).
   * @returns 32-bit offset or null if empty
   */
  tryPop(): number | null {
    const tail = Atomics.load(this.i32, MPSC_TAIL_LINE_IDX);
    const slotIndex = MPSC_SLOTS_START_IDX + ((tail & this.mask) * 2);
    const turn = Atomics.load(this.i32, slotIndex);

    const diff = (turn - ((tail + 1) | 0)) | 0;

    if (diff === 0) {
      // Producer has finalized writing and published turn == tail + 1
      const offset = this.u32[slotIndex + 1];

      // Reset slot turn for the NEXT cycle (tail + capacity)
      Atomics.store(this.i32, slotIndex, (tail + this.capacity) | 0);

      // Advance tail
      Atomics.store(this.i32, MPSC_TAIL_LINE_IDX, (tail + 1) | 0);
      return offset;
    }

    // Buffer empty or producer is mid-write
    return null;
  }

  /**
   * Blocking pop with adaptive backoff.
   */
  popBlocking(timeoutMs: number = Infinity): number | null {
    const backoff = new AdaptiveBackoffJS();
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
    const head = Atomics.load(this.i32, MPSC_HEAD_LINE_IDX);
    const tail = Atomics.load(this.i32, MPSC_TAIL_LINE_IDX);
    return Math.max(0, (head - tail) | 0);
  }
}

export default MpscRingBufferJS;
