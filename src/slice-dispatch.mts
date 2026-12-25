/**
 * @file src/slice-dispatch.mts
 * @description Direct Trait Dispatch & Structure-of-Arrays (SoA) Fast-Call Jump Tables
 *
 * Adapted from stealify-lang/components/slice-dispatch/slice-dispatch.mts.
 * Implements mechanical sympathy execution over contiguous byte spans without
 * double-pointer vtable indirection, monomorphization code bloat, or object wrappers.
 */

export type FastCallKernel<TArgs extends unknown[] = unknown[]> = (
  buffer: ArrayBufferLike,
  byteOffset: number,
  count: number,
  ...args: TArgs
) => void;

/**
 * Jump table registry mapping trait IDs to direct fast-call kernels.
 */
export class SliceDispatcher {
  private readonly jumpTable: Map<number, FastCallKernel<any[]>> = new Map();

  /**
   * Register a kernel into the fast-call jump table.
   * @param traitId - Numeric identifier for the trait operation
   * @param kernel - Kernel function executing over (buffer, offset, count)
   */
  registerTrait<TArgs extends unknown[]>(traitId: number, kernel: FastCallKernel<TArgs>): this {
    this.jumpTable.set(traitId, kernel as FastCallKernel<any[]>);
    return this;
  }

  /**
   * Dispatch a trait execution directly over a memory slice without object instantiation.
   * @param traitId - Registered trait operation ID
   * @param buffer - SharedArrayBuffer or ArrayBuffer
   * @param byteOffset - Starting byte offset of the slice
   * @param count - Number of contiguous entities in the slice
   * @param args - Additional scalar arguments passed straight to CPU registers
   */
  dispatch<TArgs extends unknown[]>(
    traitId: number,
    buffer: ArrayBufferLike,
    byteOffset: number,
    count: number,
    ...args: TArgs
  ): void {
    const kernel = this.jumpTable.get(traitId);
    if (!kernel) {
      throw new Error(`SliceDispatcher: Unregistered trait ID ${traitId}`);
    }
    kernel(buffer, byteOffset, count, ...args);
  }

  hasTrait(traitId: number): boolean {
    return this.jumpTable.has(traitId);
  }
}

/**
 * Structure of Arrays (SoA) Column Slice View over SharedArrayBuffer.
 * Allows zero-copy vectorized field access without allocating individual entity objects.
 */
export class SoAColumnView {
  readonly sab: SharedArrayBuffer;
  readonly baseOffset: number;
  readonly entityCount: number;
  readonly stride: number;

  /**
   * @param sab - SharedArrayBuffer
   * @param baseOffset - Starting byte offset of the entity table
   * @param entityCount - Number of entities
   * @param stride - Stride per entity in bytes
   */
  constructor(sab: SharedArrayBuffer, baseOffset: number, entityCount: number, stride: number) {
    this.sab = sab;
    this.baseOffset = baseOffset;
    this.entityCount = entityCount;
    this.stride = stride;
  }

  /**
   * Obtain a Float32Array column view at a given column offset within the struct.
   */
  getFloat32Column(columnOffset: number): Float32Array {
    return new Float32Array(this.sab, this.baseOffset + columnOffset, this.entityCount);
  }

  /**
   * Obtain an Int32Array column view at a given column offset.
   */
  getInt32Column(columnOffset: number): Int32Array {
    return new Int32Array(this.sab, this.baseOffset + columnOffset, this.entityCount);
  }

  /**
   * Obtain a Uint32Array column view at a given column offset.
   */
  getUint32Column(columnOffset: number): Uint32Array {
    return new Uint32Array(this.sab, this.baseOffset + columnOffset, this.entityCount);
  }
}

export default SliceDispatcher;
