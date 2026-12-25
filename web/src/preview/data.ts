import { timeInteraction } from '../interaction-metrics';
import { MoveType, ROLE_COUNT, putStates, readStatistics, type Header, type LayerRec, type MoveChunk, type States, type StreamMeta } from './format';
import { updateCachedRanges } from './colors';
import type { FinishedChunk, Merged } from './finish';
import type { WorkerIn, WorkerOut } from './loader.worker';
import { findVisibleLines, type VisibleLines } from './visible-lines';

export const TEX_WIDTH = 4096;
const MARK_BITS = 10, MARK = 1 << MARK_BITS;

export class MergedMoves {
  pairs: Uint32Array[] = [];
  blocks: number[] = [];
  count = 0;
  add(m: Merged) {
    for (let i = 0; i < m.blocks.length; ++i) this.blocks.push(this.count + m.blocks[i]);
    this.pairs.push(m.pairs);
    this.count += m.pairs.length / 2;
  }
}

export class PreviewData {
  sourceUrl?: string;
  header: Header | null = null;
  states: States | null = null;
  n = 0;
  loaded = 0;
  done = false;
  error: string | null = null;
  bytes = 0;
  bytesTotal = 0;
  loadMs = 0;
  layerTableMatches = true;
  meta: StreamMeta = {};
  layers: LayerRec[] = [];
  layerEnd: number[] = [];
  layerTimes: number[] = [];
  colorPrintOptionLayers = new Set<number>();

  pos = new Float32Array(0);
  type = new Uint8Array(0);
  role = new Uint8Array(0);
  extruder = new Uint8Array(0);
  cp = new Uint8Array(0);
  orientation = new Float32Array(0);
  actual = new Float32Array(0);
  clearance = new Float32Array(0);
  feed = new Float32Array(0);
  width = new Float32Array(0);
  height = new Float32Array(0);
  mm3 = new Float32Array(0);
  time = new Float32Array(0);
  state: Uint16Array | Uint32Array = new Uint16Array(0);
  gcode = new Uint32Array(0);
  private marks = new Float64Array(1);
  private lastElapsed = 0;
  slope: Float32Array | null = null;
  private slopeLoaded = 0;
  visibleLines: VisibleLines | null = null;

  lod = new MergedMoves();
  coarse = new MergedMoves();
  chunkEnds: number[] = [];

  roleTime = new Float64Array(ROLE_COUNT);
  roleFilament = new Float64Array(ROLE_COUNT);
  roleFilamentByExtruder: Float64Array[] = [];
  travelTime = 0;
  filamentMm: number[] = [];
  bbox = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  optionIds: number[] = [];

  statistics(record?: Record<string, unknown>) {
    return readStatistics(record?.statistics) ?? this.meta.statistics;
  }

  get rows() {
    return Math.max(1, Math.ceil(this.n / TEX_WIDTH));
  }

  onHeader(h: Header, states: States, total: number) {
    const restarted = !!this.header;
    if (restarted) Object.assign(this, new PreviewData(), { sourceUrl: this.sourceUrl, meta: this.meta });
    this.header = h;
    this.states = states;
    this.n = h.moveCount;
    this.bytesTotal = total;
    const n = h.moveCount;
    this.pos = new Float32Array(this.rows * TEX_WIDTH * 4);
    this.type = new Uint8Array(n);
    this.role = new Uint8Array(n);
    this.extruder = new Uint8Array(n);
    this.cp = new Uint8Array(n);
    this.orientation = new Float32Array(h.oriented ? n * 3 : 0);
    this.actual = new Float32Array(h.extended ? n : 0);
    this.clearance = new Float32Array(h.extended ? n : 0);
    this.feed = new Float32Array(n);
    this.width = new Float32Array(n);
    this.height = new Float32Array(n);
    this.mm3 = new Float32Array(n);
    this.time = new Float32Array(n);
    this.state = h.stateCount > 65536 ? new Uint32Array(n) : new Uint16Array(n);
    this.gcode = new Uint32Array(n);
    this.marks = new Float64Array((n >> MARK_BITS) + 1);
    if (restarted) updateCachedRanges(this);
  }

  onChunk(c: MoveChunk, { layers, lod, coarse }: FinishedChunk) {
    const finishTiming = timeInteraction('preview-chunk');
    const s = c.start;
    this.pos.set(c.pos, s * 4);
    this.type.set(c.type, s);
    this.role.set(c.role, s);
    this.extruder.set(c.extruder, s);
    this.cp.set(c.cp, s);
    if (c.orientation.length) this.orientation.set(c.orientation, s * 3);
    if (c.actual.length) {
      this.actual.set(c.actual, s);
      this.clearance.set(c.clearance, s);
    }
    this.feed.set(c.feed, s);
    this.width.set(c.width, s);
    this.height.set(c.height, s);
    this.mm3.set(c.mm3, s);
    this.time.set(c.time, s);
    this.state.set(c.state, s);
    this.gcode.set(c.gcode, s);
    this.loaded = s + c.count;
    this.chunkEnds.push(this.loaded);
    this.lod.add(lod);
    this.coarse.add(coarse);
    this.setLayers(layers);
    this.tally(c);
    updateCachedRanges(this);
    finishTiming();
  }

  private tally(c: MoveChunk) {
    const { type, role, extruder, time, layer, de, pos, start } = c, { marks, layerTimes, roleTime, roleFilament } = this, { min, max } = this.bbox;
    let elapsed = this.lastElapsed, travel = this.travelTime, at = -1, layerTime = 0;
    let x0 = min[0], y0 = min[1], z0 = min[2], x1 = max[0], y1 = max[1], z1 = max[2];
    for (let i = start ? 0 : 1; i < c.count; ++i) {
      const t = type[i] & 0x7f, dt = time[i];
      elapsed += dt;
      if (!((start + i) & (MARK - 1))) marks[(start + i) >> MARK_BITS] = elapsed;
      if (layer[i] !== at) {
        if (at >= 0) layerTimes[at] = layerTime;
        at = layer[i];
        layerTime = layerTimes[at] ?? 0;
      }
      layerTime += dt;
      if (t === MoveType.Extrude) {
        const r = role[i], x = pos[i * 4], y = pos[i * 4 + 1], z = pos[i * 4 + 2];
        roleTime[r] += dt;
        if (!(type[i] & 0x80)) {
          const e = extruder[i];
          roleFilament[r] += de[i];
          (this.roleFilamentByExtruder[e] ??= new Float64Array(ROLE_COUNT))[r] += de[i];
          this.filamentMm[e] = (this.filamentMm[e] ?? 0) + de[i];
        }
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        if (z < z0) z0 = z;
        if (z > z1) z1 = z;
      } else if (t === MoveType.Travel) travel += dt;
      else if (t >= MoveType.Retract && t <= MoveType.CustomGCode) {
        this.optionIds.push(start + i);
        if (t === MoveType.PausePrint || t === MoveType.CustomGCode) this.colorPrintOptionLayers.add(at);
      }
    }
    if (at >= 0) layerTimes[at] = layerTime;
    this.lastElapsed = elapsed;
    this.travelTime = travel;
    this.bbox = { min: [x0, y0, z0], max: [x1, y1, z1] };
  }

  elapsed(i: number): number {
    const k = Math.max(0, Math.min(i, this.loaded - 1)) >> MARK_BITS;
    let t = this.marks[k] ?? 0;
    for (let v = k * MARK + 1; v <= i && v < this.loaded; ++v) t += this.time[v];
    return t;
  }

  moveAt(t: number): number {
    const last = Math.max(1, this.loaded - 1);
    let lo = 0, hi = last >> MARK_BITS;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.marks[mid] < t) lo = mid; else hi = mid - 1;
    }
    let v = lo * MARK, sum = this.marks[lo];
    while (v < last && (!v || sum < t)) sum += this.time[++v];
    return v;
  }

  layerAt(i: number): number {
    const { layers } = this;
    let lo = 0, hi = layers.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (layers[mid].first <= i) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  setLayers(layers: LayerRec[]) {
    this.layers = layers;
    this.layerEnd = layers.map((_, i) => (i + 1 < layers.length ? layers[i + 1].first : this.loaded));
  }

  layerSpan(lo: number, hi: number): [number, number] {
    if (!this.layers.length) return [1, 1];
    return [this.layers[lo].first, this.layerEnd[hi]];
  }

  totalTime(mode = 0): number {
    const t = this.meta.estimated_times?.[mode]?.time;
    if (typeof t === 'number' && Number.isFinite(t)) return t;
    let sum = 0;
    for (const v of this.layerTimes) sum += v ?? 0;
    return sum;
  }

  computeVisibleLines() {
    if (this.done) this.visibleLines ??= findVisibleLines(this);
    return this.visibleLines;
  }

  computeSlope() {
    if (this.slope && this.slopeLoaded === this.loaded) return;
    this.slopeLoaded = this.loaded;
    const st = this.states!;
    const out = new Float32Array(this.n);
    const CELL = 0.5;
    const groups = new Map<string, number[]>();
    for (let i = 1; i < this.loaded; ++i) {
      if ((this.type[i] & 0x7f) !== MoveType.Extrude) continue;
      const s = this.state[i];
      if (st.shell[s] === 0xff) continue;
      const key = `${st.label[s]}|${st.patch[s]}|${st.shell[s]}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = []));
      g.push(i);
    }
    for (const ids of groups.values()) {
      const grid = new Map<number, [number, number]>();
      const cell = (x: number, y: number) => Math.round(x / CELL) * 100003 + Math.round(y / CELL);
      for (const i of ids) {
        const k = cell(this.pos[i * 4], this.pos[i * 4 + 1]);
        const c = grid.get(k);
        if (c) { c[0] += this.pos[i * 4 + 2]; c[1]++; } else grid.set(k, [this.pos[i * 4 + 2], 1]);
      }
      const z = (cx: number, cy: number) => {
        const c = grid.get(cx * 100003 + cy);
        return c ? c[0] / c[1] : NaN;
      };
      for (const i of ids) {
        const cx = Math.round(this.pos[i * 4] / CELL), cy = Math.round(this.pos[i * 4 + 1] / CELL);
        let gx = NaN, gy = NaN;
        for (let r = 1; r <= 3 && (Number.isNaN(gx) || Number.isNaN(gy)); ++r) {
          if (Number.isNaN(gx)) {
            const a = z(cx + r, cy), b = z(cx - r, cy), c0 = z(cx, cy);
            gx = !Number.isNaN(a) && !Number.isNaN(b) ? (a - b) / (2 * r * CELL) : !Number.isNaN(a) ? (a - c0) / (r * CELL) : !Number.isNaN(b) ? (c0 - b) / (r * CELL) : NaN;
          }
          if (Number.isNaN(gy)) {
            const a = z(cx, cy + r), b = z(cx, cy - r), c0 = z(cx, cy);
            gy = !Number.isNaN(a) && !Number.isNaN(b) ? (a - b) / (2 * r * CELL) : !Number.isNaN(a) ? (a - c0) / (r * CELL) : !Number.isNaN(b) ? (c0 - b) / (r * CELL) : NaN;
          }
        }
        const g = Math.hypot(Number.isNaN(gx) ? 0 : gx, Number.isNaN(gy) ? 0 : gy);
        out[i] = (Math.atan(g) * 180) / Math.PI;
      }
    }
    this.slope = out;
  }
}

export interface LoadHandlers {
  header(d: PreviewData): void;
  chunk(d: PreviewData, start: number, count: number): void;
  done(d: PreviewData): void;
  error(d: PreviewData, message: string): void;
}

export function supportGrams(d: PreviewData | null, total: number | null): number | null {
  if (!d?.done) return null;
  const mm = d.roleFilament[14] + d.roleFilament[15] + d.roleFilament[16];
  const all = d.filamentMm.reduce((a, b) => a + (b ?? 0), 0);
  return mm <= 0 ? 0 : total != null && all > 0 ? (total * mm) / all : null;
}

const spawnLoader = () => new Worker(new URL('./loader.worker.ts', import.meta.url), { type: 'module' });
let spare: Worker | null = null;
export function prewarmMovesLoader() {
  try { spare ??= spawnLoader(); } catch {  }
}

export function loadMoves(src: WorkerIn, on: LoadHandlers, colours?: string[]): { data: PreviewData; cancel(): void } {
  const d = new PreviewData();
  if (colours?.length) d.meta = { ...d.meta, extruder_colors: colours };
  d.sourceUrl = src.url?.split('?')[0];
  let worker: Worker;
  try {
    worker = spare ?? spawnLoader();
    spare = null;
  } catch (err) {
    d.error = String(err instanceof Error ? err.message : err);
    queueMicrotask(() => on.error(d, d.error!));
    return { data: d, cancel() {} };
  }
  let active = true, port: MessagePort | null = null;
  const wake = (e: Event) => { if (e.type === 'online' || !document.hidden) worker.postMessage({ kind: 'wake' }); };
  const cancel = () => {
    active = false;
    window.removeEventListener('online', wake);
    document.removeEventListener('visibilitychange', wake);
    port?.close();
    worker.terminate();
  };
  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', wake);
  const fail = (message: string) => {
    if (!active) return;
    d.error = message;
    cancel();
    on.error(d, message);
  };
  worker.onerror = (e) => { e.preventDefault(); fail(e.message || 'Oops! The 3D preview worker stopped'); };
  worker.onmessageerror = () => fail('Oops! Couldn\'t load the preview data into the 3D viewer');
  let frameWork = 0, frameWatched = false;
  const receive = (e: MessageEvent<WorkerOut>) => {
    if (!active) return;
    try {
      const m = e.data;
      if (m.kind === 'header') {
        port?.close();
        port = m.port;
        port.onmessage = receive;
        d.onHeader(m.header, m.states, m.bytesTotal);
        on.header(d);
      } else if (m.kind === 'chunk') {
        const t0 = performance.now();
        if (m.states) putStates(d.states!, m.states, m.statesAt);
        d.onChunk(m.chunk, m);
        d.bytes = m.bytes;
        on.chunk(d, m.chunk.start, m.chunk.count);
        frameWork += performance.now() - t0;
        if (!frameWatched) {
          frameWatched = true;
          requestAnimationFrame(() => { frameWatched = false; frameWork = 0; });
        }
        const from = port;
        let ready = false;
        const ack = () => { if (active && !ready) { ready = true; from?.postMessage(m.chunk.buffer, [m.chunk.buffer]); } };
        if (frameWork < 8 || document.hidden) ack();
        else {
          const timer = setTimeout(ack, 32);
          requestAnimationFrame(() => { clearTimeout(timer); ack(); });
        }
      } else if (m.kind === 'done') {
        d.meta = colours?.length && !m.meta.extruder_colors?.length ? { ...m.meta, extruder_colors: colours } : m.meta;
        d.setLayers(m.layers);
        d.loadMs = m.ms;
        d.bytes = m.bytes;
        d.layerTableMatches = m.layerTableMatches;
        d.done = true;
        on.done(d);
        cancel();
      } else {
        fail(m.message);
      }
    } catch (err) { fail(String(err instanceof Error ? err.message : err)); }
  };
  worker.onmessage = receive;
  try { worker.postMessage(src); } catch (err) {
    queueMicrotask(() => fail(String(err instanceof Error ? err.message : err)));
  }
  return { data: d, cancel };
}
