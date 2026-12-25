/**
 * @file src/arena-allocator.mts
 * @description Atomic Bump Allocator & Mapped Arena Component in SharedArrayBuffer
 *
 * Adapted from stealify-lang/components/arena-allocator/arena-allocator.mts.
 * Implements mechanical sympathy allocation without OS malloc/free locks:
 * - O(1) thread-safe bump allocation via Atomics.compareExchange with alignment
 * - Scoped scratchpad mark/reset
 * - O(1) instant batch reclaim of frame memory
 *
 * Layout:
 * Offset 0x00: Head Offset (Atomic Int32)
 * Offset 0x04: Arena Capacity (Uint32)
 * Offset 0x08: Base Data Offset (Uint32, 64-byte aligned)
 * Offset 0x0C: Flags / Checkpoint (Atomic Int32)
 * Offset 0x40 (64B): Raw contiguous payload canvas
 */

export const ARENA_HEAD_IDX     = 0; // 0x00
export const ARENA_CAPACITY_IDX = 1; // 0x04
export const ARENA_BASE_IDX     = 2; // 0x08
export const ARENA_MARK_IDX     = 3; // 0x0C
export const ARENA_DEFAULT_DATA_BASE = 64;

export class ArenaBumpAllocatorJS {
  readonly sab: SharedArrayBuffer;
  readonly i32: Int32Array;
  readonly u32: Uint32Array;
  readonly capacity: number;
  readonly dataBaseOffset: number;

  /**
   * @param sab - SharedArrayBuffer backing this arena
   * @param totalCapacity - Usable payload capacity in bytes (excluding 64-byte header)
   * @param initialize - Set true if this worker initializes the arena header
   * @param dataBaseOffset - Byte offset where usable payload starts (default 64)
   */
  constructor(
    sab: SharedArrayBuffer,
    totalCapacity?: number,
    initialize: boolean = false,
    dataBaseOffset: number = ARENA_DEFAULT_DATA_BASE,
  ) {
    this.sab = sab;
    this.i32 = new Int32Array(sab);
    this.u32 = new Uint32Array(sab);
    this.dataBaseOffset = dataBaseOffset;

    if (initialize) {
      const cap = totalCapacity ?? (sab.byteLength - dataBaseOffset);
      if (cap <= 0) {
        throw new Error(`ArenaBumpAllocator: Insufficient buffer size (${sab.byteLength} bytes)`);
      }
      this.u32[ARENA_CAPACITY_IDX] = cap;
      this.u32[ARENA_BASE_IDX] = dataBaseOffset;
      Atomics.store(this.i32, ARENA_HEAD_IDX, 0);
      Atomics.store(this.i32, ARENA_MARK_IDX, 0);
    }

    this.capacity = this.u32[ARENA_CAPACITY_IDX];
  }

  /**
   * Allocate a contiguous block of bytes with alignment.
   * Thread-safe across multiple concurrent workers.
   *
   * @param size - Number of bytes to allocate
   * @param alignment - Power-of-two alignment requirement (1, 2, 4, 8, 16, 64)
   * @returns Absolute byte offset inside the SharedArrayBuffer
   */
  alloc(size: number, alignment: number = 8): number {
    if (size <= 0) return this.dataBaseOffset;
    if ((alignment & (alignment - 1)) !== 0) {
      throw new Error(`ArenaBumpAllocator: Alignment must be power of two (got ${alignment})`);
    }

    while (true) {
      const currentHead = Atomics.load(this.i32, ARENA_HEAD_IDX);
      const currentAbs = this.dataBaseOffset + currentHead;

      // Align up
      const alignedAbs = (currentAbs + (alignment - 1)) & ~(alignment - 1);
      const alignedHead = alignedAbs - this.dataBaseOffset;
      const nextHead = alignedHead + size;

      if (nextHead > this.capacity) {
        throw new Error(
          `ArenaBumpAllocator: Out of Memory! Requested ${size}B (aligned: ${nextHead}B), capacity: ${this.capacity}B`,
        );
      }

      if (Atomics.compareExchange(this.i32, ARENA_HEAD_IDX, currentHead, nextHead) === currentHead) {
        return alignedAbs;
      }
      // CAS failed due to concurrent allocation; retry
    }
  }

  /**
   * Capture current allocation mark for scoped scratchpad execution.
   */
  mark(): number {
    return Atomics.load(this.i32, ARENA_HEAD_IDX);
  }

  /**
   * Reset the allocation head to a previously captured mark.
   * Reclaims all allocations made since that mark.
   */
  resetToMark(savedMark: number): void {
    if (savedMark < 0 || savedMark > this.capacity) {
      throw new Error(`ArenaBumpAllocator: Invalid mark (${savedMark})`);
    }
    Atomics.store(this.i32, ARENA_HEAD_IDX, savedMark);
  }

  /**
   * O(1) batch free: Reclaims entire arena in a single atomic store instruction.
   */
  reset(): void {
    Atomics.store(this.i32, ARENA_HEAD_IDX, 0);
  }

  /**
   * Get allocated bytes count.
   */
  getUsed(): number {
    return Math.max(0, Atomics.load(this.i32, ARENA_HEAD_IDX));
  }

  /**
   * Get remaining available bytes count.
   */
  getAvailable(): number {
    return Math.max(0, this.capacity - this.getUsed());
  }

  /**
   * Sub-slice view accessors without object allocations.
   */
  getUint8Array(byteOffset: number, length: number): Uint8Array {
    return new Uint8Array(this.sab, byteOffset, length);
  }

  getFloat32Array(byteOffset: number, length: number): Float32Array {
    return new Float32Array(this.sab, byteOffset, length);
  }

  getInt32Array(byteOffset: number, length: number): Int32Array {
    return new Int32Array(this.sab, byteOffset, length);
  }
}

export default ArenaBumpAllocatorJS;
