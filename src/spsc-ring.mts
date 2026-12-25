/**
 * @file src/spsc-ring.mts
 * @description Zero-Copy Single-Producer Single-Consumer (SPSC) Lock-Free Ring Buffer
 *
 * Adapted from stealify-lang/components/spsc-ring/spsc-ring.mts.
 * Implements linear move semantics in SharedArrayBuffer with 64-byte hardware
 * cache line isolation between Producer and Consumer.
 *
 * Layout (64-byte aligned):
 * Offset 0x00: [ Capacity (u32) ][ Mask (u32) ][ Pad to 64B ... ]  -> Line 0 (Static config)
 * Offset 0x40: [ Head (Atomic Int32 Monotonic) ][ Pad to 64B ... ]  -> Line 1 (Producer Private Line)
 * Offset 0x80: [ Tail (Atomic Int32 Monotonic) ][ Pad to 64B ... ]  -> Line 2 (Consumer Private Line)
 * Offset 0xC0: [ Ring Slots (Array of uint32 offsets) ........... ]  -> Line 3+ (Data Array)
 */

import { AdaptiveBackoffJS } from "./backoff.mts";

export const SPSC_HEADER_CAPACITY_IDX = 0;  // Byte offset 0x00
export const SPSC_HEADER_MASK_IDX     = 1;  // Byte offset 0x04
export const SPSC_HEAD_LINE_IDX       = 16; // Byte offset 0x40 (64 bytes / 4)
export const SPSC_TAIL_LINE_IDX       = 32; // Byte offset 0x80 (128 bytes / 4)
export const SPSC_DATA_OFFSET_IDX     = 48; // Byte offset 0xC0 (192 bytes / 4)

export class SpscRingBufferJS {
  readonly sab: SharedArrayBuffer;
  readonly i32: Int32Array;
  readonly u32: Uint32Array;
  readonly capacity: number;
  readonly mask: number;

  // Local cached registers to prevent cross-cache-line bus invalidation
  private cachedTail: number = 0;
  private cachedHead: number = 0;

  /**
   * Calculate required SharedArrayBuffer byte size for an SPSC ring of given capacity.
   */
  static byteSizeFor(capacity: number): number {
    if ((capacity & (capacity - 1)) !== 0 || capacity < 2) {
      throw new Error(`SpscRingBuffer: Capacity must be a power of two >= 2 (got ${capacity})`);
    }
    // 192 bytes header + (capacity * 4 bytes)
    return 192 + (capacity * 4);
  }

  /**
   * @param sab - SharedArrayBuffer backing the ring buffer
   * @param capacity - Power-of-two slot count (e.g. 1024, 4096)
   * @param initialize - Pass true when bootstrap worker initializes the memory structure
   */
  constructor(sab: SharedArrayBuffer, capacity: number = 1024, initialize: boolean = false) {
    if ((capacity & (capacity - 1)) !== 0 || capacity < 2) {
      throw new Error(`SpscRingBuffer: Capacity must be a power of two >= 2 (got ${capacity})`);
    }

    const minRequired = SpscRingBufferJS.byteSizeFor(capacity);
    if (sab.byteLength < minRequired) {
      throw new Error(`SpscRingBuffer: Buffer too small (needed ${minRequired} bytes, got ${sab.byteLength})`);
    }

    this.sab = sab;
    this.i32 = new Int32Array(sab);
    this.u32 = new Uint32Array(sab);

    if (initialize) {
      this.u32[SPSC_HEADER_CAPACITY_IDX] = capacity;
      this.u32[SPSC_HEADER_MASK_IDX] = capacity - 1;
      Atomics.store(this.i32, SPSC_HEAD_LINE_IDX, 0);
      Atomics.store(this.i32, SPSC_TAIL_LINE_IDX, 0);
    }

    this.capacity = this.u32[SPSC_HEADER_CAPACITY_IDX];
    this.mask = this.u32[SPSC_HEADER_MASK_IDX];

    this.cachedTail = Atomics.load(this.i32, SPSC_TAIL_LINE_IDX);
    this.cachedHead = Atomics.load(this.i32, SPSC_HEAD_LINE_IDX);
  }

  /**
   * Push an offset into the ring buffer (Producer thread only).
   * @param offset - 32-bit arena byte offset or entity ID
   * @returns true if pushed, false if full
   */
  tryPush(offset: number): boolean {
    const head = Atomics.load(this.i32, SPSC_HEAD_LINE_IDX);

    // Check against local cached tail first to prevent hardware bus traffic
    if (((head - this.cachedTail) | 0) >= this.capacity) {
      this.cachedTail = Atomics.load(this.i32, SPSC_TAIL_LINE_IDX);
      if (((head - this.cachedTail) | 0) >= this.capacity) {
        return false; // Ring buffer full
      }
    }

    // Write payload into slot
    const slotIndex = SPSC_DATA_OFFSET_IDX + (head & this.mask);
    this.u32[slotIndex] = offset >>> 0;

    // Release fence: advance head
    Atomics.store(this.i32, SPSC_HEAD_LINE_IDX, (head + 1) | 0);
    return true;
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
   * Pop an offset from the ring buffer (Consumer thread only).
   * @returns 32-bit offset if available, null if empty
   */
  tryPop(): number | null {
    const tail = Atomics.load(this.i32, SPSC_TAIL_LINE_IDX);

    // Check against local cached head first
    if (tail === this.cachedHead) {
      this.cachedHead = Atomics.load(this.i32, SPSC_HEAD_LINE_IDX);
      if (tail === this.cachedHead) {
        return null; // Ring buffer empty
      }
    }

    // Read payload from slot
    const slotIndex = SPSC_DATA_OFFSET_IDX + (tail & this.mask);
    const offset = this.u32[slotIndex];

    // Release fence: advance tail
    Atomics.store(this.i32, SPSC_TAIL_LINE_IDX, (tail + 1) | 0);
    return offset;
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
   * Return number of unread elements currently in the buffer.
   */
  size(): number {
    const head = Atomics.load(this.i32, SPSC_HEAD_LINE_IDX);
    const tail = Atomics.load(this.i32, SPSC_TAIL_LINE_IDX);
    return Math.max(0, (head - tail) | 0);
  }

  isEmpty(): boolean {
    return this.size() === 0;
  }

  isFull(): boolean {
    return this.size() >= this.capacity;
  }
}

export default SpscRingBufferJS;
