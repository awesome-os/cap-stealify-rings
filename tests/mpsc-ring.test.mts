import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { MpscRingBufferJS } from "../src/mpsc-ring.mts";

describe("MpscRingBufferJS: Turn-Sequenced Multi-Producer Single-Consumer Queue", () => {
  test("initializes turn sequencing in 8-byte cells", () => {
    const capacity = 8;
    const bytes = MpscRingBufferJS.byteSizeFor(capacity);
    const sab = new SharedArrayBuffer(bytes);
    const ring = new MpscRingBufferJS(sab, capacity, true);

    assert.equal(ring.capacity, capacity);
    assert.equal(ring.size(), 0);
  });

  test("pushes and pops offsets through turn generational sequence", () => {
    const capacity = 8;
    const bytes = MpscRingBufferJS.byteSizeFor(capacity);
    const sab = new SharedArrayBuffer(bytes);
    const ring = new MpscRingBufferJS(sab, capacity, true);

    const values = [101, 102, 103, 104, 105];
    for (const v of values) {
      assert.equal(ring.tryPush(v), true);
    }

    assert.equal(ring.size(), 5);

    for (const expected of values) {
      assert.equal(ring.tryPop(), expected);
    }

    assert.equal(ring.tryPop(), null);
  });

  test("handles full buffer saturation cleanly", () => {
    const capacity = 4;
    const bytes = MpscRingBufferJS.byteSizeFor(capacity);
    const sab = new SharedArrayBuffer(bytes);
    const ring = new MpscRingBufferJS(sab, capacity, true);

    for (let i = 0; i < capacity; i++) {
      assert.equal(ring.tryPush(i + 1), true);
    }

    // Buffer is full
    assert.equal(ring.tryPush(999), false);

    // Pop one
    assert.equal(ring.tryPop(), 1);

    // Now push succeeds
    assert.equal(ring.tryPush(999), true);
  });
});
