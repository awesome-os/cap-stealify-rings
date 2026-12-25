import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  KPoolLoggerJS,
  METRIC_TYPE_COUNTER,
  METRIC_TYPE_GAUGE,
  METRIC_TYPE_ANOMALY,
  FLAG_ALERT,
  FLAG_ROLLBACK_TRIGGER,
  PACKET_BYTE_SIZE,
} from "../src/kpool-logger.mts";

describe("KPoolLoggerJS: Zero-Copy In-Memory Binary Telemetry Pipeline", () => {
  test("initializes correctly with 64-byte packet slots and 192-byte cache-line isolated header", () => {
    const capacity = 16;
    const bytes = KPoolLoggerJS.byteSizeFor(capacity);
    assert.equal(bytes, 192 + (16 * PACKET_BYTE_SIZE)); // 192 + 1024 = 1216 bytes

    const sab = new SharedArrayBuffer(bytes);
    const logger = new KPoolLoggerJS(sab, capacity, true);

    const stats = logger.getStats();
    assert.equal(stats.capacity, capacity);
    assert.equal(stats.available, 0);
    assert.equal(stats.head, 0);
    assert.equal(stats.tail, 0);
    assert.equal(stats.dropped, 0);
  });

  test("computes fast zero-allocation 32-bit FNV-1a label hashes deterministically", () => {
    const hash1 = KPoolLoggerJS.hashLabel("http.requests.total");
    const hash2 = KPoolLoggerJS.hashLabel("http.requests.total");
    const hashOther = KPoolLoggerJS.hashLabel("v8.isolate.heap_used");

    assert.equal(hash1, hash2);
    assert.notEqual(hash1, hashOther);
    assert.ok(hash1 > 0);
  });

  test("writes and consumes binary MetricPacket batches with zero string formatting", () => {
    const capacity = 8;
    const sab = new SharedArrayBuffer(KPoolLoggerJS.byteSizeFor(capacity));
    const logger = new KPoolLoggerJS(sab, capacity, true);

    const labelReq = KPoolLoggerJS.hashLabel("http.requests");
    const labelHeap = KPoolLoggerJS.hashLabel("v8.heap_used");

    // Write counter
    const ok1 = logger.recordCounter(1, labelReq, 42, "tenant-alpha");
    assert.equal(ok1, true);

    // Write gauge
    const ok2 = logger.recordGauge(1, labelHeap, 1048576, "tenant-alpha");
    assert.equal(ok2, true);

    const statsBefore = logger.getStats();
    assert.equal(statsBefore.available, 2);

    // Ingest via direct consumer batch
    const consumed: unknown[] = [];
    const count = logger.consumeBatch((pkt) => {
      consumed.push(pkt);
    });

    assert.equal(count, 2);
    assert.equal(consumed.length, 2);

    const pkt0 = consumed[0] as {
      metricType: number;
      isolateId: number;
      labelHash: number;
      value: number;
      payload: string;
      sequence: number;
    };
    assert.equal(pkt0.metricType, METRIC_TYPE_COUNTER);
    assert.equal(pkt0.isolateId, 1);
    assert.equal(pkt0.labelHash, labelReq);
    assert.equal(pkt0.value, 42);
    assert.equal(pkt0.payload, "tenant-alpha");
    assert.equal(pkt0.sequence, 1);

    const pkt1 = consumed[1] as {
      metricType: number;
      value: number;
      labelHash: number;
      sequence: number;
    };
    assert.equal(pkt1.metricType, METRIC_TYPE_GAUGE);
    assert.equal(pkt1.value, 1048576);
    assert.equal(pkt1.labelHash, labelHeap);
    assert.equal(pkt1.sequence, 2);

    const statsAfter = logger.getStats();
    assert.equal(statsAfter.available, 0);
  });

  test("detects anomalies and sets alert & rollback flags for instant fault isolation", () => {
    const capacity = 8;
    const sab = new SharedArrayBuffer(KPoolLoggerJS.byteSizeFor(capacity));
    const logger = new KPoolLoggerJS(sab, capacity, true);

    const labelError = KPoolLoggerJS.hashLabel("kernel.driver.panic");
    logger.recordAnomaly(2, labelError, 500, "driver-corrupt");

    let alertFired = false;
    let rollbackTriggered = false;

    logger.consumeBatch((pkt) => {
      if (pkt.metricType === METRIC_TYPE_ANOMALY) {
        if ((pkt.flags & FLAG_ALERT) !== 0) alertFired = true;
        if ((pkt.flags & FLAG_ROLLBACK_TRIGGER) !== 0) rollbackTriggered = true;
      }
    });

    assert.equal(alertFired, true);
    assert.equal(rollbackTriggered, true);
  });

  test("handles ring buffer saturation and counts dropped packets atomically", () => {
    const capacity = 4;
    const sab = new SharedArrayBuffer(KPoolLoggerJS.byteSizeFor(capacity));
    const logger = new KPoolLoggerJS(sab, capacity, true);

    const label = KPoolLoggerJS.hashLabel("stream.byte_rate");
    // Fill to capacity
    assert.equal(logger.recordGauge(0, label, 1), true);
    assert.equal(logger.recordGauge(0, label, 2), true);
    assert.equal(logger.recordGauge(0, label, 3), true);
    assert.equal(logger.recordGauge(0, label, 4), true);

    // Exceed capacity
    assert.equal(logger.recordGauge(0, label, 5), false);
    assert.equal(logger.recordGauge(0, label, 6), false);

    const stats = logger.getStats();
    assert.equal(stats.available, 4);
    assert.equal(stats.dropped, 2);

    // Consume 2 packets
    const drained = logger.consumeBatch(() => {}, 2);
    assert.equal(drained, 2);

    // Now writing 1 succeeds
    assert.equal(logger.recordGauge(0, label, 7), true);
  });
});
