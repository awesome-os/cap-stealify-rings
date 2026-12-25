/**
 * @file src/kpool-logger.mts
 * @description Zero-Allocation In-Memory Binary Telemetry and Kernel Logging Component (kpool)
 *
 * Adapted from stealify-lang/components/kpool-logger/kpool-logger.mts.
 * Implements a high-throughput, zero-copy lock-free telemetry ring buffer
 * backed by SharedArrayBuffer. Reads and writes fixed 64-byte MetricPackets
 * directly out of memory without string formatting, JSON serialization, or syscalls.
 *
 * Packet Memory Layout (64 bytes total):
 * Offset 0x00: uint8  metric_type   (1: Counter, 2: Gauge, 3: Histogram, 4: Log, 5: Anomaly)
 * Offset 0x01: uint8  isolate_id    (Source V8 isolate / tenant ID: 0..255)
 * Offset 0x02: uint16 flags         (Bitflags: 0x01: OVERFLOW, 0x02: ALERT, 0x04: ROLLBACK_TRIGGER)
 * Offset 0x04: uint32 label_hash    (FNV-1a 32-bit hash of metric name)
 * Offset 0x08: uint64 timestamp_ns  (Monotonic nanosecond timestamp)
 * Offset 0x10: float64 value        (Metric numerical value or latency measurement)
 * Offset 0x18: uint8[36] payload    (Inline ASCII diagnostic tag / slice identifier)
 * Offset 0x3C: uint32 sequence      (Monotonic slot sequence counter)
 * Total: 1 + 1 + 2 + 4 + 8 + 8 + 36 + 4 = 64 bytes.
 *
 * Ring Buffer Header Layout (192 bytes = 3x 64-byte cache lines):
 * Cache Line 0 (0x00): [ Capacity (u32) ][ Mask (u32) ][ Dropped Packets (u32 Atomic) ][ Pad 52B ]
 * Cache Line 1 (0x40): [ Head (Atomic Int32 Monotonic) ][ Pad 60B ] (Producer Cache Line)
 * Cache Line 2 (0x80): [ Tail (Atomic Int32 Monotonic) ][ Pad 60B ] (Consumer Cache Line)
 * Slots Start  (0xC0): [ 64-byte MetricPacket Slots x Capacity ... ]
 */

export const PACKET_BYTE_SIZE = 64;
export const HEADER_BYTE_SIZE = 192;

export const METRIC_TYPE_COUNTER   = 1;
export const METRIC_TYPE_GAUGE     = 2;
export const METRIC_TYPE_HISTOGRAM = 3;
export const METRIC_TYPE_LOG       = 4;
export const METRIC_TYPE_ANOMALY   = 5;

export const FLAG_OVERFLOW          = 0x0001;
export const FLAG_ALERT             = 0x0002;
export const FLAG_ROLLBACK_TRIGGER  = 0x0004;

export const KPOOL_CAPACITY_IDX = 0;  // u32 at byte 0x00
export const KPOOL_MASK_IDX     = 1;  // u32 at byte 0x04
export const KPOOL_DROPPED_IDX  = 2;  // u32 at byte 0x08
export const KPOOL_HEAD_IDX     = 16; // i32 at byte 0x40 (Line 1)
export const KPOOL_TAIL_IDX     = 32; // i32 at byte 0x80 (Line 2)

export interface MetricPacketView {
  readonly metricType: number;
  readonly isolateId: number;
  readonly flags: number;
  readonly labelHash: number;
  readonly timestampNs: bigint;
  readonly value: number;
  readonly payload: string;
  readonly sequence: number;
}

export class KPoolLoggerJS {
  readonly sab: SharedArrayBuffer;
  readonly i32: Int32Array;
  readonly u32: Uint32Array;
  readonly u8: Uint8Array;
  readonly dataView: DataView;
  readonly capacity: number;
  readonly mask: number;

  private cachedTail: number = 0;
  private cachedHead: number = 0;
  private seqCounter: number = 0;

  /**
   * Fast 32-bit FNV-1a string hashing for metric labels (zero-allocation hash).
   */
  static hashLabel(label: string): number {
    let hash = 0x811c9dc5;
    for (let i = 0; i < label.length; i++) {
      hash ^= label.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
  }

  /**
   * Calculate exact SharedArrayBuffer byte size required for a given packet capacity.
   */
  static byteSizeFor(capacity: number): number {
    if ((capacity & (capacity - 1)) !== 0 || capacity < 4) {
      throw new Error(`KPoolLogger: Capacity must be a power of two >= 4 (got ${capacity})`);
    }
    return HEADER_BYTE_SIZE + (capacity * PACKET_BYTE_SIZE);
  }

  /**
   * @param sab - SharedArrayBuffer backing the telemetry ring
   * @param capacity - Power-of-two packet capacity (e.g. 1024, 4096, 16384)
   * @param initialize - Pass true to format header line registers
   */
  constructor(sab: SharedArrayBuffer, capacity: number = 1024, initialize: boolean = false) {
    if ((capacity & (capacity - 1)) !== 0 || capacity < 4) {
      throw new Error(`KPoolLogger: Capacity must be a power of two >= 4 (got ${capacity})`);
    }

    const minRequired = KPoolLoggerJS.byteSizeFor(capacity);
    if (sab.byteLength < minRequired) {
      throw new Error(`KPoolLogger: SharedArrayBuffer too small (needed ${minRequired} bytes, got ${sab.byteLength})`);
    }

    this.sab = sab;
    this.i32 = new Int32Array(sab);
    this.u32 = new Uint32Array(sab);
    this.u8 = new Uint8Array(sab);
    this.dataView = new DataView(sab);
    this.capacity = capacity;
    this.mask = capacity - 1;

    if (initialize) {
      this.u32[KPOOL_CAPACITY_IDX] = capacity;
      this.u32[KPOOL_MASK_IDX] = this.mask;
      Atomics.store(this.u32, KPOOL_DROPPED_IDX, 0);
      Atomics.store(this.i32, KPOOL_HEAD_IDX, 0);
      Atomics.store(this.i32, KPOOL_TAIL_IDX, 0);
    }
  }

  /**
   * Enqueue a 64-byte binary metric packet into the shared memory ring buffer.
   * Returns true on success, false if the ring buffer is full (packet dropped).
   */
  writeMetric(
    metricType: number,
    isolateId: number,
    flags: number,
    labelHash: number,
    value: number,
    tag: string = "",
  ): boolean {
    const head = Atomics.load(this.i32, KPOOL_HEAD_IDX);
    const capacity = this.capacity;

    // Check if buffer is full against cached tail before loading atomic tail
    if (head - this.cachedTail >= capacity) {
      this.cachedTail = Atomics.load(this.i32, KPOOL_TAIL_IDX);
      if (head - this.cachedTail >= capacity) {
        // Buffer is saturated; increment dropped packet counter
        Atomics.add(this.u32, KPOOL_DROPPED_IDX, 1);
        return false;
      }
    }

    const slotIndex = head & this.mask;
    const byteOffset = HEADER_BYTE_SIZE + (slotIndex * PACKET_BYTE_SIZE);

    // Fast inline binary packet serialization (64 bytes)
    this.dataView.setUint8(byteOffset + 0, metricType & 0xFF);
    this.dataView.setUint8(byteOffset + 1, isolateId & 0xFF);
    this.dataView.setUint16(byteOffset + 2, flags & 0xFFFF, true);
    this.dataView.setUint32(byteOffset + 4, labelHash >>> 0, true);

    // High-resolution timestamp
    const nowNs = BigInt(Math.trunc(performance.now() * 1_000_000));
    this.dataView.setBigUint64(byteOffset + 8, nowNs, true);

    // Value
    this.dataView.setFloat64(byteOffset + 16, value, true);

    // Diagnostic payload tag (max 36 bytes)
    const tagLen = Math.min(tag.length, 36);
    let i = 0;
    for (; i < tagLen; i++) {
      this.dataView.setUint8(byteOffset + 24 + i, tag.charCodeAt(i) & 0xFF);
    }
    for (; i < 36; i++) {
      this.dataView.setUint8(byteOffset + 24 + i, 0);
    }

    // Monotonic sequence
    this.dataView.setUint32(byteOffset + 60, ++this.seqCounter >>> 0, true);

    // Publish head atomically
    Atomics.store(this.i32, KPOOL_HEAD_IDX, head + 1);
    return true;
  }

  /**
   * Fast convenience methods for standard telemetry kinds.
   */
  recordCounter(isolateId: number, labelHash: number, count: number = 1, tag: string = ""): boolean {
    return this.writeMetric(METRIC_TYPE_COUNTER, isolateId, 0, labelHash, count, tag);
  }

  recordGauge(isolateId: number, labelHash: number, value: number, tag: string = ""): boolean {
    return this.writeMetric(METRIC_TYPE_GAUGE, isolateId, 0, labelHash, value, tag);
  }

  recordAnomaly(isolateId: number, labelHash: number, errorVal: number, tag: string = ""): boolean {
    return this.writeMetric(
      METRIC_TYPE_ANOMALY,
      isolateId,
      FLAG_ALERT | FLAG_ROLLBACK_TRIGGER,
      labelHash,
      errorVal,
      tag,
    );
  }

  /**
   * Consume a batch of packets directly from shared memory into a consumer sink.
   * Returns the count of processed packets.
   */
  consumeBatch(sink: (pkt: MetricPacketView) => void, maxBatch: number = 256): number {
    const tail = Atomics.load(this.i32, KPOOL_TAIL_IDX);
    const head = Atomics.load(this.i32, KPOOL_HEAD_IDX);

    const available = head - tail;
    if (available <= 0) return 0;

    const toProcess = Math.min(available, maxBatch);

    for (let i = 0; i < toProcess; i++) {
      const currentTail = tail + i;
      const slotIndex = currentTail & this.mask;
      const byteOffset = HEADER_BYTE_SIZE + (slotIndex * PACKET_BYTE_SIZE);

      const metricType = this.dataView.getUint8(byteOffset + 0);
      const isolateId  = this.dataView.getUint8(byteOffset + 1);
      const flags      = this.dataView.getUint16(byteOffset + 2, true);
      const labelHash  = this.dataView.getUint32(byteOffset + 4, true);
      const timestampNs = this.dataView.getBigUint64(byteOffset + 8, true);
      const value      = this.dataView.getFloat64(byteOffset + 16, true);

      // Extract tag text
      let tagStr = "";
      for (let j = 0; j < 36; j++) {
        const charCode = this.dataView.getUint8(byteOffset + 24 + j);
        if (charCode === 0) break;
        tagStr += String.fromCharCode(charCode);
      }

      const sequence = this.dataView.getUint32(byteOffset + 60, true);

      sink({
        metricType,
        isolateId,
        flags,
        labelHash,
        timestampNs,
        value,
        payload: tagStr,
        sequence,
      });
    }

    // Advance tail pointer atomically
    Atomics.store(this.i32, KPOOL_TAIL_IDX, tail + toProcess);
    return toProcess;
  }

  /**
   * Drain all pending packets from the ring.
   */
  drainAll(sink: (pkt: MetricPacketView) => void): number {
    let total = 0;
    let processed: number;
    do {
      processed = this.consumeBatch(sink, 1024);
      total += processed;
    } while (processed > 0);
    return total;
  }

  /**
   * Returns current telemetry ring metrics.
   */
  getStats(): { head: number; tail: number; available: number; dropped: number; capacity: number } {
    const head = Atomics.load(this.i32, KPOOL_HEAD_IDX);
    const tail = Atomics.load(this.i32, KPOOL_TAIL_IDX);
    const dropped = Atomics.load(this.u32, KPOOL_DROPPED_IDX);
    return {
      head,
      tail,
      available: Math.max(0, head - tail),
      dropped,
      capacity: this.capacity,
    };
  }
}

export default KPoolLoggerJS;
