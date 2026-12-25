/**
 * @file src/capability.mts
 * @description Native Capability entrypoint (`io.github.awesome-os.cap-stealify-rings`).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ArenaBumpAllocatorJS,
  AtomicLeaseJS,
  KPoolLoggerJS,
  MpmcRingBufferJS,
  MpscRingBufferJS,
  SliceDispatcher,
  SoAColumnView,
  SpscRingBufferJS,
} from "./index.mts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export const capabilityManifest = JSON.parse(
  readFileSync(join(root, "manifest.json"), "utf8"),
) as Record<string, unknown>;

export function createStealifyRingsCapability() {
  return {
    "rings.createAtomicLease": (view: Int32Array, slotIndex: number = 0) =>
      new AtomicLeaseJS(view, slotIndex),
    "rings.createArena": (
      sab: SharedArrayBuffer,
      totalCapacity?: number,
      initialize: boolean = false,
      dataBaseOffset?: number,
    ) => new ArenaBumpAllocatorJS(sab, totalCapacity, initialize, dataBaseOffset),
    "rings.createSpsc": (
      sab: SharedArrayBuffer,
      capacity: number = 1024,
      initialize: boolean = false,
    ) => new SpscRingBufferJS(sab, capacity, initialize),
    "rings.createMpsc": (
      sab: SharedArrayBuffer,
      capacity: number = 1024,
      initialize: boolean = false,
    ) => new MpscRingBufferJS(sab, capacity, initialize),
    "rings.createMpmc": (
      sab: SharedArrayBuffer,
      capacity: number = 1024,
      initialize: boolean = false,
    ) => new MpmcRingBufferJS(sab, capacity, initialize),
    "rings.createKPoolLogger": (
      sab: SharedArrayBuffer,
      capacity: number = 1024,
      initialize: boolean = false,
    ) => new KPoolLoggerJS(sab, capacity, initialize),
    "rings.createSliceDispatcher": () => new SliceDispatcher(),
    "rings.createSoAView": (
      sab: SharedArrayBuffer,
      baseOffset: number,
      entityCount: number,
      stride: number,
    ) => new SoAColumnView(sab, baseOffset, entityCount, stride),
  };
}
