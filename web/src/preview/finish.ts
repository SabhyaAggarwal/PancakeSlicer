import { BLOCK, CHUNK, MoveType, type LayerRec, type MoveChunk, type StreamMeta, type States } from './format';

const LOD_TOLERANCE = 0.05;
const COARSE_TOLERANCE = 0.2;
const CUSTOM_ROLE = 18;

export interface Merged { pairs: Uint32Array; blocks: Uint32Array }
export interface FinishedChunk { layers: LayerRec[]; lod: Merged; coarse: Merged }

const word = new Uint32Array(1), real = new Float32Array(word.buffer);
function half(v: number): number {
  real[0] = v;
  const x = word[0], sign = (x >>> 16) & 0x8000;
  let exp = ((x >>> 23) & 0xff) - 127 + 15, mant = x & 0x7fffff;
  if (exp <= 0) return sign;
  if (exp >= 31) return sign | 0x7c00;
  mant += 0x1000;
  if (mant & 0x800000) { mant = 0; ++exp; }
  return sign | (exp << 10) | (mant >> 13);
}

const near = (a: number, b: number) => a === b || Math.abs(a - b) <= 0.05 * Math.max(Math.abs(a), Math.abs(b));
const sameClearance = (a: number, b: number) => (Number.isNaN(a) ? Number.isNaN(b) : Math.abs(a - b) <= 0.05);

export class Finisher {
  private layers: LayerRec[] = [];
  private layerOf = -1;
  private lastShell = 0xff;
  private topZ: number[] = [];
  private px = new Float64Array(CHUNK + 1);
  private py = new Float64Array(CHUNK + 1);
  private pz = new Float64Array(CHUNK + 1);
  private pairs = [new Uint32Array(CHUNK * 2), new Uint32Array(CHUNK * 2)];
  private stack = new Int32Array(CHUNK * 2 + 4);
  private keep = new Uint8Array(CHUNK + 1);

  constructor(readonly states: States, private shellLayers: boolean) {}

  chunk(c: MoveChunk): FinishedChunk {
    this.place(c);
    this.beads(c);
    const [lod, coarse] = this.merge(c);
    return { layers: this.layers.map((l) => ({ ...l })), lod, coarse };
  }

  private place(c: MoveChunk) {
    const { layers, topZ, shellLayers } = this, { printZ, shell: shells } = this.states, { layer, type: types, role, state, pos, start } = c;
    let i = 0;
    if (!start) layer[i++] = 0;
    let last = layers[layers.length - 1];
    for (; i < c.count; ++i) {
      const id = layer[i], st = state[i], shell = shells[st], extrude = (types[i] & 0x7f) === MoveType.Extrude;
      let z = printZ[st] ?? 0;
      if (z <= 0 && extrude && shell === 0xff) z = pos[i * 4 + 2];
      const extruded = extrude && role[i] !== CUSTOM_ROLE, curved = shellLayers && shell !== 0xff;
      if (!last || this.layerOf !== id || curved && shell !== this.lastShell) {
        const at = extruded ? pos[i * 4 + 2] : 0;
        last = { id: shellLayers ? layers.length : id, first: start + i, z: curved ? at : z };
        layers.push(last);
        topZ.push(at);
        this.layerOf = id;
      } else {
        if (curved ? extruded && pos[i * 4 + 2] > last.z : z > last.z) last.z = curved ? pos[i * 4 + 2] : z;
        if (extruded) topZ[topZ.length - 1] = pos[i * 4 + 2];
      }
      if (curved) this.lastShell = shell;
      layer[i] = layers.length - 1;
    }
  }

  private beads(c: MoveChunk) {
    const out = new Uint32Array(c.pos.buffer, c.pos.byteOffset, c.pos.length), { width, height, count } = c;
    let w = NaN, h = NaN, packed = 0;
    for (let i = 0; i < count; ++i) {
      if (width[i] !== w || height[i] !== h) {
        w = width[i];
        h = height[i];
        packed = half(h) | half(w) << 16;
      }
      out[i * 4 + 3] = packed;
    }
  }

  private merge(c: MoveChunk): Merged[] {
    const { px, py, pz, pairs } = this;
    const { start, count, pos, type, role, extruder, cp, orientation, layer, state, feed, width, height, mm3, actual, clearance } = c;
    for (let i = 0; i < count; ++i) {
      px[i + 1] = pos[i * 4];
      py[i + 1] = pos[i * 4 + 1];
      pz[i + 1] = pos[i * 4 + 2];
    }
    const oriented = orientation.length > 0, extended = actual.length > 0, sizes = [0, 0];
    const blocks = sizes.map(() => new Uint32Array(Math.ceil(count / BLOCK) * 2));
    for (let b0 = 0; b0 < count; b0 += BLOCK) {
      const b1 = Math.min(count, b0 + BLOCK), bi = b0 / BLOCK;
      for (let k = 0; k < 2; ++k) blocks[k][bi * 2] = sizes[k] >> 1;
      let i = b0;
      while (i < b1) {
        const t = type[i] & 0x7f;
        if (t < MoveType.Travel || t > MoveType.Extrude || start + i === 1) { ++i; continue; }
        const r = role[i], e = extruder[i], p = cp[i], l = layer[i], s = state[i], f = feed[i], w = width[i], h = height[i], m = mm3[i];
        let j = i + 1;
        while (j < b1 && (type[j] & 0x7f) === t && feed[j] === f && state[j] === s && layer[j] === l && role[j] === r && extruder[j] === e && cp[j] === p &&
               near(width[j], w) && near(height[j], h) && near(mm3[j], m) &&
               (!oriented || [0, 1, 2].every((k) => Math.abs(orientation[j * 3 + k] - orientation[i * 3 + k]) <= 0.1)) &&
               (!extended || near(actual[j], actual[i]) && sameClearance(clearance[j], clearance[i]))) ++j;
        for (let k = 0; k < 2; ++k) sizes[k] = this.simplify(i, j, start - 1, k ? COARSE_TOLERANCE : LOD_TOLERANCE, pairs[k], sizes[k]);
        i = j;
      }
      for (let k = 0; k < 2; ++k) blocks[k][bi * 2 + 1] = sizes[k] >> 1;
    }
    px[0] = px[count];
    py[0] = py[count];
    pz[0] = pz[count];
    return pairs.map((all, k) => ({ pairs: all.slice(0, sizes[k]), blocks: blocks[k] }));
  }

  private simplify(from: number, to: number, base: number, tolerance: number, out: Uint32Array, size: number): number {
    const { px, py, pz, stack, keep } = this;
    keep.fill(0, from, to);
    let n = 0;
    stack[n++] = from;
    stack[n++] = to;
    while (n) {
      const e = stack[--n], s = stack[--n];
      if (e - s < 2) continue;
      const ax = px[s], ay = py[s], az = pz[s], dx = px[e] - ax, dy = py[e] - ay, dz = pz[e] - az;
      const l2 = dx * dx + dy * dy + dz * dz;
      let worst = -1, wd = tolerance * tolerance;
      for (let v = s + 1; v < e; ++v) {
        const qx = px[v] - ax, qy = py[v] - ay, qz = pz[v] - az;
        let t = l2 > 0 ? (qx * dx + qy * dy + qz * dz) / l2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = qx - t * dx, ey = qy - t * dy, ez = qz - t * dz, d = ex * ex + ey * ey + ez * ez;
        if (d > wd) { wd = d; worst = v; }
      }
      if (worst < 0) continue;
      keep[worst] = 1;
      stack[n++] = s;
      stack[n++] = worst;
      stack[n++] = worst;
      stack[n++] = e;
    }
    let last = from;
    for (let v = from + 1; v <= to; ++v)
      if (v === to || keep[v]) {
        out[size++] = base + last;
        out[size++] = base + v;
        last = v;
      }
    return size;
  }

  end(fileLayers: LayerRec[], meta: StreamMeta): { layers: LayerRec[]; layerTableMatches: boolean } {
    const { layers, topZ } = this;
    const matches = fileLayers.length === layers.length && fileLayers.every((l, i) => l.id === layers[i].id && l.first === layers[i].first);
    const final = matches ? fileLayers : layers;
    if (!meta.belt_tilt_angle && final.some((l, i) => i > 0 && final[i - 1].z >= l.z)) final.forEach((l, i) => (l.z = topZ[i]));
    return { layers: final, layerTableMatches: matches };
  }
}
