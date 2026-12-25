import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { ArenaBumpAllocatorJS } from "../src/arena-allocator.mts";

describe("ArenaBumpAllocatorJS: Zig-Style Memory Arenas over SharedArrayBuffer", () => {
  test("allocates contiguous blocks with power-of-two alignment", () => {
    const sab = new SharedArrayBuffer(1024);
    const arena = new ArenaBumpAllocatorJS(sab, undefined, true);

    const off1 = arena.alloc(10, 8);
    assert.equal(off1 >= 64, true);
    assert.equal(off1 % 8, 0);

    const off2 = arena.alloc(20, 16);
    assert.equal(off2 % 16, 0);
    assert.equal(off2 >= off1 + 10, true);

    const off3 = arena.alloc(64, 64);
    assert.equal(off3 % 64, 0);
    assert.equal(off3 >= off2 + 20, true);
  });

  test("supports scoped scratchpad mark/reset", () => {
    const sab = new SharedArrayBuffer(1024);
    const arena = new ArenaBumpAllocatorJS(sab, undefined, true);

    const _baseMark = arena.mark();
    const _off1 = arena.alloc(32, 8);

    // Scratchpad checkpoint
    const scratchMark = arena.mark();
    const scratch1 = arena.alloc(64, 8);
    const _scratch2 = arena.alloc(128, 8);
    assert.equal(arena.getUsed() > scratchMark, true);

    // Reclaim scratchpad allocations
    arena.resetToMark(scratchMark);
    assert.equal(arena.mark(), scratchMark);

    // Subsequent allocation reuses reclaimed space
    const reuseOff = arena.alloc(64, 8);
    assert.equal(reuseOff, scratch1);
  });

  test("executes Zig-style O(1) batch free in single instruction", () => {
    const sab = new SharedArrayBuffer(1024);
    const arena = new ArenaBumpAllocatorJS(sab, undefined, true);

    arena.alloc(100, 8);
    arena.alloc(200, 8);
    assert.equal(arena.getUsed() > 0, true);

    // Batch free
    arena.reset();
    assert.equal(arena.getUsed(), 0);
    assert.equal(arena.getAvailable(), arena.capacity);

    // New allocation starts from base
    const firstOff = arena.alloc(16, 8);
    assert.equal(firstOff, 64);
  });

  test("throws OutOfMemory on capacity overflow", () => {
    const sab = new SharedArrayBuffer(128); // 64B header + 64B capacity
    const arena = new ArenaBumpAllocatorJS(sab, undefined, true);

    arena.alloc(32, 8);
    assert.throws(() => arena.alloc(64, 8), /Out of Memory/);
  });
});
