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
const size = (x: number, y: number, z: number) => Math.sqrt(x * x + y * y + z * z);
const cellOf = (a: number, b: number) => (Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca77)) >>> 14;
const extrusion = (v: number) => (Math.abs(v) < 2 ** 29 ? round(v) : 0);
const whole = (v: number, scale: number, unit: number) => {
  const x = Math.floor((v / unit) * scale + 0.5);
  return Math.abs(x) < 2 ** 29 ? x : 0;
};

class Recent {
  v = new Int32Array(63);
  n = 0;
  at(k: number) {
    return this.front(k, this.v[k]);
  }
  add(v: number) {
    if (this.n < 63) ++this.n;
    return this.front(this.n - 1, v | 0);
  }
  private front(k: number, value: number) {
    const v = this.v;
    for (; k > 0; --k) v[k] = v[k - 1];
    v[0] = value;
    return value;
  }
}

class Picks {
  private cost: Int32Array;
  level = 0;
  constructor(sets: number, private n: number) {
    this.cost = new Int32Array(sets * n);
  }
  best(set: number) {
    const { cost, n } = this, at = set * n;
    let b = 0, least = cost[at];
    for (let k = 1; k < n; ++k) if (cost[at + k] < least) { b = k; least = cost[at + k]; }
    this.level = Math.min(least >> 7, 15);
    return b;
  }
  learn(set: number, k: number, miss: number) {
    const { cost } = this, at = set * this.n + k;
    cost[at] += ((bitLength(miss) << 7) - cost[at]) >> 2;
  }
  first(set: number, a: number, b: number) {
    return this.cost[set * this.n + a] < this.cost[set * this.n + b];
  }
}

const LINE = 0, FLAGS = 1, LAYER = 2, STATE = 3, WIDTH = 4, HEIGHT = 5, FEED = 6, MM3 = 7, PX = 8, PY = 9, PZ = 10, DE = 11, TWIN = 12, ROW = 16;

export class Rows {
  readonly data: Int32Array;
  constructor(readonly buffer = new ArrayBuffer((MAX_ROWS + 1) * ROW * 4)) {
    this.data = new Int32Array(buffer);
  }
}

export interface Resume { pos: number; width: number; code: number }

class Coder {
  private probs = new Uint32Array(0);
  private buf: Uint8Array = new Uint8Array(0);
  private pos = 0;
  private range = new Uint32Array(2);

  protected contexts<K extends string>(sizes: Record<K, number>): Record<K, number> {
    const at = {} as Record<K, number>;
    let total = 0;
    for (const k in sizes) { at[k] = total; total += sizes[k]; }
    this.probs = new Uint32Array(total).fill(32768 << 4);
    return at;
  }

  protected open(body: Uint8Array) {
    this.buf = body;
    this.range[0] = 0xffffffff;
    this.range[1] = (body[0] << 24) | (body[1] << 16) | (body[2] << 8) | body[3];
    this.pos = 4;
  }

  protected resume(body: Uint8Array, at: Resume) {
    this.buf = body;
    this.pos = at.pos;
    this.range[0] = at.width;
    this.range[1] = at.code;
  }

  get at(): Resume {
    return { pos: this.pos, width: this.range[0], code: this.range[1] };
  }

  protected close() {
    if (this.pos > this.buf.length) throw new Error('invalid packed moves (length)');
  }

  protected bit(at: number): number {
    const probs = this.probs, range = this.range, s = probs[at], code = range[1];
    const p = s >>> 4, n = (s & 15) < 4 ? (s & 15) + 1 : 4;
    const width = range[0], bound = Math.imul(width >>> 12, p >>> 4 || 1) >>> 0;
    if (code < bound) {
      probs[at] = ((p + ((65535 - p) >> n)) << 4) | n;
      range[0] = bound;
      if (bound < 0x1000000) this.refill();
      return 0;
    }
    const left = (width - bound) >>> 0;
    probs[at] = ((p - (p >> n)) << 4) | n;
    range[1] = code - bound;
    range[0] = left;
    if (left < 0x1000000) this.refill();
    return 1;
  }

  private refill() {
    const { range, buf } = this;
    do {
      range[0] <<= 8;
      range[1] = (range[1] << 8) | buf[this.pos++];
    } while (range[0] < 0x1000000);
  }

  protected raw(n: number): number {
    const { range } = this;
    let v = 0;
    for (let k = n ? ((n - 1) % 12) + 1 : 0; n > 0; n -= k, k = 12) {
      const width = range[0] >>> k, part = Math.min((range[1] / width) >>> 0, (1 << k) - 1);
      range[1] -= part * width;
      range[0] = width;
      if (width < 0x1000000) this.refill();
      v = (v << 12) | part;
    }
    return v >>> 0;
  }

  protected walk(at: number, n: number): number {
    const { probs, range, buf } = this;
    let width = range[0], code = range[1], node = 1;
    for (; n > 0; --n) {
      const k = at + node, s = probs[k], p = s >>> 4, r = (s & 15) < 4 ? (s & 15) + 1 : 4;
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
      while (width < 0x1000000) {
        width = (width << 8) >>> 0;
        code = ((code << 8) | buf[this.pos++]) >>> 0;
      }
    }
    range[0] = width;
    range[1] = code;
    return node;
  }

  protected tree(at: number, n: number): number {
    return this.walk(at, n) - (1 << n);
  }

  protected num(at: number): number {
    if (!this.bit(at)) return 0;
    const l = this.walk(at, 5) - 32;
    let v = this.walk(at + 32 + l * 4, l < 2 ? l : 2);
    if (l > 2) v = (v << (l - 2)) | this.raw(l - 2);
    return (v >>> 1) ^ -(v & 1);
  }
}

export class MoveShapes extends Coder {
  readonly states: States;
  stateCount = 0;
  private c = this.contexts({
    match: 64, flags: 256 * 64, tool: 16, major: 9 * 16 * NUM, minor: 5 * 32 * NUM, z: 64 * NUM,
    layer: 2 * NUM, line: 16 * 64 * NUM, stateSame: 64, stateKey: 2, stateNew: 2, stateRecent: 64,
    defSame: 8, defRecent: 8 * 64, defWhole: 8, defNum: 8 * NUM,
    valueSame: 3 * 256, valueRecent: 3 * 2 * 64, valueWhole: 3, valueNum: 3 * NUM,
    capped: 2, capNum: NUM, deMatch: 17 * NUM, de: 16 * NUM, wipe: 2 * NUM,
    retract: 256 * 64, retractNum: 16 * NUM, flow: 3, flowSkew: NUM, flowKept: 16, flowRecent: 64,
    layerID: NUM, layerFirst: NUM, layerWhole: 1, layerZ: NUM, meta: 256,
  });
  private defs: Uint32Array;
  private defFloats: Float32Array;
  private count = 0;
  private history = new Int32Array(HISTORY * ROW);
  private sequences = new Int32Array(1 << 18);
  private corners = new Int32Array(1 << 18);
  private match = -1;
  private matched = 0;
  private trail = 0;
  private last = new Int32Array(ROW);
  private beforeFlags = 0;
  private d = new Int32Array(12);
  private lastZ = 0;
  private xyPick = new Picks(16, 9);
  private minorPick = new Picks(16, 5);
  private zPick = new Picks(32, 4);
  private guess = new Int32Array(18);
  private side = new Int32Array(5);
  private lift = new Int32Array(4);
  private step = new Int32Array(3);
  private recentFlags = new Recent();
  private recentState = new Recent();
  private recentDef = Array.from({ length: 8 }, () => new Recent());
  private recentValue = [new Recent(), new Recent(), new Recent()];
  private recentRetract = new Recent();
  private recentFlow = new Recent();
  private keyed = Array.from({ length: 4 }, () => new Int32Array(KEYS));
  private cap0 = 0;
  private cap1 = 0;
  private flow = new Float64Array(32);
  private area = 2.405281875;

  constructor(h: Header) {
    super();
    this.defs = new Uint32Array((h.stateCount + 1) * 8);
    this.defFloats = new Float32Array(this.defs.buffer);
    this.states = allocStates(h.stateCount);
  }

  private held(i: number) {
    return i > 0 && i < this.count && i > this.count - HISTORY + 2 ? i : 0;
  }

  block(body: Uint8Array, n: number, rows: Rows) {
    if (n > MAX_ROWS) throw new Error('invalid packed moves (rows)');
    this.open(body);
    const R = rows.data, H = this.history, { c, d, step, flow } = this;
    R.set(this.last);
    for (let i = ROW, end = (n + 1) * ROW; i < end; i += ROW) {
      const j = i - ROW, was = R[j + FLAGS], pt = was & 15;
      let same = 0, q = 0, o = 0, dx = 0, dy = 0, dz = 0;
      if (this.match >= 0) {
        q = (this.match & MASK) * ROW;
        o = ((this.match - 1) & MASK) * ROW;
        dx = H[q + PX] - H[o + PX];
        dy = H[q + PY] - H[o + PY];
        dz = H[q + PZ] - H[o + PZ];
        same = this.bit(c.match + this.trail * 8 + Math.min(bitLength(this.matched), 7));
        this.trail = ((this.trail << 1) | same) & 7;
        if (same) ++this.matched;
        else {
          this.matched = 0;
          if (!this.trail) this.match = -1;
        }
      }
      let kind = H[q + FLAGS] & 0xffff;
      if (!same) {
        const k = this.tree(c.flags + (pt * 16 + (this.beforeFlags & 15)) * 64, 6);
        kind = k < 63 ? this.recentFlags.at(k) : this.recentFlags.add(this.raw(16));
      }
      const t = kind & 15, now = (this.bit(c.tool + t) ? this.raw(16) << 16 : was & 0xffff0000) | kind;
      R[i + FLAGS] = now;
      R[i + TWIN] = same ? q / ROW : -1;
      if (!same) {
        this.shape(R[j + PX], R[j + PY], t, dx, dy);
        dx = step[0];
        dy = step[1];
        dz = step[2];
      }
      R[i + PX] = R[j + PX] + dx;
      R[i + PY] = R[j + PY] + dy;
      R[i + PZ] = R[j + PZ] + dz;
      if (dz) this.lastZ = dz;
      const changed = now !== was ? 1 : 0;
      R[i + LAYER] = R[j + LAYER] + this.num(c.layer + changed * NUM);
      const key = (now & 15) | (((now >>> 8) & 31) << 4) | (((now >>> 16) & 7) << 9);
      R[i + STATE] = this.state(R[j + STATE], key, t, changed, same);
      const at = (t * 2 + changed) * 8;
      this.value(0, R, i, same ? q : -1, o, key, at, changed, 0);
      this.value(1, R, i, same ? q : -1, o, key, at, changed, 0);
      const high = toFloat(R[i + HEIGHT]);
      let bead = high * (toFloat(R[i + WIDTH]) - high * BEAD_CORNER);
      this.value(2, R, i, same ? q : -1, o, key, at, changed, t === 10 && bead > 0 ? bead : 0);
      const diff = (R[i + WIDTH] !== R[j + WIDTH] ? 1 : 0) | (R[i + HEIGHT] !== R[j + HEIGHT] ? 2 : 0) | (R[i + FEED] !== R[j + FEED] ? 4 : 0) | (R[i + STATE] !== R[j + STATE] ? 8 : 0);
      R[i + LINE] = R[j + LINE] + (same ? H[q + LINE] - H[o + LINE] : 1) + this.num(c.line + (t * 64 + diff * 4 + changed * 2 + same) * NUM);
      const l = size(dx, dy, dz) / 1000, role = (now >>> 8) & 31;
      let e = 0;
      R[i + MM3] = R[j + MM3];
      if (t === 10 && l > 0) {
        if (bead <= 0) bead = 1;
        e = same
          ? H[q + DE] + this.num(c.deMatch + 16 * NUM)
          : extrusion(((flow[role] * bead * l) / this.area) * 1e5) + this.num(c.de + (changed * 8 + Math.min(bitLength(round(l * 1000)) >> 1, 7)) * NUM);
        const by = Math.fround((this.area * e) / 1e5 / l);
        let rate = by;
        if (this.bit(c.flow)) {
          rate = toFloat(same ? H[q + MM3] : R[j + MM3]);
          if (this.bit(c.flow + 1)) {
            rate = this.bit(c.flow + 2) ? Math.fround(by * (1 + this.num(c.flowSkew) / 10000)) : toFloat(this.raw(32));
            if (e > 100000 || (e > 2000 && Math.abs(by - rate) > 0.1 * rate)) this.area = (rate * l) / (e / 1e5);
          }
        }
        R[i + MM3] = toBits(rate);
        flow[role] = rate / bead;
      } else {
        if (same) e = H[q + DE] + this.num(c.deMatch + t * NUM);
        else if (t === 9 && l > 0) {
          let guess = 0;
          const p = size(d[0], d[1], 0);
          if (p > 0 && pt === 9) guess = extrusion((R[j + DE] * l * 1000) / p);
          e = guess + this.num(c.wipe + (pt === 9 ? NUM : 0));
        } else {
          const k = this.tree(c.retract + (t * 16 + pt) * 64, 6);
          e = k < 63 ? this.recentRetract.at(k) : this.recentRetract.add(this.num(c.retractNum + t * NUM));
        }
        if (this.bit(c.flowKept + t)) {
          const k = this.tree(c.flowRecent, 6);
          R[i + MM3] = k < 63 ? this.recentFlow.at(k) : this.recentFlow.add(this.raw(32));
        }
      }
      R[i + DE] = e;
      const m = (this.count & MASK) * ROW;
      for (let k = 0; k < TWIN; ++k) H[m + k] = R[i + k];
      d[11] = d[8]; d[10] = d[7]; d[9] = d[6];
      d[8] = d[5]; d[7] = d[4]; d[6] = d[3];
      d[5] = d[2]; d[4] = d[1]; d[3] = d[0];
      d[0] = dx; d[1] = dy; d[2] = dz;
      this.beforeFlags = was;
      this.seek();
    }
    this.last.set(R.subarray(n * ROW, (n + 1) * ROW));
  }

  private shape(px: number, py: number, t: number, mx: number, my: number) {
    const { c, d, guess: g, side, lift, history: H, xyPick, minorPick, zPick, count } = this;
    const cell = cellOf(px >> 8, py >> 8);
    const ax = d[0], ay = d[1], bx = d[3], by = d[4];
    let nx = 0, ny = 0;
    g[8] = g[9] = g[10] = g[11] = 0;
    g[2] = ax; g[3] = ay;
    g[4] = -bx; g[5] = -by;
    g[6] = bx; g[7] = by;
    const la = size(ax, ay, 0), lb = size(bx, by, 0);
    if (la > 0 && lb > 0) {
      const rx = (ax * bx + ay * by) / (la * lb), ry = (ay * bx - ax * by) / (la * lb);
      g[8] = round(ax * rx - ay * ry);
      g[9] = round(ax * ry + ay * rx);
    }
    const near = this.held(this.corners[cell]);
    if (near > 0) {
      const j = (near & MASK) * ROW, i = ((near - 1) & MASK) * ROW;
      g[10] = H[j + PX] - px;
      g[11] = H[j + PY] - py;
      nx = H[j + PX] - H[i + PX];
      ny = H[j + PY] - H[i + PY];
    }
    g[12] = -d[9]; g[13] = -d[10];
    g[14] = d[9]; g[15] = d[10];
    g[16] = mx; g[17] = my;
    const sel = xyPick.best(t);
    const a = Math.abs(by) > Math.abs(bx) ? 1 : 0, b = 1 - a;
    const miss = this.num(c.major + (sel * 16 + xyPick.level) * NUM);
    const da = g[sel * 2 + a] + miss;
    side[0] = g[sel * 2 + b];
    for (let k = 1; k < 5; ++k) {
      const wa = k < 4 ? d[(k === 3 ? 3 : k - 1) * 3 + a] : a ? ny : nx;
      const wb = k < 4 ? d[(k === 3 ? 3 : k - 1) * 3 + b] : b ? ny : nx;
      const v = wa ? round((da * wb) / wa) : 0;
      side[k] = Math.abs(v) < 1 << 21 ? v : 0;
    }
    const s = minorPick.best(t);
    const db = side[s] + this.num(c.minor + ((s * 16 + minorPick.level) * 2 + (miss ? 0 : 1)) * NUM);
    for (let k = 0; k < 5; ++k) minorPick.learn(t, k, Math.abs(db - side[k]));
    const dx = a ? db : da, dy = a ? da : db;
    for (let k = 0; k < 9; ++k) xyPick.learn(t, k, Math.abs(dx - g[k * 2]) + Math.abs(dy - g[k * 2 + 1]));
    const still = !dx && !dy ? 1 : 0;
    lift[1] = -this.lastZ;
    lift[2] = this.lastZ;
    lift[3] = 0;
    if (la > 0) {
      const v = round((d[2] * size(dx, dy, 0)) / la);
      if (Math.abs(v) < 1 << 21) lift[3] = v;
    }
    const zs = t * 2 + still, u = zPick.best(zs);
    const dz = lift[u] + this.num(c.z + (zPick.level * 4 + still * 2 + (d[2] ? 1 : 0)) * NUM);
    for (let k = 0; k < 4; ++k) zPick.learn(zs, k, Math.abs(dz - lift[k]));
    this.corners[cell] = count;
    this.step[0] = dx;
    this.step[1] = dy;
    this.step[2] = dz;
  }

  private state(was: number, key: number, t: number, changed: number, same: number): number {
    const { c } = this, keyed = this.keyed[3];
    key = cellOf(was, key) >>> 2;
    let id = was;
    if (this.bit(c.stateSame + (changed * 2 + same) * 16 + t)) {
      const k = keyed[key];
      if (k > 0 && k - 1 !== was && !this.bit(c.stateKey + changed)) id = k - 1;
      else if (this.bit(c.stateNew + changed)) {
        const i = this.tree(c.stateRecent, 6);
        id = i < 63 ? this.recentState.at(i) : this.recentState.add(this.raw(32));
        if (id < 0 || id >= this.stateCount) throw new Error('invalid packed moves (state)');
      } else {
        id = this.stateCount++;
        if (id >= this.states.fan.length) throw new Error('invalid packed moves (states)');
        this.recentState.add(id);
        this.define(id, was);
      }
    }
    keyed[key] = id + 1;
    return id;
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

  private value(k: number, R: Int32Array, i: number, q: number, o: number, key: number, at: number, changed: number, bead: number) {
    const { c, history: H } = this, keyed = this.keyed[k], f = WIDTH + k, same = q < 0 ? 0 : 1;
    let v = R[i - ROW + f], how = 0;
    if (same && H[q + f] !== H[o + f]) {
      v = H[q + f];
      how = 1;
    } else if (changed && keyed[key]) {
      v = keyed[key];
      how = 2;
    }
    if (this.bit(c.valueSame + k * 256 + at + how * 2 + same)) {
      const r = this.tree(c.valueRecent + (k * 2 + changed) * 64, 6);
      v = r < 63 ? this.recentValue[k].at(r) : this.recentValue[k].add(this.fresh(k, R[i - ROW + f], bead));
    }
    keyed[key] = R[i + f] = v;
  }

  private fresh(k: number, was: number, bead: number): number {
    const { c } = this;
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

  private seek() {
    const count = ++this.count, { d, sequences } = this;
    if (this.match >= 0) ++this.match;
    if (count < 4) return;
    let h = Math.imul(d[6], 0x9e3779b1);
    h = Math.imul((h >>> 15) ^ h ^ d[7], 0x85ebca77);
    h = Math.imul(h ^ d[3], 0x9e3779b1);
    h = Math.imul((h >>> 15) ^ h ^ d[4], 0x85ebca77);
    h = Math.imul(h ^ d[0], 0x9e3779b1);
    h = Math.imul((h >>> 15) ^ h ^ d[1], 0x85ebca77) >>> 14;
    if (this.match < 0 || !this.matched) {
      const j = this.held(sequences[h]);
      if (j > 0 && j !== this.match) {
        this.match = j;
        this.matched = 0;
        this.trail = 7;
      }
    }
    sequences[h] = count;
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

const SPEED = 0, ACCEL = 1, LENGTH = 2, SAFE = 3, CRUISE = 4, SMOOTH = 5, X = 6, Y = 7, Z = 8, E = 9, JX = 10, JZ = 11, JE = 12, PLAN = 16;

export class MoveTimes extends Coder {
  private c = this.contexts({
    speed: 2048 * NUM, idle: 16 * NUM, kind: 16, cruise: NUM, placed: 1, inner: NUM, place: NUM,
    time: 16 * NUM, clearSame: 64, clearNone: 1, clearNum: 2 * NUM,
  });
  private mode: number;
  private count = 0;
  private hv = new Uint32Array(HISTORY);
  private twinPick = new Picks(1, 2);
  private jx = 9;
  private jz = 0;
  private je = 0;
  private zAccel = 1e9;
  private lastX = 0;
  private lastY = 0;
  private v = 0;
  private clear = NONE;
  private lastClear = 0;
  private plans = new Float64Array(MAX_ROWS * PLAN);
  private limits = new Float64Array(MAX_ROWS);
  private energy = new Float64Array(MAX_ROWS);
  private at0 = 0;
  private at1 = 0;
  private took = 0;

  constructor(h: Header, private states: States) {
    super();
    this.mode = h.mode ?? 0;
  }

  private plan(n: number, rows: Rows) {
    const { plans: P, limits, mode } = this, { accel: accels, jerk: jerks } = this.states;
    const R = rows.data, F = new Float32Array(rows.buffer);
    const curve = mode & CURVE, corner = mode & CORNER, scaled = mode & SCALED;
    for (let p = 0, r = ROW; p < n * PLAN; p += PLAN, r += ROW) {
      const i = r - ROW, dx = R[r + PX] - R[i + PX], dy = R[r + PY] - R[i + PY], dz = R[r + PZ] - R[i + PZ], e = R[r + DE];
      const accel = accels[R[r + STATE]], jerk = jerks[R[r + STATE]];
      let speed = F[r + FEED], length = 0, ux = 0, uy = 0, uz = 0, ue = 0, a = accel;
      const l = size(dx, dy, dz) / 1000;
      if (l > 0) {
        length = l;
        ux = dx / 1000 / l;
        uy = dy / 1000 / l;
        uz = dz / 1000 / l;
        ue = e / 1e5 / l;
      } else if (e && (R[r + FLAGS] & 127) !== 3) {
        length = Math.abs(e) / 1e5;
        ue = e < 0 ? -1 : 1;
      }
      if (!(speed > 0 && accel > 0 && jerk >= 0)) length = 0;
      P[p + LENGTH] = length;
      P[p + X] = ux;
      P[p + Y] = uy;
      P[p + Z] = uz;
      P[p + E] = ue;
      if (!length) continue;
      const flat = size(ux, uy, 0), was = size(this.lastX, this.lastY, 0);
      if (curve && flat > 0 && was > 0) {
        const turn = size(ux / flat - this.lastX / was, uy / flat - this.lastY / was, 0);
        if (turn < 0.5 && turn > 1e-5) speed = Math.min(speed, Math.sqrt((accel * l * flat) / turn));
      }
      if (!l) this.je = jerk;
      else if (dx || dy) this.jx = jerk;
      else this.jz = jerk;
      if (dz) a = Math.min(accel, this.zAccel / Math.abs(uz));
      const jx = this.jx, jz = this.jz, je = this.je;
      speed = Math.max(round(speed * 100), 1) / 100;
      let safe = 0;
      if (!corner) {
        safe = speed;
        for (let k = 0; k < 4; ++k) {
          const u = Math.abs(k === 0 ? ux : k === 1 ? uy : k === 2 ? uz : ue);
          let limit = k < 2 ? jx : k === 2 ? jz : je;
          if (u * speed > limit) {
            if (scaled) limit /= u;
            safe = Math.min(safe, limit);
          }
        }
      }
      P[p + SPEED] = P[p + CRUISE] = speed;
      P[p + ACCEL] = a;
      P[p + SAFE] = safe;
      P[p + SMOOTH] = Math.min(a, accel / 2);
      P[p + JX] = jx;
      P[p + JZ] = jz;
      P[p + JE] = je;
      this.lastX = ux;
      this.lastY = uy;
    }
    let next = -1;
    for (let i = n - 1; i >= 0; --i) {
      const p = i * PLAN;
      if (!P[p + LENGTH]) continue;
      limits[i] = next < 0 ? P[p + SAFE] : corner ? turning(P, p, next) : this.junction(p, next);
      next = p;
    }
    if (corner) this.smoothCruise(n);
    next = -1;
    for (let i = n - 1; i >= 0; --i) {
      const p = i * PLAN;
      if (!P[p + LENGTH]) continue;
      if (next >= 0) {
        const q = next * PLAN;
        limits[i] = Math.min(limits[i], Math.sqrt(limits[next] * limits[next] + 2 * P[q + ACCEL] * P[q + LENGTH]));
      }
      next = i;
    }
  }

  private smoothCruise(n: number) {
    const { plans: P, limits, energy: at } = this, start = ((this.v / 100) * this.v) / 100;
    let from = start, was = start, last = 0;
    for (let i = 0, p = 0; i < n; ++i, p += PLAN)
      if (P[p + LENGTH]) at[i] = was = Math.min(limits[i] * limits[i], was + 2 * P[p + LENGTH] * P[p + SMOOTH]);
    for (let i = n - 1; i >= 0; --i) {
      const p = i * PLAN;
      if (!P[p + LENGTH]) continue;
      at[i] = Math.min(at[i], last);
      last = at[i] + 2 * P[p + LENGTH] * P[p + SMOOTH];
    }
    for (let i = 0, p = 0; i < n; ++i, p += PLAN) {
      if (!P[p + LENGTH]) continue;
      P[p + CRUISE] = Math.min(P[p + CRUISE], Math.sqrt(0.5 * (from + at[i]) + P[p + LENGTH] * P[p + SMOOTH]));
      from = at[i];
    }
  }

  private junction(p: number, q: number): number {
    const P = this.plans, reverse = this.mode & REVERSE, to = P[q + SPEED];
    let v = Math.min(P[p + SPEED], to), keep = 1;
    for (let k = 0; k < 4; ++k) {
      const a = v * P[p + X + k], b = to * P[q + X + k];
      let jump = Math.abs(b - a);
      if (reverse && a * b < 0) jump = Math.max(Math.abs(a), Math.abs(b));
      const limit = P[q + (k < 2 ? JX : k === 2 ? JZ : JE)];
      if (jump * keep > limit) keep *= limit / (jump * keep);
    }
    v *= keep;
    return P[p + SAFE] > v * 0.99 && P[q + SAFE] > v * 0.99 ? P[q + SAFE] : v;
  }

  private motion(accel: number, length: number, v0: number, v1: number, top: number, moving: boolean): number {
    const up = (top * top - v0 * v0) / (2 * accel), down = (top * top - v1 * v1) / (2 * accel);
    this.took = (top - v0) / accel + (top - v1) / accel + Math.max(0, length - up - down) / top;
    let stops = 0;
    if (!moving) return 0;
    if (up > 1e-4 && up < length - 1e-4) {
      this.at0 = up;
      stops = 1;
    }
    if (down > 1e-4 && length - down > Math.min(up, length) + 1e-4) {
      if (stops) this.at1 = length - down;
      else this.at0 = length - down;
      ++stops;
    }
    return stops;
  }

  block(body: Uint8Array, at: Resume, n: number, rows: Rows, out: MoveChunk) {
    if (n > MAX_ROWS || n > out.count) throw new Error('invalid packed moves (rows)');
    this.resume(body, at);
    this.plan(n, rows);
    const { c, plans: P, limits, hv, twinPick } = this, base = this.count, count = out.count;
    const R = rows.data, F = new Float32Array(rows.buffer);
    const { pos, type, role, extruder, cp, actual, clearance } = out, extended = actual.length > 0;
    const outDe = out.de, outFeed = out.feed, outWidth = out.width, outHeight = out.height, outMm3 = out.mm3, outTime = out.time;
    const outState = out.state, outLine = out.gcode, outLayer = out.layer;
    let missed = 0, o = 0;
    for (let i = 0, p = 0; i < n; ++i, p += PLAN) {
      const g = i * ROW, r = g + ROW, now = R[r + FLAGS], twin = R[r + TWIN], t = now & 15, length = P[p + LENGTH];
      let top = 0, dt = 0, stops = 0;
      if (length > 0) {
        const accel = P[p + ACCEL], speed = P[p + SPEED];
        const v0 = this.v / 100, reach = 2 * accel * length;
        const low = Math.sqrt(Math.max(0, v0 * v0 - reach)), high = Math.sqrt(v0 * v0 + reach);
        const nt = i + 1 < n ? R[r + ROW + FLAGS] & 15 : 0;
        const plan = round(Math.max(low, Math.min(high, limits[i], speed)) * 100);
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
        top = Math.max(v0, v1, Math.min(P[p + CRUISE], Math.sqrt(accel * length + (v0 * v0 + v1 * v1) / 2)));
        if (top <= 0) top = 0.01;
        if (this.bit(c.kind + t)) {
          top = (round(top * 100) + this.num(c.cruise)) / 100;
          stops = this.motion(accel, length, v0, v1, top, t >= 8);
          if (this.bit(c.placed)) {
            stops = this.num(c.inner);
            if (stops < 0 || stops > 2) throw new Error('invalid packed moves (points)');
            for (let j = 0; j < stops; ++j) {
              const at = this.num(c.place) / 250;
              if (j) this.at1 = at;
              else this.at0 = at;
            }
          }
          if (!P[p + X] && !P[p + Y] && P[p + Z] && stops > 0 && top > v0 + 1 && top > v1 + 1 && top < speed - 1) {
            const a = round((top * top - (v0 * v0 + v1 * v1) / 2) / length / 10) * 10;
            if (a > 0) this.zAccel = a;
          }
        } else stops = this.motion(accel, length, v0, v1, top, t >= 8);
        dt = this.took;
      } else this.v += this.num(c.idle + t * NUM);
      dt += this.num(c.time + t * NUM) / 1e4;
      hv[(base + i) & MASK] = Math.max(this.v, 0);
      if (o + stops >= count) throw new Error('invalid packed moves (count)');
      const lerp = (R[g + FLAGS] & 127) === (now & 127);
      for (let j = 0; j <= stops; ++j, ++o) {
        const k = o * 4;
        if (j === stops) {
          pos[k] = R[r + PX] / 1000;
          pos[k + 1] = R[r + PY] / 1000;
          pos[k + 2] = R[r + PZ] / 1000;
          type[o] = now;
          outDe[o] = R[r + DE] / 1e5;
          outWidth[o] = F[r + WIDTH];
          outHeight[o] = F[r + HEIGHT];
          outTime[o] = dt;
        } else {
          const s = (j ? this.at1 : this.at0) / length, w = lerp ? s : 1;
          pos[k] = (R[g + PX] + s * (R[r + PX] - R[g + PX])) / 1000;
          pos[k + 1] = (R[g + PY] + s * (R[r + PY] - R[g + PY])) / 1000;
          pos[k + 2] = (R[g + PZ] + s * (R[r + PZ] - R[g + PZ])) / 1000;
          type[o] = now | 0x80;
          outDe[o] = w === 1 ? R[r + DE] / 1e5 : (R[g + DE] + w * (R[r + DE] - R[g + DE])) / 1e5;
          outWidth[o] = w === 1 ? F[r + WIDTH] : F[g + WIDTH] * (1 - w) + F[r + WIDTH] * w;
          outHeight[o] = w === 1 ? F[r + HEIGHT] : F[g + HEIGHT] * (1 - w) + F[r + HEIGHT] * w;
          outTime[o] = 0;
        }
        role[o] = now >>> 8;
        extruder[o] = now >>> 16;
        cp[o] = now >>> 24;
        outFeed[o] = F[r + FEED];
        outMm3[o] = F[r + MM3];
        outState[o] = R[r + STATE];
        outLine[o] = R[r + LINE];
        outLayer[o] = R[r + LAYER];
        if (this.bit(c.clearSame + ((this.clear === NONE ? 2 : 0) + (j === stops ? 0 : 1)) * 16 + t)) {
          const none = this.clear === NONE;
          if (!none && this.bit(c.clearNone)) this.clear = NONE;
          else this.lastClear = this.clear = this.lastClear + this.num(c.clearNum + (none ? NUM : 0));
        }
        if (extended) {
          actual[o] = j === stops ? this.v / 100 : top;
          clearance[o] = this.clear === NONE ? NaN : this.clear / 500;
        }
      }
    }
    if (o !== count) throw new Error('invalid packed moves (moves)');
    this.count += n;
    this.close();
  }
}

function turning(P: Float64Array, p: number, q: number): number {
  const px = P[p + X], py = P[p + Y], pz = P[p + Z], pe = P[p + E], qx = P[q + X], qy = P[q + Y], qz = P[q + Z], qe = P[q + E];
  const np = px || py || pz ? Math.sqrt(1 + pe * pe) : 1, nq = qx || qy || qz ? Math.sqrt(1 + qe * qe) : 1;
  let turn = -(px * qx + py * qy + pz * qz + pe * qe) / (np * nq);
  if (turn > 0.999999) return 0;
  turn = Math.max(turn, -0.999999);
  const s = Math.sqrt(0.5 * (1 - turn)), c = Math.sqrt(0.5 * (1 + turn)), quarter = (0.25 * s) / c;
  const jerk = P[q + JX], accel = P[q + ACCEL], from = P[p + ACCEL], fast = P[q + SPEED], was = P[p + SPEED];
  let v = (((jerk * jerk * 0.41421356237309515) / accel) * Math.min(from, accel) * s) / (1 - s);
  v = Math.min(v, 2 * P[q + LENGTH] * accel * quarter, 2 * P[p + LENGTH] * from * quarter, fast * fast, was * was);
  const e = Math.abs(qe - pe);
  if (e > 0) v = Math.min(v, 1 / (e * e));
  return Math.sqrt(v);
}
