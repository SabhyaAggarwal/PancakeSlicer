import { allocStates, type Header, type LayerRec, type MoveChunk, type States } from './format';

const HISTORY = 1 << 16, MASK = HISTORY - 1, NUM = 160, KEYS = 1 << 16, NONE = -(2 ** 30);
const CURVE = 1, SCALED = 2, REVERSE = 4, CORNER = 8;
const BEAD_CORNER = 0.21460183660255172, FEED_UNIT = 0.01666666753590107;
const MAX_ROWS = 16384;

const word = new Uint32Array(1), real = new Float32Array(word.buffer);
const toFloat = (v: number) => { word[0] = v; return real[0]; };
const toBits = (v: number) => { real[0] = v; return word[0]; };
const round = (v: number) => Math.floor(v + 0.5);
const bitLength = (v: number) => 32 - Math.clz32(v);
const cellOf = (a: number, b: number) => (Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca77)) >>> 14;
const extrusion = (v: number) => (Math.abs(v) < 2 ** 29 ? round(v) : 0);
const whole = (v: number, scale: number, unit: number) => {
  const x = Math.floor((v / unit) * scale + 0.5);
  return Math.abs(x) < 2 ** 29 ? x : 0;
};

class Recent {
  v = new Uint32Array(63);
  n = 0;
  reset() {
    this.v.fill(0);
    this.n = 0;
  }
  at(k: number) {
    const v = this.v, value = v[k];
    for (; k > 0; --k) v[k] = v[k - 1];
    v[0] = value;
    return value;
  }
  add(value: number) {
    const v = this.v;
    let k = this.n < 63 ? this.n++ : 62;
    for (; k > 0; --k) v[k] = v[k - 1];
    v[0] = value;
    return value;
  }
}

class Picks {
  private cost: Int32Array;
  private n: number;
  level = 0;
  constructor(sets: number, n: number) {
    this.cost = new Int32Array(sets * n);
    this.n = n;
  }
  reset() {
    this.cost.fill(0);
    this.level = 0;
  }
  best(set: number) {
    const cost = this.cost, n = this.n, at = set * n;
    let b = 0, bv = cost[at];
    for (let k = 1; k < n; ++k) {
      const cv = cost[at + k];
      if (cv < bv) { b = k; bv = cv; }
    }
    const lv = bv >> 7;
    this.level = lv < 15 ? lv : 15;
    return b;
  }
  learn(set: number, k: number, miss: number) {
    const cost = this.cost, at = set * this.n + k;
    cost[at] += (((32 - Math.clz32(miss)) << 7) - cost[at]) >> 2;
  }
  first(set: number, a: number, b: number) {
    const at = set * this.n;
    return this.cost[at + a] < this.cost[at + b];
  }
}

export class PackedMoves {
  readonly states: States;
  stateCount = 0;
  private probs: Uint32Array;
  private buf: Uint8Array = new Uint8Array(0);
  private pos = 0;
  private rWidth = 0;
  private rCode = 0;
  private c;
  private mode: number;
  private defs: Uint32Array;
  private defFloats: Float32Array;
  private count = 0;
  private hx = new Int32Array(HISTORY);
  private hy = new Int32Array(HISTORY);
  private hz = new Int32Array(HISTORY);
  private hde = new Int32Array(HISTORY);
  private hflags = new Uint32Array(HISTORY);
  private hw = new Uint32Array(HISTORY);
  private hh = new Uint32Array(HISTORY);
  private hf = new Uint32Array(HISTORY);
  private hline = new Uint32Array(HISTORY);
  private hmm3 = new Uint32Array(HISTORY);
  private hv = new Uint32Array(HISTORY);
  private sequences = new Int32Array(1 << 18);
  private corners = new Int32Array(1 << 18);
  private match = -1;
  private matched = 0;
  private trail = 0;

  private prLine = 0;
  private prFlags = 0;
  private prLayer = 0;
  private prState = 0;
  private prFeed = 0;
  private prWidth = 0;
  private prHeight = 0;
  private prMm3 = 0;
  private prX = 0;
  private prY = 0;
  private prZ = 0;
  private prDe = 0;
  private beforeFlags = 0;
  private prevBead = 0;
  private prevBeadW = 0;
  private prevBeadH = 0;

  private d0 = 0; private d1 = 0; private d2 = 0;
  private d3 = 0; private d4 = 0;
  private d6 = 0; private d7 = 0;
  private d9 = 0; private d10 = 0;
  private lastZ = 0;
  private xyPick = new Picks(16, 9);
  private minorPick = new Picks(16, 5);
  private zPick = new Picks(32, 4);
  private twinPick = new Picks(1, 2);
  private guess = new Int32Array(18);
  private side = new Int32Array(5);
  private lift = new Int32Array(4);
  private recentFlags = new Recent();
  private recentState = new Recent();
  private recentDef = Array.from({ length: 8 }, () => new Recent());
  private recentV0 = new Recent();
  private recentV1 = new Recent();
  private recentV2 = new Recent();
  private recentRetract = new Recent();
  private recentFlow = new Recent();
  private keyed0 = new Uint32Array(KEYS);
  private keyed1 = new Uint32Array(KEYS);
  private keyed2 = new Uint32Array(KEYS);
  private keyed3 = new Uint32Array(KEYS);
  private cap0 = 0;
  private cap1 = 0;
  private flow = new Float64Array(32);
  private area = 2.405281875;
  private jx = 9;
  private jz = 0;
  private je = 0;
  private zAccel = 1e9;
  private lastX = 0;
  private lastY = 0;
  private v = 0;
  private clear = NONE;
  private lastClear = 0;

  private rLine = new Uint32Array(MAX_ROWS);
  private rFlags = new Uint32Array(MAX_ROWS);
  private rLayer = new Uint32Array(MAX_ROWS);
  private rState = new Uint32Array(MAX_ROWS);
  private rFeed = new Uint32Array(MAX_ROWS);
  private rWidthA = new Uint32Array(MAX_ROWS);
  private rHeight = new Uint32Array(MAX_ROWS);
  private rMm3 = new Uint32Array(MAX_ROWS);
  private rX = new Int32Array(MAX_ROWS);
  private rY = new Int32Array(MAX_ROWS);
  private rZ = new Int32Array(MAX_ROWS);
  private rDe = new Int32Array(MAX_ROWS);
  private rTwin = new Int32Array(MAX_ROWS);

  private pSpeed = new Float64Array(MAX_ROWS);
  private pAccel = new Float64Array(MAX_ROWS);
  private pLength = new Float64Array(MAX_ROWS);
  private pSafe = new Float64Array(MAX_ROWS);
  private pCruise = new Float64Array(MAX_ROWS);
  private pSmooth = new Float64Array(MAX_ROWS);
  private pX = new Float64Array(MAX_ROWS);
  private pY = new Float64Array(MAX_ROWS);
  private pZ = new Float64Array(MAX_ROWS);
  private pE = new Float64Array(MAX_ROWS);
  private pJx = new Float64Array(MAX_ROWS);
  private pJz = new Float64Array(MAX_ROWS);
  private pJe = new Float64Array(MAX_ROWS);
  private limits = new Float64Array(MAX_ROWS);
  private energy = new Float64Array(MAX_ROWS);
  private at0 = 0;
  private at1 = 0;
  private stops = 0;
  private took = 0;

  constructor(h: Header) {
    this.mode = h.mode ?? 0;
    const n = h.stateCount;
    this.defs = new Uint32Array((n + 1) * 8);
    this.defFloats = new Float32Array(this.defs.buffer);
    this.states = allocStates(n);
    let total = 0;
    const at = (length: number) => (total += length) - length;
    this.c = {
      match: at(64), flags: at(256 * 64), tool: at(16), major: at(9 * 16 * NUM), minor: at(5 * 32 * NUM), z: at(64 * NUM),
      layer: at(2 * NUM), line: at(16 * 64 * NUM), stateSame: at(64), stateKey: at(2), stateNew: at(2), stateRecent: at(64),
      defSame: at(8), defRecent: at(8 * 64), defWhole: at(8), defNum: at(8 * NUM),
      valueSame: at(3 * 256), valueRecent: at(3 * 2 * 64), valueWhole: at(3), valueNum: at(3 * NUM),
      capped: at(2), capNum: at(NUM), deMatch: at(17 * NUM), de: at(16 * NUM), wipe: at(2 * NUM),
      retract: at(256 * 64), retractNum: at(16 * NUM), flow: at(3), flowSkew: at(NUM), flowKept: at(16), flowRecent: at(64),
      speed: at(2048 * NUM), idle: at(16 * NUM), kind: at(16), cruise: at(NUM), placed: at(1), inner: at(NUM), place: at(NUM),
      time: at(16 * NUM), clearSame: at(64), clearNone: at(1), clearNum: at(2 * NUM),
      layerID: at(NUM), layerFirst: at(NUM), layerWhole: at(1), layerZ: at(NUM), meta: at(256),
    };
    this.probs = new Uint32Array(total).fill(32768 << 4);
  }

  loadStates(dv: DataView, offset: number, count: number) {
    const defs = this.defs, f = this.defFloats, s = this.states;
    for (let id = 0, o = offset; id < count; ++id, o += 32) {
      const at = id * 8;
      for (let k = 0; k < 8; ++k) defs[at + k] = dv.getUint32(o + k * 4, true);
      s.fan[id] = f[at]; s.temp[id] = f[at + 1]; s.pa[id] = f[at + 2]; s.accel[id] = f[at + 3]; s.jerk[id] = f[at + 4]; s.printZ[id] = f[at + 5];
      s.label[id] = defs[at + 6];
      s.shell[id] = defs[at + 7];
      s.band[id] = defs[at + 7] >>> 8;
      s.patch[id] = defs[at + 7] >>> 16;
    }
    this.stateCount = count;
  }

  resetSegment(seedDv?: DataView, seedOff = 0) {
    this.probs.fill(32768 << 4);
    this.hx.fill(0); this.hy.fill(0); this.hz.fill(0); this.hde.fill(0);
    this.hflags.fill(0); this.hw.fill(0); this.hh.fill(0); this.hf.fill(0);
    this.hline.fill(0); this.hmm3.fill(0); this.hv.fill(0);
    this.sequences.fill(0); this.corners.fill(0);
    this.keyed0.fill(0); this.keyed1.fill(0); this.keyed2.fill(0); this.keyed3.fill(0);
    this.count = 0; this.match = -1; this.matched = 0; this.trail = 0;
    this.d0 = this.d1 = this.d2 = this.d3 = this.d4 = this.d6 = this.d7 = this.d9 = this.d10 = 0;
    this.lastZ = 0;
    this.xyPick.reset();
    this.minorPick.reset();
    this.zPick.reset();
    this.twinPick.reset();
    this.recentFlags.reset(); this.recentState.reset();
    for (let i = 0; i < 8; ++i) this.recentDef[i].reset();
    this.recentV0.reset(); this.recentV1.reset(); this.recentV2.reset();
    this.recentRetract.reset(); this.recentFlow.reset();
    this.cap0 = 0; this.cap1 = 0;
    this.prevBead = 0; this.prevBeadW = 0; this.prevBeadH = 0;
    this.flow.fill(0);
    this.jx = 9; this.jz = 0; this.je = 0; this.zAccel = 1e9;
    this.lastX = 0; this.lastY = 0;
    if (seedDv) {
      this.prLine = seedDv.getUint32(seedOff, true);
      this.prFlags = seedDv.getUint32(seedOff + 4, true);
      this.prLayer = seedDv.getUint32(seedOff + 8, true);
      this.prState = seedDv.getUint32(seedOff + 12, true);
      this.prFeed = seedDv.getUint32(seedOff + 16, true);
      this.prWidth = seedDv.getUint32(seedOff + 20, true);
      this.prHeight = seedDv.getUint32(seedOff + 24, true);
      this.prMm3 = seedDv.getUint32(seedOff + 28, true);
      this.prX = seedDv.getInt32(seedOff + 32, true);
      this.prY = seedDv.getInt32(seedOff + 36, true);
      this.prZ = seedDv.getInt32(seedOff + 40, true);
      this.prDe = seedDv.getInt32(seedOff + 44, true);
      this.v = seedDv.getInt32(seedOff + 48, true);
      this.clear = seedDv.getInt32(seedOff + 52, true);
      this.lastClear = seedDv.getInt32(seedOff + 56, true);
      this.area = seedDv.getFloat64(seedOff + 60, true);
      this.beforeFlags = this.prFlags;
    } else {
      this.prLine = this.prFlags = this.prLayer = this.prState = 0;
      this.prFeed = this.prWidth = this.prHeight = this.prMm3 = 0;
      this.prX = this.prY = this.prZ = this.prDe = 0;
      this.beforeFlags = 0;
      this.v = 0;
      this.clear = NONE;
      this.lastClear = 0;
      this.area = 2.405281875;
    }
  }

  private open(body: Uint8Array) {
    this.buf = body;
    this.rWidth = 0xffffffff;
    this.rCode = ((body[0] << 24) | (body[1] << 16) | (body[2] << 8) | body[3]) >>> 0;
    this.pos = 4;
  }

  private close() {
    if (this.pos > this.buf.length) throw new Error('invalid packed moves (length)');
  }

  private bit(at: number): number {
    const probs = this.probs, s = probs[at];
    let p = s >>> 4, n = s & 15, width = this.rWidth, code = this.rCode, b = 0;
    const bound = Math.imul(width >>> 12, p >>> 4 || 1) >>> 0;
    if (n < 4) ++n;
    if (code < bound) {
      width = bound;
      p += (65535 - p) >> n;
    } else {
      code = (code - bound) >>> 0;
      width = (width - bound) >>> 0;
      p -= p >> n;
      b = 1;
    }
    probs[at] = (p << 4) | n;
    if (width < 0x1000000) {
      const buf = this.buf;
      let pos = this.pos;
      do {
        width = (width << 8) >>> 0;
        code = ((code << 8) | buf[pos++]) >>> 0;
      } while (width < 0x1000000);
      this.pos = pos;
    }
    this.rWidth = width;
    this.rCode = code;
    return b;
  }

  private raw(n: number): number {
    let high = 0;
    if (n > 12) {
      high = this.raw(n - 12) * 4096;
      n = 12;
    }
    if (!n) return 0;
    let width = this.rWidth >>> n;
    let code = this.rCode;
    const maxV = (1 << n) - 1;
    let v = (code / width) >>> 0;
    if (v > maxV) v = maxV;
    code = (code - v * width) >>> 0;
    if (width < 0x1000000) {
      const buf = this.buf;
      let pos = this.pos;
      do {
        width = (width << 8) >>> 0;
        code = ((code << 8) | buf[pos++]) >>> 0;
      } while (width < 0x1000000);
      this.pos = pos;
    }
    this.rWidth = width;
    this.rCode = code;
    return high + v;
  }

  private walk(at: number, n: number): number {
    const probs = this.probs, buf = this.buf;
    let width = this.rWidth, code = this.rCode, pos = this.pos, node = 1;
    for (; n > 0; --n) {
      const k = at + node, s = probs[k], p = s >>> 4;
      const r = (s & 15) < 4 ? (s & 15) + 1 : 4;
      const bound = Math.imul(width >>> 12, p >>> 4 || 1) >>> 0;
      node <<= 1;
      if (code < bound) {
        width = bound;
        probs[k] = ((p + ((65535 - p) >> r)) << 4) | r;
      } else {
        code = (code - bound) >>> 0;
        width = (width - bound) >>> 0;
        probs[k] = ((p - (p >> r)) << 4) | r;
        node |= 1;
      }
      if (width < 0x1000000) {
        do {
          width = (width << 8) >>> 0;
          code = ((code << 8) | buf[pos++]) >>> 0;
        } while (width < 0x1000000);
      }
    }
    this.rWidth = width;
    this.rCode = code;
    this.pos = pos;
    return node;
  }

  private tree(at: number, n: number): number {
    return this.walk(at, n) - (1 << n);
  }

  private num(at: number): number {
    if (!this.bit(at)) return 0;
    const l = this.walk(at, 5) - 32;
    const k = l < 2 ? l : 2;
    const top = this.walk(at + 32 + l * 4, k);
    const rem = l - k;
    if (l < 30) {
      const v = rem > 0 ? (top << rem) | this.raw(rem) : top;
      return (v >>> 1) ^ -(v & 1);
    }
    const v = top * 2 ** rem + this.raw(rem);
    return v & 1 ? -((v + 1) / 2) : v / 2;
  }

  private geometry(ri: number) {
    const c = this.c;
    const prFlags = this.prFlags, prX = this.prX, prY = this.prY, prZ = this.prZ;
    const pt = prFlags & 15, bt = this.beforeFlags & 15;
    let same = 0, q = 0, o = 0, dx = 0, dy = 0, dz = 0;
    if (this.match >= 0) {
      q = this.match & MASK;
      o = (this.match - 1) & MASK;
      dx = this.hx[q] - this.hx[o];
      dy = this.hy[q] - this.hy[o];
      dz = this.hz[q] - this.hz[o];
      const ml = bitLength(this.matched);
      same = this.bit(c.match + this.trail * 8 + (ml < 7 ? ml : 7));
      this.trail = ((this.trail << 1) | same) & 7;
      if (same) ++this.matched;
      else {
        this.matched = 0;
        if (!this.trail) this.match = -1;
      }
    }
    let kind = this.hflags[q] & 0xffff;
    if (!same) {
      const k = this.tree(c.flags + (pt * 16 + bt) * 64, 6);
      kind = k < 63 ? this.recentFlags.at(k) : this.recentFlags.add(this.raw(16));
    }
    const t = kind & 15;
    const flags = ((this.bit(c.tool + t) ? this.raw(16) << 16 : prFlags & 0xffff0000) | kind) >>> 0;
    const twin = same ? q : -1;
    if (!same) {
      const cell = cellOf(prX >> 8, prY >> 8);
      const g = this.guess;
      g[8] = g[9] = g[10] = g[11] = 0;
      let nx = 0, ny = 0;
      const ax = this.d0, ay = this.d1, bx = this.d3, by = this.d4;
      g[2] = ax; g[3] = ay;
      g[4] = -bx; g[5] = -by;
      g[6] = bx; g[7] = by;
      const la = Math.sqrt(ax * ax + ay * ay), lb = Math.sqrt(bx * bx + by * by);
      if (la > 0 && lb > 0) {
        const inv = 1 / (la * lb);
        const rx = (ax * bx + ay * by) * inv, ry = (ay * bx - ax * by) * inv;
        g[8] = Math.floor(ax * rx - ay * ry + 0.5);
        g[9] = Math.floor(ax * ry + ay * rx + 0.5);
      }
      const cn = this.corners[cell];
      const near = cn > 0 && cn < this.count && cn > this.count - HISTORY + 2 ? cn : 0;
      if (near > 0) {
        const j = near & MASK, i = (near - 1) & MASK;
        g[10] = this.hx[j] - prX;
        g[11] = this.hy[j] - prY;
        nx = this.hx[j] - this.hx[i];
        ny = this.hy[j] - this.hy[i];
      }
      g[12] = -this.d9; g[13] = -this.d10;
      g[14] = this.d9; g[15] = this.d10;
      g[16] = dx; g[17] = dy;
      const xyPick = this.xyPick, sel = xyPick.best(t);
      const a = Math.abs(by) > Math.abs(bx) ? 1 : 0, b = 1 - a;
      const miss = this.num(c.major + (sel * 16 + xyPick.level) * NUM);
      const da = g[sel * 2 + a] + miss;
      const side = this.side;
      side[0] = g[sel * 2 + b];
      side[1] = side[2] = side[3] = side[4] = 0;
      let wa = a ? ay : ax, wb = b ? ay : ax;
      if (wa) { const v = Math.floor((da * wb) / wa + 0.5); if (Math.abs(v) < 2097152) side[1] = v; }
      wa = a ? by : bx; wb = b ? by : bx;
      if (wa) { const v = Math.floor((da * wb) / wa + 0.5); if (Math.abs(v) < 2097152) side[2] = v; }
      wa = a ? this.d10 : this.d9; wb = b ? this.d10 : this.d9;
      if (wa) { const v = Math.floor((da * wb) / wa + 0.5); if (Math.abs(v) < 2097152) side[3] = v; }
      wa = a ? ny : nx; wb = b ? ny : nx;
      if (wa) { const v = Math.floor((da * wb) / wa + 0.5); if (Math.abs(v) < 2097152) side[4] = v; }
      const minorPick = this.minorPick, s = minorPick.best(t);
      const db = side[s] + this.num(c.minor + ((s * 16 + minorPick.level) * 2 + (miss ? 0 : 1)) * NUM);
      for (let k = 0; k < 5; ++k) minorPick.learn(t, k, Math.abs(db - side[k]));
      dx = a ? db : da;
      dy = a ? da : db;
      for (let k = 0; k < 9; ++k) xyPick.learn(t, k, Math.abs(dx - g[k * 2]) + Math.abs(dy - g[k * 2 + 1]));
      const still = !dx && !dy ? 1 : 0, lift = this.lift;
      lift[1] = -this.lastZ;
      lift[2] = this.lastZ;
      lift[3] = 0;
      if (la > 0) {
        const v = Math.floor((this.d2 * Math.sqrt(dx * dx + dy * dy)) / la + 0.5);
        if (Math.abs(v) < 2097152) lift[3] = v;
      }
      const zs = t * 2 + still, zPick = this.zPick, u = zPick.best(zs);
      dz = lift[u] + this.num(c.z + (zPick.level * 4 + still * 2 + (this.d2 ? 1 : 0)) * NUM);
      for (let k = 0; k < 4; ++k) zPick.learn(zs, k, Math.abs(dz - lift[k]));
      this.corners[cell] = this.count;
    }
    const rx = prX + dx, ry = prY + dy, rz = prZ + dz;
    if (dz) this.lastZ = dz;
    const changed = flags !== prFlags ? 1 : 0;
    const layer = this.prLayer + this.num(c.layer + changed * NUM);
    const key = (flags & 15) | (((flags >>> 8) & 31) << 4) | (((flags >>> 16) & 7) << 9);
    const st = this.readState(key, t, changed, same);
    const at = (t * 2 + changed) * 8;
    const width = this.value(0, this.prWidth, same ? this.hw[q] : 0, same ? this.hw[o] : 0, key, at, changed, same, 0);
    const height = this.value(1, this.prHeight, same ? this.hh[q] : 0, same ? this.hh[o] : 0, key, at, changed, same, 0);
    let bead = this.prevBead;
    if (width !== this.prevBeadW || height !== this.prevBeadH) {
      const high = toFloat(height);
      bead = high * (toFloat(width) - high * BEAD_CORNER);
      this.prevBead = bead;
      this.prevBeadW = width;
      this.prevBeadH = height;
    }
    const feed = this.value(2, this.prFeed, same ? this.hf[q] : 0, same ? this.hf[o] : 0, key, at, changed, same, t === 10 && bead > 0 ? bead : 0);
    const diff = (width !== this.prWidth ? 1 : 0) | (height !== this.prHeight ? 2 : 0) | (feed !== this.prFeed ? 4 : 0) | (st !== this.prState ? 8 : 0);
    const line = this.prLine + (same ? this.hline[q] - this.hline[o] : 1) + this.num(c.line + (t * 64 + diff * 4 + changed * 2 + same) * NUM);
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz) / 1000, role = (flags >>> 8) & 31;
    let de = 0, mm3Bits = 0;
    if (t === 10 && l > 0) {
      if (bead <= 0) bead = 1;
      if (same) de = this.hde[q] + this.num(c.deMatch + 16 * NUM);
      else {
        const bl = bitLength(round(l * 1000)) >> 1;
        de = extrusion(((this.flow[role] * bead * l) / this.area) * 1e5) + this.num(c.de + (changed * 8 + (bl < 7 ? bl : 7)) * NUM);
      }
      const by = Math.fround((this.area * de) / 1e5 / l);
      let mm3 = by;
      if (this.bit(c.flow)) {
        mm3 = toFloat(same ? this.hmm3[q] : this.prMm3);
        if (this.bit(c.flow + 1)) {
          mm3 = this.bit(c.flow + 2) ? Math.fround(by * (1 + this.num(c.flowSkew) / 10000)) : toFloat(this.raw(32));
          if (de > 100000 || (de > 2000 && Math.abs(by - mm3) > 0.1 * mm3)) this.area = (mm3 * l) / (de / 1e5);
        }
      }
      mm3Bits = toBits(mm3);
      this.flow[role] = mm3 / bead;
    } else {
      if (same) de = this.hde[q] + this.num(c.deMatch + t * NUM);
      else if (t === 9 && l > 0) {
        let guess = 0;
        const p = Math.sqrt(this.d0 * this.d0 + this.d1 * this.d1);
        if (p > 0 && pt === 9) guess = extrusion((this.prDe * l * 1000) / p);
        de = guess + this.num(c.wipe + (pt === 9 ? NUM : 0));
      } else {
        const k = this.tree(c.retract + (t * 16 + pt) * 64, 6);
        de = k < 63 ? this.recentRetract.at(k) | 0 : this.recentRetract.add(this.num(c.retractNum + t * NUM)) | 0;
      }
      mm3Bits = this.prMm3;
      if (this.bit(c.flowKept + t)) {
        const k = this.tree(c.flowRecent, 6);
        mm3Bits = k < 63 ? this.recentFlow.at(k) : this.recentFlow.add(this.raw(32));
      }
    }
    this.rLine[ri] = line; this.rFlags[ri] = flags; this.rLayer[ri] = layer; this.rState[ri] = st;
    this.rFeed[ri] = feed; this.rWidthA[ri] = width; this.rHeight[ri] = height; this.rMm3[ri] = mm3Bits;
    this.rX[ri] = rx; this.rY[ri] = ry; this.rZ[ri] = rz; this.rDe[ri] = de; this.rTwin[ri] = twin;

    const hi = this.count & MASK;
    this.hx[hi] = rx; this.hy[hi] = ry; this.hz[hi] = rz; this.hde[hi] = de;
    this.hflags[hi] = flags; this.hline[hi] = line; this.hmm3[hi] = mm3Bits;
    this.hw[hi] = width; this.hh[hi] = height; this.hf[hi] = feed;
    this.d10 = this.d7; this.d9 = this.d6;
    this.d7 = this.d4; this.d6 = this.d3;
    this.d4 = this.d1; this.d3 = this.d0;
    this.d0 = dx; this.d1 = dy; this.d2 = dz;
    ++this.count;
    if (this.match >= 0) ++this.match;
    if (this.count >= 4) {
      let h = Math.imul(this.d6, 0x9e3779b1);
      h = Math.imul((h >>> 15) ^ h ^ this.d7, 0x85ebca77);
      h = Math.imul(h ^ this.d3, 0x9e3779b1);
      h = Math.imul((h >>> 15) ^ h ^ this.d4, 0x85ebca77);
      h = Math.imul(h ^ dx, 0x9e3779b1);
      h = Math.imul((h >>> 15) ^ h ^ dy, 0x85ebca77);
      h >>>= 14;
      if (this.match < 0 || !this.matched) {
        const sj = this.sequences[h];
        const j = sj > 0 && sj < this.count && sj > this.count - HISTORY + 2 ? sj : 0;
        if (j > 0 && j !== this.match) {
          this.match = j;
          this.matched = 0;
          this.trail = 7;
        }
      }
      this.sequences[h] = this.count;
    }

    this.beforeFlags = prFlags;
    this.prLine = line; this.prFlags = flags; this.prLayer = layer; this.prState = st;
    this.prFeed = feed; this.prWidth = width; this.prHeight = height; this.prMm3 = mm3Bits;
    this.prX = rx; this.prY = ry; this.prZ = rz; this.prDe = de;
  }

  private readState(key: number, t: number, changed: number, same: number): number {
    const c = this.c, was = this.count === 0 ? 0 : this.prState;
    key = cellOf(was, key) >>> 2;
    let st = was;
    const keyed = this.keyed3;
    if (this.bit(c.stateSame + (changed * 2 + same) * 16 + t)) {
      const k = keyed[key];
      if (k > 0 && k - 1 !== was && !this.bit(c.stateKey + changed)) st = k - 1;
      else if (this.bit(c.stateNew + changed)) {
        const i = this.tree(c.stateRecent, 6);
        st = i < 63 ? this.recentState.at(i) : this.recentState.add(this.raw(32));
        if (st >= this.stateCount) throw new Error('invalid packed moves (state)');
      } else {
        const id = this.stateCount++;
        if (id >= this.states.fan.length) throw new Error('invalid packed moves (states)');
        this.recentState.add(id);
        st = id;
        this.define(id, was);
      }
    }
    keyed[key] = st + 1;
    return st;
  }

  private define(id: number, was: number) {
    const { c, defs, defFloats: f, states: s } = this, at = id * 8, from = was * 8;
    for (let k = 0; k < 8; ++k) {
      let v = id ? defs[from + k] : 0;
      if (this.bit(c.defSame + k)) {
        const i = this.tree(c.defRecent + k * 64, 6);
        if (i < 63) v = this.recentDef[k].at(i);
        else {
          v = this.bit(c.defWhole + k) ? toBits((whole(toFloat(v), 1000, 1) + this.num(c.defNum + k * NUM)) / 1000) : this.raw(32);
          this.recentDef[k].add(v);
        }
      }
      defs[at + k] = v;
    }
    s.fan[id] = f[at]; s.temp[id] = f[at + 1]; s.pa[id] = f[at + 2]; s.accel[id] = f[at + 3]; s.jerk[id] = f[at + 4]; s.printZ[id] = f[at + 5];
    s.label[id] = defs[at + 6];
    s.shell[id] = defs[at + 7];
    s.band[id] = defs[at + 7] >>> 8;
    s.patch[id] = defs[at + 7] >>> 16;
  }

  private value(k: number, was: number, qv: number, ov: number, key: number, at: number, changed: number, same: number, bead: number): number {
    const c = this.c;
    const keyed = k === 0 ? this.keyed0 : k === 1 ? this.keyed1 : this.keyed2;
    const g = keyed[key];
    let v = was, how = 0;
    if (same && qv !== ov) {
      v = qv;
      how = 1;
    } else if (changed && g) {
      v = g;
      how = 2;
    }
    if (this.bit(c.valueSame + k * 256 + at + how * 2 + same)) {
      const i = this.tree(c.valueRecent + (k * 2 + changed) * 64, 6);
      const rec = k === 0 ? this.recentV0 : k === 1 ? this.recentV1 : this.recentV2;
      if (i < 63) v = rec.at(i);
      else {
        v = this.fresh(k, was, bead);
        rec.add(v);
      }
    }
    keyed[key] = v;
    return v;
  }

  private fresh(k: number, was: number, bead: number): number {
    const c = this.c;
    if (!this.bit(c.valueWhole + k)) return this.raw(32);
    if (k < 2) return toBits((whole(toFloat(was), 1e5, 1) + this.num(c.valueNum + k * NUM)) / 1e5);
    let n: number;
    if (bead && !this.bit(c.capped)) n = round(this.cap0 / bead) + this.num(c.capNum);
    else if (bead && !this.bit(c.capped + 1)) {
      const cap = this.cap1;
      n = round(cap / bead) + this.num(c.capNum);
      this.cap1 = this.cap0;
      this.cap0 = cap;
    } else {
      n = whole(toFloat(was), 1000, FEED_UNIT) + this.num(c.valueNum + k * NUM);
      if (bead) this.cap1 = n * bead;
    }
    return toBits((n / 1000) * FEED_UNIT);
  }

  private plan(n: number, fx: number, fy: number, fz: number) {
    const { rX, rY, rZ, rDe, rFlags, rFeed, rState, mode, defFloats } = this;
    const { pSpeed, pAccel, pLength, pSafe, pCruise, pSmooth, pX, pY, pZ, pE, pJx, pJz, pJe, limits } = this;
    let lastX = this.lastX, lastY = this.lastY;
    for (let i = 0; i < n; ++i) {
      const rx = rX[i], ry = rY[i], rz = rZ[i];
      const dx = rx - fx, dy = ry - fy, dz = rz - fz;
      fx = rx; fy = ry; fz = rz;
      const st = rState[i] * 8;
      const accel = defFloats[st + 3], jerk = defFloats[st + 4];
      let speed = toFloat(rFeed[i]);
      let pa = accel, pl = 0, psafe = 0, pcruise = 0, psmooth = 0, px = 0, py = 0, pz = 0, pe = 0;
      const de = rDe[i];
      const l = Math.sqrt(dx * dx + dy * dy + dz * dz) / 1000;
      if (l > 0) {
        pl = l;
        px = dx / 1000 / l;
        py = dy / 1000 / l;
        pz = dz / 1000 / l;
        pe = de / 1e5 / l;
      } else if (de && (rFlags[i] & 127) !== 3) {
        pl = Math.abs(de) / 1e5;
        pe = de < 0 ? -1 : 1;
      }
      if (!(speed > 0 && accel > 0 && jerk >= 0)) pl = 0;
      if (!pl) {
        pLength[i] = 0;
        continue;
      }
      const flat = Math.sqrt(px * px + py * py), was = Math.sqrt(lastX * lastX + lastY * lastY);
      if (mode & CURVE && flat > 0 && was > 0) {
        const tx = px / flat - lastX / was, ty = py / flat - lastY / was;
        const turn = Math.sqrt(tx * tx + ty * ty);
        if (turn < 0.5 && turn > 1e-5) speed = Math.min(speed, Math.sqrt((accel * l * flat) / turn));
      }
      if (!l) this.je = jerk;
      else if (dx || dy) this.jx = jerk;
      else this.jz = jerk;
      if (dz) pa = Math.min(accel, this.zAccel / Math.abs(pz));
      const jx = this.jx, jz = this.jz, je = this.je;
      speed = Math.max(Math.floor(speed * 100 + 0.5), 1) / 100;
      if (!(mode & CORNER)) {
        psafe = speed;
        let u = Math.abs(px);
        if (u * speed > jx) psafe = Math.min(psafe, mode & SCALED ? jx / u : jx);
        u = Math.abs(py);
        if (u * speed > jx) psafe = Math.min(psafe, mode & SCALED ? jx / u : jx);
        u = Math.abs(pz);
        if (u * speed > jz) psafe = Math.min(psafe, mode & SCALED ? jz / u : jz);
        u = Math.abs(pe);
        if (u * speed > je) psafe = Math.min(psafe, mode & SCALED ? je / u : je);
      }
      pcruise = speed;
      psmooth = Math.min(pa, accel / 2);
      pSpeed[i] = speed; pAccel[i] = pa; pLength[i] = pl; pSafe[i] = psafe; pCruise[i] = pcruise; pSmooth[i] = psmooth;
      pX[i] = px; pY[i] = py; pZ[i] = pz; pE[i] = pe; pJx[i] = jx; pJz[i] = jz; pJe[i] = je;
      lastX = px; lastY = py;
    }
    this.lastX = lastX; this.lastY = lastY;
    let next = -1;
    for (let i = n - 1; i >= 0; --i) {
      if (!pLength[i]) continue;
      limits[i] = next < 0 ? pSafe[i] : this.junction(i, next);
      next = i;
    }
    if (mode & CORNER) this.smoothCruise(n);
    next = -1;
    for (let i = n - 1; i >= 0; --i) {
      if (!pLength[i]) continue;
      if (next >= 0) {
        const ln = limits[next];
        limits[i] = Math.min(limits[i], Math.sqrt(ln * ln + 2 * pAccel[next] * pLength[next]));
      }
      next = i;
    }
  }

  private smoothCruise(n: number) {
    const { pLength, pSmooth, pCruise, limits, energy: at } = this;
    let from = ((this.v / 100) * this.v) / 100, was = from;
    for (let i = 0; i < n; ++i) {
      const len = pLength[i];
      if (len) {
        const lim = limits[i];
        at[i] = was = Math.min(lim * lim, was + 2 * len * pSmooth[i]);
      }
    }
    let last = 0;
    for (let i = n - 1; i >= 0; --i) {
      const len = pLength[i];
      if (!len) continue;
      at[i] = Math.min(at[i], last);
      last = at[i] + 2 * len * pSmooth[i];
    }
    for (let i = 0; i < n; ++i) {
      const len = pLength[i];
      if (!len) continue;
      pCruise[i] = Math.min(pCruise[i], Math.sqrt(0.5 * (from + at[i]) + len * pSmooth[i]));
      from = at[i];
    }
  }

  private junction(pi: number, qi: number): number {
    const { pSpeed, pAccel, pLength, pSafe, pX, pY, pZ, pE, pJx, pJz, pJe } = this;
    if (this.mode & CORNER) {
      const pe = pE[pi], qe = pE[qi];
      const np = pX[pi] || pY[pi] || pZ[pi] ? Math.sqrt(1 + pe * pe) : 1;
      const nq = pX[qi] || pY[qi] || pZ[qi] ? Math.sqrt(1 + qe * qe) : 1;
      let turn = -(pX[pi] * pX[qi] + pY[pi] * pY[qi] + pZ[pi] * pZ[qi] + pe * qe) / (np * nq);
      if (turn > 0.999999) return 0;
      if (turn < -0.999999) turn = -0.999999;
      const s = Math.sqrt(0.5 * (1 - turn)), c = Math.sqrt(0.5 * (1 + turn)), quarter = (0.25 * s) / c;
      const pa = pAccel[pi], qa = pAccel[qi], qjx = pJx[qi];
      let v = (((qjx * qjx * 0.41421356237309515) / qa) * Math.min(pa, qa) * s) / (1 - s);
      const ps = pSpeed[pi], qs = pSpeed[qi];
      v = Math.min(v, 2 * pLength[qi] * qa * quarter, 2 * pLength[pi] * pa * quarter, qs * qs, ps * ps);
      const e = Math.abs(qe - pe);
      if (e > 0) v = Math.min(v, 1 / (e * e));
      return Math.sqrt(v);
    }
    let v = Math.min(pSpeed[pi], pSpeed[qi]), keep = 1;
    const qs = pSpeed[qi], rev = this.mode & REVERSE;
    const a0 = v * pX[pi], b0 = qs * pX[qi];
    let j0 = Math.abs(b0 - a0); if (rev && a0 * b0 < 0) j0 = Math.max(Math.abs(a0), Math.abs(b0));
    if (j0 * keep > pJx[qi]) keep *= pJx[qi] / (j0 * keep);
    const a1 = v * pY[pi], b1 = qs * pY[qi];
    let j1 = Math.abs(b1 - a1); if (rev && a1 * b1 < 0) j1 = Math.max(Math.abs(a1), Math.abs(b1));
    if (j1 * keep > pJx[qi]) keep *= pJx[qi] / (j1 * keep);
    const a2 = v * pZ[pi], b2 = qs * pZ[qi];
    let j2 = Math.abs(b2 - a2); if (rev && a2 * b2 < 0) j2 = Math.max(Math.abs(a2), Math.abs(b2));
    if (j2 * keep > pJz[qi]) keep *= pJz[qi] / (j2 * keep);
    const a3 = v * pE[pi], b3 = qs * pE[qi];
    let j3 = Math.abs(b3 - a3); if (rev && a3 * b3 < 0) j3 = Math.max(Math.abs(a3), Math.abs(b3));
    if (j3 * keep > pJe[qi]) keep *= pJe[qi] / (j3 * keep);
    v *= keep;
    return pSafe[pi] > v * 0.99 && pSafe[qi] > v * 0.99 ? pSafe[qi] : v;
  }

  private motion(accel: number, len: number, v0: number, v1: number, top: number, moving: boolean) {
    const inv2a = 1 / (2 * accel);
    const up = (top * top - v0 * v0) * inv2a, down = (top * top - v1 * v1) * inv2a;
    this.took = (top - v0) / accel + (top - v1) / accel + Math.max(0, len - up - down) / top;
    this.stops = 0;
    if (!moving) return;
    if (up > 1e-4 && up < len - 1e-4) {
      this.at0 = up;
      this.stops = 1;
    }
    if (down > 1e-4 && len - down > Math.min(up, len) + 1e-4) {
      if (this.stops) this.at1 = len - down;
      else this.at0 = len - down;
      ++this.stops;
    }
  }

  private emit(out: MoveChunk, outOff: number, n: number, count: number, fx: number, fy: number, fz: number, fde: number, fflags: number, fwidth: number, fheight: number, extended: boolean) {
    const { c, rLine, rFlags, rLayer, rState, rFeed, rWidthA, rHeight, rMm3, rX, rY, rZ, rDe, rTwin } = this;
    const { pSpeed, pAccel, pLength, pCruise, pX, pY, pZ, limits, hv, twinPick } = this;
    const base = this.count - n;
    let missed = 0, o = 0;
    for (let i = 0; i < n; ++i) {
      const flags = rFlags[i], t = flags & 15, len = pLength[i], accel = pAccel[i];
      let top = 0, dt = 0;
      this.stops = 0;
      if (len > 0) {
        const v0 = this.v / 100, reach = 2 * accel * len;
        const low = Math.sqrt(Math.max(0, v0 * v0 - reach)), high = Math.sqrt(v0 * v0 + reach);
        const nt = i + 1 < n ? rFlags[i + 1] & 15 : 0;
        const plan = round(Math.max(low, Math.min(high, limits[i], pSpeed[i])) * 100);
        const twin = rTwin[i];
        const told = twin < 0 ? 0 : hv[twin], apart = twin >= 0 && Math.abs(told - plan) > 1 + Math.floor(plan / 2000);
        const how = twin < 0 ? 0 : !apart ? 1 : twinPick.first(0, 1, 0) ? 3 : 2;
        const off = this.num(c.speed + (((t * 16 + nt) * 2 + missed) * 4 + how) * NUM);
        missed = off ? 1 : 0;
        this.v = (how === 3 ? told : plan) + off;
        if (apart) {
          twinPick.learn(0, 0, Math.abs(this.v - plan));
          twinPick.learn(0, 1, Math.abs(this.v - told));
        }
        const v1 = this.v / 100;
        top = Math.max(v0, v1, Math.min(pCruise[i], Math.sqrt(accel * len + (v0 * v0 + v1 * v1) / 2)));
        if (top <= 0) top = 0.01;
        if (this.bit(c.kind + t)) {
          top = (round(top * 100) + this.num(c.cruise)) / 100;
          this.motion(accel, len, v0, v1, top, t >= 8);
          const inner = this.stops;
          dt = this.took;
          const placed = this.bit(c.placed);
          if (placed) {
            this.stops = this.num(c.inner);
            if (this.stops < 0 || this.stops > 2) throw new Error('invalid packed moves (points)');
            for (let j = 0; j < this.stops; ++j) {
              const at = this.num(c.place) / 250;
              if (j) this.at1 = at;
              else this.at0 = at;
            }
          } else this.stops = inner;
          if (!pX[i] && !pY[i] && pZ[i] && this.stops > 0 && top > v0 + 1 && top > v1 + 1 && top < pSpeed[i] - 1) {
            const a = round((top * top - (v0 * v0 + v1 * v1) / 2) / len / 10) * 10;
            if (a > 0) this.zAccel = a;
          }
        } else {
          this.motion(accel, len, v0, v1, top, t >= 8);
          dt = this.took;
        }
      } else this.v += this.num(c.idle + t * NUM);
      dt += this.num(c.time + t * NUM) / 1e4;
      hv[(base + i) & MASK] = Math.max(this.v, 0);
      const stops = this.stops;
      if (o + stops >= count) throw new Error('invalid packed moves (count)');
      const feed = toFloat(rFeed[i]), widthBits = rWidthA[i], heightBits = rHeight[i];
      const width = toFloat(widthBits), height = toFloat(heightBits), mm3 = toFloat(rMm3[i]);
      const lerp = (fflags & 127) === (flags & 127);
      const rx = rX[i], ry = rY[i], rz = rZ[i], rde = rDe[i], rst = rState[i], rline = rLine[i], rlay = rLayer[i];
      const role = flags >>> 8, ext = flags >>> 16, cp = flags >>> 24;
      const fwf = stops && lerp ? toFloat(fwidth) : width;
      const fhf = stops && lerp ? toFloat(fheight) : height;
      for (let j = 0; j <= stops; ++j, ++o) {
        const end = j === stops;
        const s = end ? 1 : (j ? this.at1 : this.at0) / len;
        const w = end || !lerp ? 1 : s;
        const idx = outOff + o;
        const o3 = idx * 3;
        out.pos[o3] = end ? rx / 1000 : (fx + s * (rx - fx)) / 1000;
        out.pos[o3 + 1] = end ? ry / 1000 : (fy + s * (ry - fy)) / 1000;
        out.pos[o3 + 2] = end ? rz / 1000 : (fz + s * (rz - fz)) / 1000;
        out.type[idx] = end ? flags : flags | 0x80;
        out.role[idx] = role;
        out.extruder[idx] = ext;
        out.cp[idx] = cp;
        out.de[idx] = w === 1 ? rde / 1e5 : (fde + w * (rde - fde)) / 1e5;
        out.feed[idx] = feed;
        out.width[idx] = w === 1 ? width : fwf * (1 - w) + width * w;
        out.height[idx] = w === 1 ? height : fhf * (1 - w) + height * w;
        out.mm3[idx] = mm3;
        out.time[idx] = end ? dt : 0;
        out.state[idx] = rst;
        out.gcode[idx] = rline;
        out.layer[idx] = rlay;
        if (this.bit(c.clearSame + ((this.clear === NONE ? 2 : 0) + (end ? 0 : 1)) * 16 + t)) {
          const none = this.clear === NONE;
          if (!none && this.bit(c.clearNone)) this.clear = NONE;
          else this.lastClear = this.clear = this.lastClear + this.num(c.clearNum + (none ? NUM : 0));
        }
        if (extended) {
          out.actual[idx] = end ? this.v / 100 : top;
          out.clearance[idx] = this.clear === NONE ? NaN : this.clear / 500;
        }
      }
      fx = rx; fy = ry; fz = rz; fde = rde; fflags = flags; fwidth = widthBits; fheight = heightBits;
    }
    if (o !== count) throw new Error('invalid packed moves (moves)');
  }

  block(body: Uint8Array, rows: number, out: MoveChunk, extended: boolean, outOff = 0, outCount = out.count) {
    if (rows > MAX_ROWS || rows > outCount) throw new Error('invalid packed moves (rows)');
    this.open(body);
    const fx = this.prX, fy = this.prY, fz = this.prZ, fde = this.prDe, fflags = this.prFlags, fwidth = this.prWidth, fheight = this.prHeight;
    for (let i = 0; i < rows; ++i) this.geometry(i);
    this.plan(rows, fx, fy, fz);
    this.emit(out, outOff, rows, outCount, fx, fy, fz, fde, fflags, fwidth, fheight, extended);
    this.close();
  }

  tail(body: Uint8Array, layers: number, meta: number): { layers: LayerRec[]; meta: Uint8Array } {
    const { c } = this, list: LayerRec[] = [], bytes = new Uint8Array(meta);
    this.open(body);
    let id = 0, first = 0, n = 0;
    for (let i = 0; i < layers; ++i) {
      id += this.num(c.layerID);
      first += this.num(c.layerFirst);
      const z = this.bit(c.layerWhole) ? Math.fround((n += this.num(c.layerZ)) / 1e6) : toFloat(this.raw(32));
      list.push({ id, first, z });
    }
    for (let i = 0; i < meta; ++i) bytes[i] = this.tree(c.meta, 8);
    this.close();
    return { layers: list, meta: bytes };
  }
}
