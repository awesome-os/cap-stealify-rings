import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { AtomicLeaseJS, LEASE_WRITE_BIT, LEASE_READER_MASK } from "../src/atomic-lease.mts";

describe("AtomicLeaseJS: Physical Rust Borrow Checker over SharedArrayBuffer", () => {
  test("allows multiple concurrent shared read leases (&T)", () => {
    const sab = new SharedArrayBuffer(64);
    const view = new Int32Array(sab);
    const lease = new AtomicLeaseJS(view, 0);

    assert.equal(lease.tryAcquireRead(), true);
    assert.equal(lease.getState().readerCount, 1);
    assert.equal(lease.getState().isWriteLocked, false);

    assert.equal(lease.tryAcquireRead(), true);
    assert.equal(lease.getState().readerCount, 2);

    assert.equal(lease.tryAcquireRead(), true);
    assert.equal(lease.getState().readerCount, 3);

    lease.releaseRead();
    assert.equal(lease.getState().readerCount, 2);

    lease.releaseRead();
    lease.releaseRead();
    assert.equal(lease.getState().readerCount, 0);
    assert.equal(lease.isLocked(), false);
    assert.equal(LEASE_READER_MASK, 0x7FFFFFFF);
    assert.equal(LEASE_WRITE_BIT, 0x80000000 | 0);
  });

  test("enforces XOR aliasing: write lease fails when readers exist (&T xor &mut T)", () => {
    const sab = new SharedArrayBuffer(64);
    const view = new Int32Array(sab);
    const lease = new AtomicLeaseJS(view, 0);

    // Acquire shared read
    assert.equal(lease.tryAcquireRead(), true);

    // Exclusive write MUST fail
    assert.equal(lease.tryAcquireWrite(), false);

    // Release read
    lease.releaseRead();

    // Now exclusive write succeeds
    assert.equal(lease.tryAcquireWrite(), true);
    assert.equal(lease.getState().isWriteLocked, true);
    assert.equal(lease.getState().readerCount, 0);

    // While write lease is held, read leases MUST fail
    assert.equal(lease.tryAcquireRead(), false);

    // Another writer MUST fail
    assert.equal(lease.tryAcquireWrite(), false);

    // Release write
    lease.releaseWrite();
    assert.equal(lease.isLocked(), false);

    // Reader can acquire again
    assert.equal(lease.tryAcquireRead(), true);
    lease.releaseRead();
  });

  test("throws on underflow or illegal release", () => {
    const sab = new SharedArrayBuffer(64);
    const view = new Int32Array(sab);
    const lease = new AtomicLeaseJS(view, 0);

    assert.throws(() => lease.releaseRead(), /Underflow/);
    assert.throws(() => lease.releaseWrite(), /IllegalState/);
  });
});
