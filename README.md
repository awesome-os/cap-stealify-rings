# `@awesome-os/cap-stealify-rings`

Standalone Awesome-OS capability packaging the **verified JavaScript / `SharedArrayBuffer` + `Atomics` lock-free primitives** adapted from `stealify-lang`.

> **Scope note:** These are verified JS/`SharedArrayBuffer` lock-free primitives executed directly under Node.js 24+ native TypeScript type-stripping (`.mts`). Upstream optional C++ `.hpp` headers in `stealify-lang` are **not** included here and are uncompiled/untested by this package's JS test suite. Empty stubs, vendored IWYU, and `.stealify-rules` JSON specs are intentionally excluded.

## Included Primitives

| Module | Export(s) | Description |
| --- | --- | --- |
| `src/atomic-lease.mts` | `AtomicLeaseJS`, `LEASE_WRITE_BIT`, `LEASE_READER_MASK` | Single-word `Int32Array` read-shared / write-exclusive lock (bit 31 write flag, bits 0..30 reader count). |
| `src/arena-allocator.mts` | `ArenaBumpAllocatorJS`, `ARENA_*` | Atomic CAS bump allocator over `SharedArrayBuffer` with power-of-two alignment, scoped `mark`/`resetToMark`, and O(1) `reset`. |
| `src/spsc-ring.mts` | `SpscRingBufferJS`, `SPSC_*` | Cache-line-isolated (64B) single-producer / single-consumer ring buffer for 32-bit offsets. |
| `src/mpsc-ring.mts` | `MpscRingBufferJS`, `MPSC_*` | Turn-sequenced multi-producer / single-consumer ring buffer with 8-byte `(turn, offset)` slots. |
| `src/mpmc-ring.mts` | `MpmcRingBufferJS`, `MPMC_*` | Dmitry Vyukov-style turn-sequenced bounded multi-producer / multi-consumer ring buffer. |
| `src/kpool-logger.mts` | `KPoolLoggerJS`, `PACKET_BYTE_SIZE`, `HEADER_BYTE_SIZE`, `METRIC_TYPE_*`, `FLAG_*`, `KPOOL_*` | Fixed 64-byte binary telemetry packet ring with FNV-1a label hashing and atomic dropped-packet accounting. |
| `src/slice-dispatch.mts` | `SliceDispatcher`, `SoAColumnView` | Numeric trait jump table and zero-copy Structure-of-Arrays column views over `SharedArrayBuffer`. |
| `src/backoff.mts` | `AdaptiveBackoffJS` | Internal adaptive spin/backoff helper required by the ring buffers (`spsc-ring`, `mpsc-ring`, `mpmc-ring`). |

## Capability Contract

- **ID:** `io.github.awesome-os.cap-stealify-rings`
- **Zone / Plane:** `runtime` / `core`
- **Specialize:** `true`
- **Default Profile:** `x86_64-v3-b8g_v1@dispatch`
- **Version (SemVer-Triplet):** `0.0.0-t07fc4f81.32d7776e.3931d97c.0`
  - `abi`: `07fc4f81`
  - `signature`: `32d7776e`
  - `impl`: `3931d97c`

## Running Tests

```bash
npm test
```

Runs `node --test tests/*.test.mts` across all 7 primitive test suites.

## License

Apache-2.0
