import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { SliceDispatcher, SoAColumnView } from "../src/slice-dispatch.mts";

describe("SliceDispatcher & SoAColumnView: Trait Jump Tables over Slices", () => {
  test("registers and dispatches fast-call kernels without object wrappers", () => {
    const dispatcher = new SliceDispatcher();
    const TRAIT_ACCUMULATE = 1;

    let executed = false;
    dispatcher.registerTrait(TRAIT_ACCUMULATE, (buf, byteOffset, count, multiplier: number) => {
      const view = new Float32Array(buf, byteOffset, count);
      for (let i = 0; i < count; i++) {
        view[i] = view[i] * multiplier;
      }
      executed = true;
    });

    assert.equal(dispatcher.hasTrait(TRAIT_ACCUMULATE), true);

    const sab = new SharedArrayBuffer(64);
    const floats = new Float32Array(sab, 0, 4);
    floats[0] = 1.0;
    floats[1] = 2.0;
    floats[2] = 3.0;
    floats[3] = 4.0;

    dispatcher.dispatch(TRAIT_ACCUMULATE, sab, 0, 4, 10.0);

    assert.equal(executed, true);
    assert.equal(floats[0], 10.0);
    assert.equal(floats[1], 20.0);
    assert.equal(floats[2], 30.0);
    assert.equal(floats[3], 40.0);
  });

  test("SoAColumnView allows zero-copy contiguous column access", () => {
    // 4 entities, each having 3 contiguous Float32 columns: X (16B), Y (16B), Z (16B)
    const entityCount = 4;
    const stride = 12; // 3 floats * 4 bytes
    const totalBytes = entityCount * stride;
    const sab = new SharedArrayBuffer(totalBytes);

    const soa = new SoAColumnView(sab, 0, entityCount, stride);

    // Write column X (offset 0)
    const colX = soa.getFloat32Column(0);
    colX[0] = 100;
    colX[1] = 101;
    colX[2] = 102;
    colX[3] = 103;

    // Read via direct view
    const directView = new Float32Array(sab, 0, 4);
    assert.equal(directView[0], 100);
    assert.equal(directView[3], 103);
  });
});
