/**
 * @file src/atomic-lease.mts
 * @description Zero-AST Atomic Lease Descriptor Component (Read-Shared, Write-Exclusive)
 *
 * Adapted from stealify-lang/components/atomic-lease/atomic-lease.mts.
 * Implements XOR-aliasing (&T xor &mut T) directly over SharedArrayBuffer memory
 * in O(1) atomic CAS operations.
 *
 * State Bitfield Contract (32-bit signed integer):
 * Bit 31:      Write-Exclusive Lock Flag (0x80000000)
 * Bits 0..30:  Shared Reader Counter    (0x7FFFFFFF)
 */

export const LEASE_WRITE_BIT = 0x80000000 | 0; // Bit 31 (Two's complement negative)
export const LEASE_READER_MASK = 0x7FFFFFFF;

export class AtomicLeaseJS {
  readonly view: Int32Array;
  readonly idx: number;

  /**
   * @param int32Array - Backed by SharedArrayBuffer
   * @param slotIndex - Word index of the 32-bit state word
   */
  constructor(int32Array: Int32Array, slotIndex: number = 0) {
    this.view = int32Array;
    this.idx = slotIndex;
  }

  // --- Shared Read Operations (&T) ---

  /**
   * Non-blocking attempt to acquire a shared read lease.
   * Returns true on success, false if an exclusive writer holds or is acquiring the lease.
   */
  tryAcquireRead(): boolean {
    while (true) {
      const current = Atomics.load(this.view, this.idx);
      if ((current & LEASE_WRITE_BIT) !== 0) {
        return false;
      }
      if ((current & LEASE_READER_MASK) === LEASE_READER_MASK) {
        throw new Error("AtomicLease: Reader count overflow (exceeded 2^31 - 1)");
      }
      const desired = current + 1;
      const witness = Atomics.compareExchange(this.view, this.idx, current, desired);
      if (witness === current) {
        return true;
      }
    }
  }

  /**
   * Releases a previously acquired shared read lease.
   */
  releaseRead(): void {
    while (true) {
      const current = Atomics.load(this.view, this.idx);
      const readerCount = current & LEASE_READER_MASK;
      if (readerCount === 0 || (current & LEASE_WRITE_BIT) !== 0) {
        throw new Error("AtomicLease: Underflow - no active readers or write lock held");
      }
      const desired = current - 1;
      const witness = Atomics.compareExchange(this.view, this.idx, current, desired);
      if (witness === current) {
        if (desired === 0) {
          Atomics.notify(this.view, this.idx, 1);
        }
        return;
      }
    }
  }

  // --- Exclusive Write Operations (&mut T) ---

  /**
   * Non-blocking attempt to acquire an exclusive write lease.
   * Returns true only if NO readers and NO writers are currently present.
   */
  tryAcquireWrite(): boolean {
    const witness = Atomics.compareExchange(this.view, this.idx, 0, LEASE_WRITE_BIT);
    return witness === 0;
  }

  /**
   * Releases a previously held exclusive write lease.
   */
  releaseWrite(): void {
    const previous = Atomics.exchange(this.view, this.idx, 0);
    if ((previous & LEASE_WRITE_BIT) === 0) {
      throw new Error("AtomicLease: IllegalState - write lock was not held");
    }
    Atomics.notify(this.view, this.idx, Infinity);
  }

  // --- Introspection & Queries ---

  getState(): { isWriteLocked: boolean; readerCount: number } {
    const raw = Atomics.load(this.view, this.idx);
    return {
      isWriteLocked: (raw & LEASE_WRITE_BIT) !== 0,
      readerCount: raw & LEASE_READER_MASK,
    };
  }

  isLocked(): boolean {
    return Atomics.load(this.view, this.idx) !== 0;
  }

  isWriteLocked(): boolean {
    return (Atomics.load(this.view, this.idx) & LEASE_WRITE_BIT) !== 0;
  }

  readerCount(): number {
    return Atomics.load(this.view, this.idx) & LEASE_READER_MASK;
  }

  isFree(): boolean {
    return Atomics.load(this.view, this.idx) === 0;
  }
}

export default AtomicLeaseJS;
