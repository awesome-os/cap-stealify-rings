/**
 * @file src/index.mts
 * @description Public exports for `@awesome-os/cap-stealify-rings`.
 *
 * Verified JS / SharedArrayBuffer + Atomics lock-free primitives adapted from
 * stealify-lang. Upstream optional C++ `.hpp` headers are not compiled or
 * executed by this package's JS test suite.
 */

export {
  AdaptiveBackoffJS,
} from "./backoff.mts";

export {
  AtomicLeaseJS,
  LEASE_WRITE_BIT,
  LEASE_READER_MASK,
} from "./atomic-lease.mts";

export {
  ArenaBumpAllocatorJS,
  ARENA_HEAD_IDX,
  ARENA_CAPACITY_IDX,
  ARENA_BASE_IDX,
  ARENA_MARK_IDX,
  ARENA_DEFAULT_DATA_BASE,
} from "./arena-allocator.mts";

export {
  SpscRingBufferJS,
  SPSC_HEADER_CAPACITY_IDX,
  SPSC_HEADER_MASK_IDX,
  SPSC_HEAD_LINE_IDX,
  SPSC_TAIL_LINE_IDX,
  SPSC_DATA_OFFSET_IDX,
} from "./spsc-ring.mts";

export {
  MpscRingBufferJS,
  MPSC_HEADER_CAPACITY_IDX,
  MPSC_HEADER_MASK_IDX,
  MPSC_HEAD_LINE_IDX,
  MPSC_TAIL_LINE_IDX,
  MPSC_SLOTS_START_IDX,
} from "./mpsc-ring.mts";

export {
  MpmcRingBufferJS,
  MPMC_HEADER_CAPACITY_IDX,
  MPMC_HEADER_MASK_IDX,
  MPMC_HEAD_LINE_IDX,
  MPMC_TAIL_LINE_IDX,
  MPMC_SLOTS_START_IDX,
} from "./mpmc-ring.mts";

export {
  KPoolLoggerJS,
  PACKET_BYTE_SIZE,
  HEADER_BYTE_SIZE,
  METRIC_TYPE_COUNTER,
  METRIC_TYPE_GAUGE,
  METRIC_TYPE_HISTOGRAM,
  METRIC_TYPE_LOG,
  METRIC_TYPE_ANOMALY,
  FLAG_OVERFLOW,
  FLAG_ALERT,
  FLAG_ROLLBACK_TRIGGER,
  KPOOL_CAPACITY_IDX,
  KPOOL_MASK_IDX,
  KPOOL_DROPPED_IDX,
  KPOOL_HEAD_IDX,
  KPOOL_TAIL_IDX,
  type MetricPacketView,
} from "./kpool-logger.mts";

export {
  SliceDispatcher,
  SoAColumnView,
  type FastCallKernel,
} from "./slice-dispatch.mts";
