import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { SpscRingBufferJS } from "../src/spsc-ring.mts";

describe("SpscRingBufferJS: Zero-Copy Linear Move Semantics via SPSC Ring", () => {
  test("initializes correctly with 64-byte cache line separation", () => {
    const capacity = 16;
    const bytes = SpscRingBufferJS.byteSizeFor(capacity);
    const sab = new SharedArrayBuffer(bytes);
    const ring = new SpscRingBufferJS(sab, capacity, true);

    assert.equal(ring.capacity, capacity);
    assert.equal(ring.isEmpty(), true);
    assert.equal(ring.isFull(), false);
    assert.equal(ring.size(), 0);
  });

  test("maintains strict FIFO ordering for 32-bit offset moves", () => {
    const capacity = 8;
    const bytes = SpscRingBufferJS.byteSizeFor(capacity);
    const sab = new SharedArrayBuffer(bytes);
    const ring = new SpscRingBufferJS(sab, capacity, true);

    const testOffsets = [0x1000, 0x2000, 0x3000, 0x4000];
    for (const offset of testOffsets) {
      assert.equal(ring.tryPush(offset), true);
    }

    assert.equal(ring.size(), 4);

    for (const expected of testOffsets) {
      assert.equal(ring.tryPop(), expected);
    }

    assert.equal(ring.tryPop(), null);
    assert.equal(ring.isEmpty(), true);
  });

  test("handles full buffer and monotonic index wraparound", () => {
    const capacity = 4;
    const bytes = SpscRingBufferJS.byteSizeFor(capacity);
    const sab = new SharedArrayBuffer(bytes);
    const ring = new SpscRingBufferJS(sab, capacity, true);

    // Push until full
    assert.equal(ring.tryPush(10), true);
    assert.equal(ring.tryPush(20), true);
    assert.equal(ring.tryPush(30), true);
    assert.equal(ring.tryPush(40), true);
    assert.equal(ring.isFull(), true);

    // Further push should fail
    assert.equal(ring.tryPush(50), false);

    // Pop two
    assert.equal(ring.tryPop(), 10);
    assert.equal(ring.tryPop(), 20);
    assert.equal(ring.isFull(), false);

    // Push two more (wrapping around power-of-two mask)
    assert.equal(ring.tryPush(50), true);
    assert.equal(ring.tryPush(60), true);

    // Verify remaining
    assert.equal(ring.tryPop(), 30);
    assert.equal(ring.tryPop(), 40);
    assert.equal(ring.tryPop(), 50);
    assert.equal(ring.tryPop(), 60);
    assert.equal(ring.tryPop(), null);
  });
});
