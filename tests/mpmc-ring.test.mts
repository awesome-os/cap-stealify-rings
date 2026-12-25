import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { MpmcRingBufferJS } from "../src/mpmc-ring.mts";

describe("MpmcRingBufferJS: Turn-Sequenced Multi-Producer Multi-Consumer Queue", () => {
  test("initializes MPMC header and turn tickets", () => {
    const capacity = 8;
    const bytes = MpmcRingBufferJS.byteSizeFor(capacity);
    const sab = new SharedArrayBuffer(bytes);
    const ring = new MpmcRingBufferJS(sab, capacity, true);

    assert.equal(ring.capacity, capacity);
    assert.equal(ring.isEmpty(), true);
  });

  test("pushes and pops preserving turn-sequenced tickets", () => {
    const capacity = 8;
    const bytes = MpmcRingBufferJS.byteSizeFor(capacity);
    const sab = new SharedArrayBuffer(bytes);
    const ring = new MpmcRingBufferJS(sab, capacity, true);

    for (let i = 1; i <= 6; i++) {
      assert.equal(ring.tryPush(i * 10), true);
    }

    assert.equal(ring.size(), 6);

    for (let i = 1; i <= 6; i++) {
      assert.equal(ring.tryPop(), i * 10);
    }

    assert.equal(ring.tryPop(), null);
    assert.equal(ring.isEmpty(), true);
  });

  test("handles multi-cycle wrapping and saturation", () => {
    const capacity = 4;
    const bytes = MpmcRingBufferJS.byteSizeFor(capacity);
    const sab = new SharedArrayBuffer(bytes);
    const ring = new MpmcRingBufferJS(sab, capacity, true);

    // Fill capacity
    for (let i = 0; i < capacity; i++) {
      assert.equal(ring.tryPush(100 + i), true);
    }

    // Full
    assert.equal(ring.tryPush(999), false);

    // Consume all
    for (let i = 0; i < capacity; i++) {
      assert.equal(ring.tryPop(), 100 + i);
    }

    // Now empty
    assert.equal(ring.tryPop(), null);

    // Re-fill in second generational cycle
    for (let i = 0; i < capacity; i++) {
      assert.equal(ring.tryPush(200 + i), true);
    }

    for (let i = 0; i < capacity; i++) {
      assert.equal(ring.tryPop(), 200 + i);
    }
  });
});
