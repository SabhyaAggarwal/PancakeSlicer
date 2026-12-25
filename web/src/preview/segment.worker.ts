import { PackedMoves } from './packed';
import { allocChunk, buildChunkGeometry, summarizeChunk } from './lod';
import type { ChunkStats, Header, MoveChunk } from './format';

export type SegWorkerIn =
  | { kind: 'init'; header: Header; stateBytes: Uint8Array; shellLayers: boolean }
  | { kind: 'decode'; segIndex: number; segStart: number; segMoves: number; segBlocks: number; body: Uint8Array };

export type SegWorkerOut =
  | {
      kind: 'decoded';
      segIndex: number;
      chunk: MoveChunk;
      stats: ChunkStats;
      lod1: Uint32Array;
      lod1Blocks: Uint32Array;
      lod2: Uint32Array;
      lod2Blocks: Uint32Array;
      blockBoxes: Float32Array;
    }
  | { kind: 'error'; message: string };

let header: Header | null = null;
let packed: PackedMoves | null = null;
let shellLayers = false;

self.onmessage = (e: MessageEvent<SegWorkerIn>) => {
  try {
    const m = e.data;
    if (m.kind === 'init') {
      header = m.header;
      shellLayers = m.shellLayers;
      packed = new PackedMoves(header);
      const dv = new DataView(m.stateBytes.buffer, m.stateBytes.byteOffset, m.stateBytes.byteLength);
      packed.loadStates(dv, 0, header.stateCount);
      return;
    }
    const h = header!, pm = packed!;
    const body = m.body;
    const dv = new DataView(body.buffer, body.byteOffset, body.byteLength);
    pm.resetSegment(dv, 0);
    const prev: [number, number, number] = [
      dv.getInt32(32, true) / 1000,
      dv.getInt32(36, true) / 1000,
      dv.getInt32(40, true) / 1000,
    ];
    const c = allocChunk(m.segStart, m.segMoves, h.extended, !!h.oriented, h.stateCount);
    let pos = 68, off = 0;
    for (let b = 0; b < m.segBlocks; ++b) {
      const n = dv.getUint32(pos, true);
      const rows = dv.getUint32(pos + 4, true);
      const flen = dv.getUint32(pos + 8, true);
      pm.block(body.subarray(pos + 12, pos + 12 + flen), rows, c, h.extended, off, n);
      off += n;
      pos += 12 + flen;
    }
    if (off !== m.segMoves) throw new Error('invalid segment move count');
    const stats = summarizeChunk(c, pm.states, shellLayers);
    const { lod1, lod1Blocks, lod2, lod2Blocks, blockBoxes } = buildChunkGeometry(c, prev);
    if (!stats.hasClearance) c.clearance = new Float32Array(0);
    if (!stats.hasExtruder) c.extruder = new Uint8Array(0);
    if (!stats.hasCp) c.cp = new Uint8Array(0);
    c.de = new Float32Array(0);
    const transfers: Transferable[] = [
      c.pos.buffer, c.type.buffer, c.role.buffer, c.extruder.buffer, c.cp.buffer,
      c.orientation.buffer, c.inverseTime.buffer, c.actual.buffer, c.clearance.buffer,
      c.feed.buffer, c.width.buffer, c.height.buffer, c.mm3.buffer, c.time.buffer,
      c.state.buffer, c.gcode.buffer, c.layer.buffer,
      lod1.buffer, lod1Blocks.buffer, lod2.buffer, lod2Blocks.buffer, blockBoxes.buffer,
      stats.optionIds.buffer, stats.roleTime.buffer, stats.roleFilament.buffer,
    ];
    const unique = Array.from(new Set(transfers));
    (self as unknown as Worker).postMessage(
      { kind: 'decoded', segIndex: m.segIndex, chunk: c, stats, lod1, lod1Blocks, lod2, lod2Blocks, blockBoxes } satisfies SegWorkerOut,
      unique,
    );
  } catch (err) {
    (self as unknown as Worker).postMessage({ kind: 'error', message: String(err instanceof Error ? err.message : err) } satisfies SegWorkerOut);
  }
};
