export type MaterialKey = 'PLA' | 'PETG' | 'ABS' | 'ASA' | 'PC' | 'PA' | 'TPU';

export interface Material {
  rho: number;
  cp: number;
  k: number;
  alpha: number;
  tsol: number;
  E: number;
  nu: number;
  etaRef: number;
  tRef: number;
  bed: number;
  hold: number;
  string: number;
  drip: number;
}

export const MATERIALS: Record<MaterialKey, Material> = {
  PLA: { rho: 1240, cp: 1800, k: 0.13, alpha: 68e-6, tsol: 60, E: 3.5e9, nu: 0.36, etaRef: 1500, tRef: 215, bed: 60, hold: 6.0e6, string: 1, drip: 0.02 },
  PETG: { rho: 1270, cp: 1500, k: 0.2, alpha: 60e-6, tsol: 80, E: 2.1e9, nu: 0.38, etaRef: 2500, tRef: 245, bed: 80, hold: 6.5e6, string: 2.2, drip: 0.035 },
  ABS: { rho: 1040, cp: 1700, k: 0.17, alpha: 90e-6, tsol: 105, E: 2.2e9, nu: 0.35, etaRef: 2500, tRef: 255, bed: 100, hold: 2.0e6, string: 0.8, drip: 0.02 },
  ASA: { rho: 1070, cp: 1650, k: 0.17, alpha: 95e-6, tsol: 100, E: 2.0e9, nu: 0.35, etaRef: 2500, tRef: 260, bed: 100, hold: 2.0e6, string: 0.8, drip: 0.02 },
  PC: { rho: 1200, cp: 1250, k: 0.2, alpha: 68e-6, tsol: 145, E: 2.3e9, nu: 0.37, etaRef: 3500, tRef: 275, bed: 110, hold: 1.6e6, string: 0.7, drip: 0.015 },
  PA: { rho: 1140, cp: 1700, k: 0.25, alpha: 95e-6, tsol: 160, E: 1.4e9, nu: 0.4, etaRef: 800, tRef: 265, bed: 80, hold: 1.2e6, string: 1.6, drip: 0.04 },
  TPU: { rho: 1210, cp: 1800, k: 0.19, alpha: 150e-6, tsol: 120, E: 3e7, nu: 0.45, etaRef: 3000, tRef: 225, bed: 45, hold: 4.0e6, string: 2.5, drip: 0.05 },
};

export function materialOf(type: string | undefined): MaterialKey {
  const t = (type ?? '').toUpperCase();
  if (t.includes('PETG') || t.includes('PCTG') || t.includes('PET')) return 'PETG';
  if (t.includes('ASA')) return 'ASA';
  if (t.includes('ABS')) return 'ABS';
  if (t.includes('PC')) return 'PC';
  if (t.includes('PA') || t.includes('NYLON')) return 'PA';
  if (t.includes('TPU') || t.includes('TPE')) return 'TPU';
  return 'PLA';
}

export interface SimEnv {
  material: MaterialKey;
  nozzle: number | null;
  bed: number;
  chamber: number;
  draft: number;
  draftFrom: number;
  draftTemp: number;
  maxFlow: number;
  retract: number;
  brim: number;
  shield: boolean;
}

export interface SimMods {
  outerSpeed?: number;
  flowCap?: number;
  minLayerTime?: number;
  fanMin?: number;
  fanLayers?: [number, number];
  nozzleDelta?: number;
  retractAdd?: number;
}

export interface SimInput {
  n: number;
  pos: Float32Array;
  type: Uint8Array;
  role: Uint8Array;
  feed: Float32Array;
  width: Float32Array;
  height: Float32Array;
  mm3: Float32Array;
  time: Float32Array;
  de: Float32Array;
  layer: Uint32Array;
  state: Uint32Array;
  fan: Float32Array;
  temp: Float32Array;
  pa: Float32Array;
  actual: Float32Array | null;
}

export interface SimStats {
  ms: number;
  voxels: number;
  steps: number;
  dx: number;
  dz: number;
  samples: number;
  peakSub: number;
  hotShare: number;
  maxWarp: number;
  holdRatio: number;
  warpX: number;
  warpY: number;
  warpOnsetZ: number;
  maxSag: number;
  sagX: number;
  sagY: number;
  sagZ: number;
  glossJump: number;
  glossJumpZ: number;
  maxString: number;
  stringCount: number;
  printTime: number;
  bbox: [number, number, number, number, number, number];
}

export interface SimResult {
  thermal: Float32Array;
  warp: Float32Array;
  sag: Float32Array;
  sheen: Float32Array;
  string: Float32Array;
  exposed: Uint8Array;
  hotLayers: [number, number] | null;
  sagLayers: [number, number] | null;
  glossLayer: number;
  stats: SimStats;
}

const G = 9.81;
const PHI_MIN = 0.02;
const H_NAT = 6;
const H_RAD = 10;
const H_FAN = 120;
const FIL_AREA = Math.PI * 0.875 * 0.875;

export function prepareMoves(inp: SimInput, env: SimEnv, mods: SimMods) {
  const n = inp.n;
  const time = Float32Array.from(inp.time);
  const feed = Float32Array.from(inp.feed);
  const fan = new Float32Array(n);
  const temp = new Float32Array(n);
  const mat = MATERIALS[env.material];
  for (let i = 0; i < n; ++i) {
    const s = inp.state[i];
    let f = inp.fan[s] ?? 0;
    if (mods.fanMin !== undefined && (!mods.fanLayers || (inp.layer[i] >= mods.fanLayers[0] && inp.layer[i] <= mods.fanLayers[1]))) f = Math.max(f, mods.fanMin);
    fan[i] = f;
    const t0 = inp.temp[s] > 100 ? inp.temp[s] : mat.tRef;
    temp[i] = (env.nozzle ?? t0) + (mods.nozzleDelta ?? 0);
  }
  if (mods.outerSpeed) {
    for (let i = 1; i < n; ++i) {
      if ((inp.type[i] & 0x7f) !== 10 || (inp.role[i] !== 2 && inp.role[i] !== 3) || feed[i] <= 0) continue;
      const f = mods.outerSpeed;
      time[i] *= feed[i] / f;
      feed[i] = f;
    }
  }
  if (mods.flowCap) {
    for (let i = 1; i < n; ++i) {
      if ((inp.type[i] & 0x7f) !== 10 || !(inp.mm3[i] > 0) || feed[i] <= 0) continue;
      const f = mods.flowCap / inp.mm3[i];
      if (f >= feed[i]) continue;
      time[i] *= feed[i] / f;
      feed[i] = f;
    }
  }
  if (mods.minLayerTime) {
    const lt = new Map<number, number>();
    for (let i = 1; i < n; ++i) lt.set(inp.layer[i], (lt.get(inp.layer[i]) ?? 0) + time[i]);
    for (let i = 1; i < n; ++i) {
      if ((inp.type[i] & 0x7f) !== 10) continue;
      const total = lt.get(inp.layer[i]) ?? 0;
      if (total <= 0 || total >= mods.minLayerTime) continue;
      const s = mods.minLayerTime / total;
      time[i] *= s;
      feed[i] /= s;
    }
  }
  return { time, feed, fan, temp };
}

function viscosity(T: number, m: Material): number {
  if (T <= m.tsol) return 1e13;
  const d = T - m.tsol;
  const wlf = 1e12 * Math.pow(10, (-17.44 * d) / (51.6 + d));
  const arr = m.etaRef * Math.exp(-0.035 * (T - m.tRef));
  return wlf > arr ? wlf : arr;
}

const fluidity = new Map<Material, Float64Array>();
function invEta(T: number, m: Material): number {
  let lut = fluidity.get(m);
  if (!lut) {
    lut = new Float64Array(1201);
    for (let i = 0; i <= 1200; ++i) lut[i] = 1 / viscosity(m.tsol + i * 0.25, m);
    fluidity.set(m, lut);
  }
  const x = (T - m.tsol) * 4;
  if (x <= 0) return 0;
  if (x >= 1200) return lut[1200];
  const i = x | 0, f = x - i;
  return lut[i] * (1 - f) + lut[i + 1] * f;
}

function compliance(tExit: number, tEq: number, tau: number, soak: number, m: Material): number {
  let J = 1 / m.E;
  if (tExit <= m.tsol) return J;
  const tEnd = Math.max(m.tsol, tEq + 0.5);
  if (tEnd < tExit) {
    const u0 = Math.log(tExit - tEq), u1 = Math.log(tEnd - tEq), N = 10, du = (u0 - u1) / N;
    let s = 0;
    for (let j = 0; j <= N; ++j) {
      const w = j === 0 || j === N ? 0.5 : 1;
      s += w * invEta(tEq + Math.exp(u1 + j * du), m);
    }
    J += tau * s * du;
  }
  if (tEq + 0.5 > m.tsol) J += soak * invEta(tEq + 0.5, m);
  return J;
}

export function simulate(inp: SimInput, env: SimEnv, mods: SimMods = {}): SimResult {
  const t0 = performance.now();
  const n = inp.n;
  const mat = MATERIALS[env.material];
  const { time, feed, fan, temp } = prepareMoves(inp, env, mods);
  const pos = inp.pos, type = inp.type;
  const thermal = new Float32Array(n), warp = new Float32Array(n), sag = new Float32Array(n), sheen = new Float32Array(n), string = new Float32Array(n);
  const exposed = new Uint8Array(n);

  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity, bz1 = 0, ttot = 0, vmat = 0;
  const hs: number[] = [];
  for (let i = 1; i < n; ++i) {
    ttot += time[i];
    if ((type[i] & 0x7f) !== 10) continue;
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    if (!(z > 0)) continue;
    const px = pos[i * 3 - 3], py = pos[i * 3 - 2];
    bx0 = Math.min(bx0, x, px); bx1 = Math.max(bx1, x, px); by0 = Math.min(by0, y, py); by1 = Math.max(by1, y, py); bz1 = Math.max(bz1, z);
    if (hs.length < 4000 && inp.height[i] > 0) hs.push(inp.height[i]);
    vmat += inp.mm3[i] * Math.hypot(x - px, y - py, z - pos[i * 3 - 1]);
  }
  const emptyStats: SimStats = {
    ms: 0, voxels: 0, steps: 0, dx: 0, dz: 0, samples: 0, peakSub: 0, hotShare: 0, maxWarp: 0, holdRatio: 0, warpX: 0, warpY: 0, warpOnsetZ: -1,
    maxSag: 0, sagX: 0, sagY: 0, sagZ: 0, glossJump: 0, glossJumpZ: 0, maxString: 0, stringCount: 0, printTime: ttot, bbox: [0, 0, 0, 0, 0, 0],
  };
  if (!(bx1 > bx0)) return { thermal, warp, sag, sheen, string, exposed, hotLayers: null, sagLayers: null, glossLayer: -1, stats: emptyStats };
  hs.sort((a, b) => a - b);
  const hL = hs.length ? hs[hs.length >> 1] : 0.2;

  const margin = 3 + env.brim;
  const scale = Math.max(1, Math.cbrt(vmat / (0.6 * 80000 * hL)));
  const dx = Math.max(scale, Math.sqrt(((bx1 - bx0 + 2 * margin) * (by1 - by0 + 2 * margin)) / 40000));
  const dz = hL * Math.max(1, Math.round(scale));
  const nx = Math.ceil((bx1 - bx0 + 2 * margin) / dx) + 2, ny = Math.ceil((by1 - by0 + 2 * margin) / dx) + 2;
  const nz = Math.ceil(bz1 / dz) + 4;
  const nxy = nx * ny;
  const x0 = bx0 - margin - dx, y0 = by0 - margin - dx;

  const rhoc = mat.rho * mat.cp * 1e-9;
  const kmm = mat.k * 1e-3;
  const tAirAt = (z: number) => env.chamber + (env.bed - env.chamber) * 0.25 * Math.exp(-z / 6);
  const vx = Math.cos((env.draftFrom * Math.PI) / 180), vy = Math.sin((env.draftFrom * Math.PI) / 180);
  const draftOn = env.draft > 0;
  const hDraft = draftOn ? 27 * Math.sqrt(env.draft) * (env.shield ? 0.12 : 1) : 0;

  let vcap = 1 << 15;
  let KX = new Int32Array(vcap), KY = new Int32Array(vcap), KZ = new Int32Array(vcap), COL = new Int32Array(vcap);
  let T = new Float32Array(vcap), PHI = new Float32Array(vcap), GI = new Float32Array(vcap), TI = new Float32Array(vcap), TR = new Float32Array(vcap);
  let LOCK = new Float32Array(vcap), EPS = new Float32Array(vcap), SHADE = new Float32Array(vcap), TOPF = new Float32Array(vcap), FROZ = new Uint8Array(vcap), NB = new Int32Array(vcap * 6), LAY = new Int32Array(vcap);
  let nv = 0;
  let LNEXT = new Int32Array(vcap);
  const LHEAD = new Int32Array(nz).fill(-1);
  let hcap = 1 << 16, hkeys = new Float64Array(hcap).fill(-1), hvals = new Int32Array(hcap);
  const hslot = (key: number, keys: Float64Array, size: number) => {
    let h = (Math.imul((key % 2147483647) | 0, -1640531535) >>> 0) & (size - 1);
    while (keys[h] !== -1 && keys[h] !== key) h = (h + 1) & (size - 1);
    return h;
  };
  const find = (ix: number, iy: number, iz: number) => {
    if (ix < 0 || iy < 0 || iz < 0 || ix >= nx || iy >= ny || iz >= nz) return -1;
    const key = iz * nxy + iy * nx + ix;
    const h = hslot(key, hkeys, hcap);
    return hkeys[h] === key ? hvals[h] : -1;
  };
  const grow = () => {
    vcap *= 2;
    const gi = (a: Int32Array, m = 1) => { const b = new Int32Array(vcap * m); b.set(a); return b; };
    const gf = (a: Float32Array) => { const b = new Float32Array(vcap); b.set(a); return b; };
    KX = gi(KX); KY = gi(KY); KZ = gi(KZ); COL = gi(COL); NB = gi(NB, 6); LAY = gi(LAY); LNEXT = gi(LNEXT);
    T = gf(T); PHI = gf(PHI); GI = gf(GI); TI = gf(TI); TR = gf(TR); LOCK = gf(LOCK); EPS = gf(EPS); SHADE = gf(SHADE); TOPF = gf(TOPF);
    const f = new Uint8Array(vcap); f.set(FROZ); FROZ = f;
  };
  const rehash = () => {
    const size = hcap * 2, keys = new Float64Array(size).fill(-1), vals = new Int32Array(size);
    for (let h = 0; h < hcap; ++h) if (hkeys[h] !== -1) { const s = hslot(hkeys[h], keys, size); keys[s] = hkeys[h]; vals[s] = hvals[h]; }
    hcap = size; hkeys = keys; hvals = vals;
  };
  const DX = [-1, 1, 0, 0, 0, 0], DY = [0, 0, -1, 1, 0, 0], DZ = [0, 0, 0, 0, -1, 1];
  const add = (ix: number, iy: number, iz: number, t0v: number) => {
    if (nv === vcap) grow();
    if (nv * 2 >= hcap) rehash();
    const a = nv++;
    KX[a] = ix; KY[a] = iy; KZ[a] = iz; COL[a] = iy * nx + ix;
    LNEXT[a] = LHEAD[iz]; LHEAD[iz] = a;
    T[a] = t0v; PHI[a] = 0; GI[a] = 0; TI[a] = t0v; TR[a] = 0; LOCK[a] = 0; EPS[a] = 0; SHADE[a] = 1; TOPF[a] = 1; FROZ[a] = 0; LAY[a] = -1;
    const key = iz * nxy + iy * nx + ix;
    const h = hslot(key, hkeys, hcap);
    hkeys[h] = key; hvals[h] = a;
    for (let d = 0; d < 6; ++d) {
      const b = find(ix + DX[d], iy + DY[d], iz + DZ[d]);
      NB[a * 6 + d] = b;
      if (b >= 0) NB[b * 6 + (d ^ 1)] = a;
    }
    return a;
  };

  const colH = new Float32Array(nxy);
  const bedT = new Float32Array(nxy).fill(env.bed);
  if (draftOn) {
    const drop0 = 0.3 * (env.bed - env.draftTemp) * (hDraft / (hDraft + 60));
    let lead = Infinity;
    for (const [px, py] of [[bx0, by0], [bx1, by0], [bx0, by1], [bx1, by1]]) lead = Math.min(lead, px * vx + py * vy);
    for (let iy = 0; iy < ny; ++iy) for (let ix = 0; ix < nx; ++ix) {
      const xw = Math.max(0, (x0 + (ix + 0.5) * dx) * vx + (y0 + (iy + 0.5) * dx) * vy - lead + 5);
      bedT[iy * nx + ix] = env.bed - drop0 * Math.sqrt(10 / (xw + 10));
    }
  }
  const nb8 = (nxy + 7) >> 3;
  const occ = new Uint8Array(nz * nb8), ext = new Uint8Array(nz * nb8).fill(255);
  const levelDirty = new Uint8Array(nz);
  const queue = new Int32Array(nxy), seen = new Uint8Array(nxy);
  const floodLevel = (k: number) => {
    const base = k * nb8;
    for (let c = 0; c < nxy; ++c) seen[c] = (occ[base + (c >> 3)] >> (c & 7)) & 1 ? 2 : 0;
    let qh = 0, qt = 0;
    const push = (c: number) => { if (seen[c] === 0) { seen[c] = 1; queue[qt++] = c; } };
    for (let ix = 0; ix < nx; ++ix) { push(ix); push((ny - 1) * nx + ix); }
    for (let iy = 0; iy < ny; ++iy) { push(iy * nx); push(iy * nx + nx - 1); }
    while (qh < qt) {
      const c = queue[qh++], ix = c % nx;
      if (ix > 0) push(c - 1);
      if (ix < nx - 1) push(c + 1);
      if (c >= nx) push(c - nx);
      if (c + nx < nxy) push(c + nx);
    }
    for (let b = 0; b < nb8; ++b) {
      let v = 0;
      for (let j = 0; j < 8; ++j) { const c = (b << 3) + j; if (c < nxy && seen[c] === 1) v |= 1 << j; }
      ext[base + b] = v;
    }
  };
  const colW = new Float64Array(nxy), colE = new Float64Array(nxy);
  const cf = 4, ncx = Math.ceil((nx * dx) / cf) + 1, ncy = Math.ceil((ny * dx) / cf) + 1;
  const fanDose = new Float32Array(ncx * ncy), fanMap = new Float32Array(ncx * ncy), fanTmp = new Float32Array(ncx * ncy);
  let fanStep = 0, zNoz = 0;

  let df = 0.5;
  while (((bx1 - bx0 + 2 * margin) / df) * ((by1 - by0 + 2 * margin) / df) > 4e6) df *= 1.25;
  const fx = Math.ceil((bx1 - bx0 + 2 * margin) / df) + 4, fy = Math.ceil((by1 - by0 + 2 * margin) / df) + 4;
  const fx0 = bx0 - margin - 2 * df, fy0 = by0 - margin - 2 * df;
  const zTop = new Float32Array(fx * fy), zPrev = new Float32Array(fx * fy), wTop = new Float32Array(fx * fy), wPrev = new Float32Array(fx * fy);
  const stamp = new Int32Array(fx * fy).fill(-1), local = new Int32Array(fx * fy).fill(-1);

  let cap = 1 << 12;
  let cCell = new Int32Array(cap), cJ = new Float32Array(cap), cPhi = new Float32Array(cap), cWb = new Float32Array(cap), cH = new Float32Array(cap), cCnt = new Float32Array(cap), cNs = new Float32Array(cap);
  let nCells = 0;
  let sMove = new Int32Array(1 << 14), sCell = new Int32Array(1 << 14), nSamp = 0;
  const growCells = () => {
    cap *= 2;
    const g = <A extends Float32Array | Int32Array>(a: A): A => { const b = new (a.constructor as new (n: number) => A)(cap); b.set(a); return b; };
    cCell = g(cCell); cJ = g(cJ); cPhi = g(cPhi); cWb = g(cWb); cH = g(cH); cCnt = g(cCnt); cNs = g(cNs);
  };

  const cellC = (a: number) => rhoc * dx * dx * dz * Math.max(PHI[a], 0.05);
  const voxelT = (a: number, t: number) => {
    const g = GI[a];
    if (g <= 0) return T[a];
    return TI[a] + (T[a] - TI[a]) * Math.exp((-(t - TR[a]) * g) / cellC(a));
  };

  const shadeOf = (a: number) => {
    const z = (KZ[a] + 0.5) * dz;
    let s = 1, px = KX[a] + 0.5, py = KY[a] + 0.5, run = 0, open = true;
    const att = Math.exp(-dx / 6);
    for (let k = 0; k < 200 && (s > 0.02 || open); ++k) {
      px -= vx; py -= vy;
      const ix = Math.floor(px), iy = Math.floor(py);
      if (ix < 0 || iy < 0 || ix >= nx || iy >= ny) break;
      const hcol = colH[iy * nx + ix];
      if (hcol >= z + dz) s *= att;
      if (open && hcol >= z - 2 * dz) run += dx; else open = false;
    }
    TOPF[a] = Math.min(1, Math.sqrt(5 / (run + 2)));
    return s;
  };

  const freezeLock = (a: number) => {
    if (KZ[a] === 0) return 0;
    const c = COL[a];
    if (colW[c] > 0) return colE[c] / colW[c];
    let s = 0, w = 0;
    for (let d = 0; d < 4; ++d) {
      const o = d === 0 ? c - 1 : d === 1 ? c + 1 : d === 2 ? c - nx : c + nx;
      if (o >= 0 && o < nxy && colW[o] > 0) { s += colE[o]; w += colW[o]; }
    }
    return w > 0 ? s / w : 0;
  };
  const setFrozen = (a: number, on: boolean) => {
    const c = COL[a], p = PHI[a];
    if (on) {
      LOCK[a] = freezeLock(a);
      const e = LOCK[a] - mat.alpha * (mat.tsol - T[a]);
      EPS[a] = e; colW[c] += p; colE[c] += p * e; FROZ[a] = 1;
    } else {
      colW[c] -= p; colE[c] -= p * EPS[a]; EPS[a] = 0; FROZ[a] = 0;
    }
  };

  const layerTimes = new Map<number, number>();
  for (let i = 1; i < n; ++i) layerTimes.set(inp.layer[i], (layerTimes.get(inp.layer[i]) ?? 0) + time[i]);
  const lts = [...layerTimes.values()].filter((v) => v > 0).sort((p, q) => p - q);
  const ltMed = lts.length ? lts[lts.length >> 1] : ttot;
  const stepDt = Math.min(30, Math.max(1.5, Math.min(ttot / 150, 0.8 * ltMed)));
  const tAirLv = new Float32Array(nz);
  for (let k = 0; k < nz; ++k) tAirLv[k] = tAirAt((k + 0.5) * dz);
  let steps = 0;
  const latA = dx * dz, topA = dx * dx;
  const hBedC = 1 / (1 / 1500e-6 + (dz / 2) / kmm);

  let BAND = new Int32Array(0), bandList = new Int32Array(0), bandOld = new Float32Array(0), bandPos = new Int32Array(0);
  let lnA = new Int32Array(64), lnDg = new Float64Array(64), lnR = new Float64Array(64), lnUp = new Float64Array(64), lnDn = new Float64Array(64), lnC = new Float64Array(64), lnD = new Float64Array(64), lnG = new Float64Array(64), lnGT = new Float64Array(64);
  let cDiag = 0, cRhs = 0, cUp = 0, cDn = 0, cG = 0, cGT = 0;
  const FANF = [0.6, 0.6, 0.6, 0.6, 0.3, 1];
  const FACE = [1.4 * vx, -1.4 * vx, 1.4 * vy, -1.4 * vy, 0.3, 0.6].map((f) => Math.max(0.3, f));
  const coef = (a: number, dtE: number, tOld: number, fanBase: number, depth: number, band: number) => {
    const zc = (KZ[a] + 0.5) * dz;
    const p = PHI[a];
    const C = rhoc * dx * dx * dz * Math.max(p, 0.05);
    const tAir = tAirLv[KZ[a]];
    const ix = KX[a], iy = KY[a];
    const ci = Math.min(ncx - 1, ((ix * dx) / cf) | 0) + Math.min(ncy - 1, ((iy * dx) / cf) | 0) * ncx;
    const jet = depth < 4 ? fanMap[ci] : 0;
    const hTop = H_FAN * (jet + 0.08 * fanBase);
    const hd0 = hDraft * SHADE[a];
    const tk = T[a] + 273, ak = tAir + 273;
    const hrad = 0.9 * 5.67e-8 * (tk * tk + ak * ak) * (tk + ak);
    let sg = 0, sgt = 0, ga = 0, gat = 0, gu = 0, gd = 0, gnt = 0;
    for (let d = 0; d < 6; ++d) {
      const b = NB[a * 6 + d];
      const vert = d >= 4;
      const area = vert ? topA : latA, dist = vert ? dz : dx;
      if (b >= 0 && PHI[b] >= PHI_MIN) {
        const q = PHI[b];
        const g = (((kmm * 2 * p * q) / (p + q)) * area) / dist;
        sg += g;
        gnt += g * T[b];
        if (band && vert && BAND[b] === band) { if (d === 4) gd = g; else gu = g; }
        else sgt += g * T[b];
        continue;
      }
      if (d === 4 && KZ[a] === 0) { const g = hBedC * topA * Math.max(p, 0.3); sg += g; sgt += g * bedT[COL[a]]; gnt += g * bedT[COL[a]]; continue; }
      const kk = KZ[a] + DZ[d], cc = (iy + DY[d]) * nx + ix + DX[d];
      const open = (ext[kk * nb8 + (cc >> 3)] >> (cc & 7)) & 1;
      if (d === 5 ? colH[COL[a]] > zc + 2 * dz && !open : !open) continue;
      const hfan = hTop * FANF[d];
      const hd = d === 5 ? hDraft * TOPF[a] : hd0 * FACE[d];
      const hs = H_NAT + hrad + hfan + hd;
      const g = hs * 1e-6 * area;
      ga += g;
      gat += (g * ((H_NAT + hrad + hfan) * tAir + hd * env.draftTemp)) / hs;
    }
    cDiag = C / dtE + sg + ga;
    cRhs = (C / dtE) * tOld + sgt + gat;
    cUp = gu; cDn = gd;
    cG = sg + ga; cGT = gnt + gat;
  };
  const finish = (a: number, tNow: number) => {
    GI[a] = cG; TI[a] = cG > 0 ? cGT / cG : T[a]; TR[a] = tNow;
    const p = PHI[a], tn = T[a];
    if (p < PHI_MIN) return;
    if (FROZ[a]) {
      if (tn > mat.tsol + 3) setFrozen(a, false);
      else { const e = LOCK[a] - mat.alpha * (mat.tsol - tn); colE[COL[a]] += p * (e - EPS[a]); EPS[a] = e; }
    } else if (tn < mat.tsol) setFrozen(a, true);
  };

  const step = (tNow: number) => {
    const dt = stepDt;
    for (let pass = 0; pass < 2; ++pass) {
      const src = pass === 0 ? fanDose : fanTmp, dst = pass === 0 ? fanTmp : fanMap;
      for (let j = 0; j < ncy; ++j) for (let i = 0; i < ncx; ++i) {
        let s = 0;
        for (let d = -6; d <= 6; ++d) {
          const ad = d < 0 ? -d : d, w = ad <= 3 ? 1 : (7 - ad) / 4;
          const ii = pass === 0 ? i + d : i, jj = pass === 0 ? j : j + d;
          if (ii < 0 || jj < 0 || ii >= ncx || jj >= ncy) continue;
          s += w * src[jj * ncx + ii];
        }
        dst[j * ncx + i] = pass === 0 ? s : Math.min(1, s / dt);
      }
    }
    fanDose.fill(0);
    for (let k = 0; k < nz; ++k) if (levelDirty[k]) { floodLevel(k); levelDirty[k] = 0; }
    const fanBase = fanStep / dt;
    fanStep = 0;
    if (BAND.length < vcap) { BAND = new Int32Array(vcap); bandList = new Int32Array(vcap); bandOld = new Float32Array(vcap); bandPos = new Int32Array(vcap); }
    const band = steps + 1;
    let nb = 0;
    let kBand = Math.max(0, Math.floor((zNoz - 3.5) / dz)), inBand = 0;
    for (let k = Math.min(nz - 1, Math.floor(zNoz / dz) + 2); k >= kBand; --k) {
      for (let a = LHEAD[k]; a >= 0; a = LNEXT[a]) inBand++;
      if (inBand > 12000 && zNoz - (k + 0.5) * dz > 3 * dz) { kBand = k; break; }
    }
    for (let k = 0; k < nz; ++k) {
      if (LHEAD[k] < 0) continue;
      const depth = zNoz - (k + 0.5) * dz;
      if (k >= kBand) {
        for (let a = LHEAD[k]; a >= 0; a = LNEXT[a]) {
          BAND[a] = band; bandPos[a] = nb; bandList[nb] = a; bandOld[nb++] = T[a];
          if (draftOn && depth < 4 && (a + steps) % 4 === 0) SHADE[a] = shadeOf(a);
        }
        continue;
      }
      const m = depth < 20 ? 16 : 64;
      if ((k + steps) % m !== 0) continue;
      for (let a = LHEAD[k]; a >= 0; a = LNEXT[a]) {
        coef(a, dt * m, T[a], fanBase, depth, 0);
        T[a] = cRhs / cDiag;
        finish(a, tNow);
      }
    }
    {
      for (let j0 = 0; j0 < nb; ++j0) {
        const j = (steps & 1) === 0 ? j0 : nb - 1 - j0;
        const start = bandList[j];
        const dn = NB[start * 6 + 4];
        if (dn >= 0 && BAND[dn] === band) continue;
        let m = 0;
        for (let a = start; a >= 0 && BAND[a] === band; a = NB[a * 6 + 5]) {
          if (m === lnA.length) {
            const g = (x: Float64Array) => { const y = new Float64Array(m * 2); y.set(x); return y; };
            const ga2 = new Int32Array(m * 2); ga2.set(lnA); lnA = ga2;
            lnDg = g(lnDg); lnR = g(lnR); lnUp = g(lnUp); lnDn = g(lnDn); lnC = g(lnC); lnD = g(lnD); lnG = g(lnG); lnGT = g(lnGT);
          }
          coef(a, dt, bandOld[bandPos[a]], fanBase, zNoz - (KZ[a] + 0.5) * dz, band);
          lnA[m] = a; lnDg[m] = cDiag; lnR[m] = cRhs; lnUp[m] = cUp; lnDn[m] = cDn; lnG[m] = cG; lnGT[m] = cGT;
          m++;
        }
        for (let i = 0; i < m; ++i) {
          const sub = i > 0 ? -lnDn[i] : 0;
          const den = lnDg[i] - (i > 0 ? sub * lnC[i - 1] : 0);
          lnC[i] = -lnUp[i] / den;
          lnD[i] = (lnR[i] - (i > 0 ? sub * lnD[i - 1] : 0)) / den;
        }
        for (let i = m - 1; i >= 0; --i) {
          const v = lnD[i] - (i < m - 1 ? lnC[i] * T[lnA[i + 1]] : 0);
          T[lnA[i]] = v;
        }
        for (let i = 0; i < m; ++i) { cG = lnG[i]; cGT = lnGT[i]; finish(lnA[i], tNow); }
      }
    }
    steps++;
    if (tNow >= nextCk) { warpSolve(); nextCk += ckEvery; }
  };

  const ncol = nxy;
  const peeled = new Uint8Array(ncol);
  let wPlate = new Float64Array(0), plateMap = new Int32Array(0), plateCells = new Int32Array(0), plateContact = new Uint8Array(0);
  let warpOnsetZ = -1, holdRatio = 0, zPrinted = 0;

  const warpSolve = (final = false) => {
    const S0 = new Float64Array(ncol), S1 = new Float64Array(ncol), S2 = new Float64Array(ncol), M0 = new Float64Array(ncol), M1 = new Float64Array(ncol), W = new Float64Array(ncol);
    const contact = new Uint8Array(ncol);
    const dzm = dz * 1e-3;
    for (let a = 0; a < nv; ++a) {
      const p = PHI[a];
      if (p < PHI_MIN) continue;
      const c = COL[a];
      const E = mat.E * Math.min(1, p) * (FROZ[a] ? 1 : 1e-4);
      const z = (KZ[a] + 0.5) * dzm;
      const e = FROZ[a] ? EPS[a] : 0;
      S0[c] += E * dzm; S1[c] += E * z * dzm; S2[c] += E * (z * z * dzm + (dzm * dzm * dzm) / 12);
      M0[c] += E * e * dzm; M1[c] += E * e * z * dzm;
      W[c] += mat.rho * p * dzm * G;
      if (KZ[a] === 0) contact[c] = 1;
    }
    if (env.brim > 0) {
      const r = Math.ceil(env.brim / dx), base = contact.slice();
      for (let iy = 0; iy < ny; ++iy) for (let ix = 0; ix < nx; ++ix) {
        const c = iy * nx + ix;
        if (base[c] || S0[c] > 0) continue;
        let near = false;
        for (let dy = -r; dy <= r && !near; ++dy) for (let dxx = -r; dxx <= r; ++dxx) {
          const jx = ix + dxx, jy = iy + dy;
          if (jx < 0 || jy < 0 || jx >= nx || jy >= ny || dxx * dxx + dy * dy > r * r) continue;
          if (base[jy * nx + jx]) { near = true; break; }
        }
        if (!near) continue;
        const hb = hL * 1e-3, E = mat.E;
        S0[c] = E * hb; S1[c] = (E * hb * hb) / 2; S2[c] = (E * hb * hb * hb) / 3;
        contact[c] = 1;
      }
    }
    const map = new Int32Array(ncol).fill(-1);
    const cells: number[] = [];
    for (let c = 0; c < ncol; ++c) if (S0[c] > 0) { map[c] = cells.length; cells.push(c); }
    const m = cells.length;
    if (!m) return;
    const h = dx * 1e-3, nu = mat.nu, h2 = h * h;
    const D = new Float64Array(m), MT = new Float64Array(m), con = new Uint8Array(m), f = new Float64Array(m), diag = new Float64Array(m);
    const KB = new Float64Array(m), HOLD = new Float64Array(m);
    for (let j = 0; j < m; ++j) {
      const tb = bedT[cells[j]];
      KB[j] = ((mat.E * Math.min(1, Math.max(0.03, 1 / (1 + Math.exp((tb - mat.tsol + 12) / 4))))) / 4e-4) * h2;
      HOLD[j] = mat.hold * Math.max(0.15, Math.exp(-(((tb - mat.bed) / 35) ** 2))) * Math.sqrt(dx);
    }
    let kb = 0;
    for (let j = 0; j < m; ++j) kb = Math.max(kb, KB[j]);
    for (let j = 0; j < m; ++j) {
      const c = cells[j];
      const zn = S1[c] / S0[c];
      D[j] = (S2[c] - S1[c] * zn) / (1 - nu * nu);
      MT[j] = (M1[c] - zn * M0[c]) / (1 - nu);
      con[j] = contact[c];
      f[j] = -W[c] * h2;
    }
    const L = new Int32Array(m).fill(-1), R = new Int32Array(m).fill(-1), U = new Int32Array(m).fill(-1), Dn = new Int32Array(m).fill(-1), RU = new Int32Array(m).fill(-1);
    for (let j = 0; j < m; ++j) {
      const c = cells[j], ix = c % nx;
      if (ix > 0) L[j] = map[c - 1];
      if (ix < nx - 1) R[j] = map[c + 1];
      if (c >= nx) Dn[j] = map[c - nx];
      if (c + nx < ncol) U[j] = map[c + nx];
      if (ix < nx - 1 && c + nx + 1 < ncol && R[j] >= 0 && U[j] >= 0) RU[j] = map[c + nx + 1];
    }
    for (let j = 0; j < m; ++j) {
      if (L[j] >= 0 && R[j] >= 0) {
        f[L[j]] -= MT[j]; f[j] += 2 * MT[j]; f[R[j]] -= MT[j];
        diag[L[j]] += D[j] / h2; diag[j] += (4 * D[j]) / h2; diag[R[j]] += D[j] / h2;
      }
      if (Dn[j] >= 0 && U[j] >= 0) {
        f[Dn[j]] -= MT[j]; f[j] += 2 * MT[j]; f[U[j]] -= MT[j];
        diag[Dn[j]] += D[j] / h2; diag[j] += (4 * D[j]) / h2; diag[U[j]] += D[j] / h2;
      }
      if (RU[j] >= 0) {
        const r = R[j], u = U[j], ru = RU[j];
        const Dq = (0.25 * (D[j] + D[r] + D[u] + D[ru]) * 2 * (1 - nu)) / h2;
        diag[j] += Dq; diag[r] += Dq; diag[u] += Dq; diag[ru] += Dq;
      }
    }
    let maxDiag = 0;
    for (let j = 0; j < m; ++j) maxDiag = Math.max(maxDiag, diag[j]);
    const reg = maxDiag * 1e-9 + kb * 1e-9;
    const spring = new Float64Array(m);
    const apply = (x: Float64Array, y: Float64Array) => {
      for (let j = 0; j < m; ++j) y[j] = (spring[j] + reg) * x[j];
      for (let j = 0; j < m; ++j) {
        const l = L[j], r = R[j], d = Dn[j], u = U[j];
        const hx = l >= 0 && r >= 0, hy = d >= 0 && u >= 0;
        const kxx = hx ? (x[l] - 2 * x[j] + x[r]) / h2 : 0, kyy = hy ? (x[d] - 2 * x[j] + x[u]) / h2 : 0;
        if (hx) { const mx = D[j] * (kxx + nu * kyy); y[l] += mx; y[j] -= 2 * mx; y[r] += mx; }
        if (hy) { const my = D[j] * (kyy + nu * kxx); y[d] += my; y[j] -= 2 * my; y[u] += my; }
        const ru = RU[j];
        if (ru >= 0) {
          const kxy = (x[ru] - x[r] - x[u] + x[j]) / h2;
          const mq = 0.25 * (D[j] + D[r] + D[u] + D[ru]) * 2 * (1 - nu) * kxy;
          y[j] += mq; y[ru] += mq; y[r] -= mq; y[u] -= mq;
        }
      }
    };
    const w = new Float64Array(m);
    if (plateMap.length === ncol) for (let j = 0; j < m; ++j) { const o = plateMap[cells[j]]; if (o >= 0 && o < wPlate.length) w[j] = wPlate[o]; }
    const rr = new Float64Array(m), zz = new Float64Array(m), pp = new Float64Array(m), Ap = new Float64Array(m);
    const solve = () => {
      apply(w, Ap);
      let fn = 0;
      for (let j = 0; j < m; ++j) { rr[j] = f[j] - Ap[j]; fn += f[j] * f[j]; }
      const tol = 1e-8 * fn;
      let rz = 0;
      for (let j = 0; j < m; ++j) { zz[j] = rr[j] / (diag[j] + spring[j] + reg); pp[j] = zz[j]; rz += rr[j] * zz[j]; }
      for (let it = 0, itMax = final ? 500 : 120; it < itMax; ++it) {
        apply(pp, Ap);
        let pAp = 0;
        for (let j = 0; j < m; ++j) pAp += pp[j] * Ap[j];
        if (!(pAp > 0)) break;
        const al = rz / pAp;
        let rn = 0;
        for (let j = 0; j < m; ++j) { w[j] += al * pp[j]; rr[j] -= al * Ap[j]; rn += rr[j] * rr[j]; }
        if (rn <= tol) break;
        let rz2 = 0;
        for (let j = 0; j < m; ++j) { zz[j] = rr[j] / (diag[j] + spring[j] + reg); rz2 += rr[j] * zz[j]; }
        const be = rz2 / rz;
        rz = rz2;
        for (let j = 0; j < m; ++j) pp[j] = zz[j] + be * pp[j];
      }
    };
    for (let j = 0; j < m; ++j) spring[j] = con[j] ? (peeled[cells[j]] ? 0 : KB[j]) : 0;
    let ratio = 0;
    for (let round = 0, rounds = final ? 4 : 3; round < rounds; ++round) {
      solve();
      let changed = false;
      ratio = 0;
      for (let j = 0; j < m; ++j) {
        if (!con[j]) continue;
        const c = cells[j];
        const pull = (KB[j] * w[j]) / h2;
        if (!peeled[c]) {
          ratio = Math.max(ratio, pull / HOLD[j]);
          if (pull > HOLD[j]) { peeled[c] = 1; changed = true; }
        }
        const want = peeled[c] ? (w[j] < 0 ? KB[j] : 0) : KB[j];
        if (want !== spring[j]) { spring[j] = want; changed = true; }
      }
      if (!changed) break;
    }
    holdRatio = Math.max(holdRatio, ratio);
    if (warpOnsetZ < 0) for (let j = 0; j < m; ++j) if (peeled[cells[j]] && w[j] > 2e-5) { warpOnsetZ = zPrinted; break; }
    wPlate = w; plateMap = map; plateCells = Int32Array.from(cells); plateContact = con;
  };

  const ckEvery = ttot / 3;
  let nextCk = ckEvery;

  let lsCap = 0, lsDg = new Float64Array(0), lsRhs = lsDg, lsNb = new Int32Array(0), lsKn = lsDg, lsW = lsDg, lsR = lsDg, lsZ = lsDg, lsP = lsDg, lsAp = lsDg;
  const layerSolve = (layerId: number) => {
    const m = nCells;
    if (!m) return;
    for (let j = 0; j < m; ++j) local[cCell[j]] = j;
    const dfm = df * 1e-3;
    const A = dfm * dfm;
    if (lsCap < m) {
      lsCap = Math.max(m, lsCap * 2);
      lsDg = new Float64Array(lsCap); lsRhs = new Float64Array(lsCap); lsNb = new Int32Array(lsCap * 4); lsKn = new Float64Array(lsCap * 4);
      lsW = new Float64Array(lsCap); lsR = new Float64Array(lsCap); lsZ = new Float64Array(lsCap); lsP = new Float64Array(lsCap); lsAp = new Float64Array(lsCap);
    }
    const dg = lsDg, rhs = lsRhs, nb = lsNb, kn = lsKn;
    nb.fill(-1, 0, m * 4);
    for (let j = 0; j < m; ++j) {
      const c = cCell[j], cnt = cCnt[j];
      const J = cJ[j] / cnt, hm = (cH[j] / cnt) * 1e-3;
      const ks = (cPhi[j] * A) / (J * hm) + 1e-9;
      dg[j] = ks;
      rhs[j] = mat.rho * G * hm * A + ks * (cNs[j] > 0 ? cWb[j] / cNs[j] : 0);
      for (let d = 0; d < 4; ++d) {
        const o = d === 0 ? c - 1 : d === 1 ? c + 1 : d === 2 ? c - fx : c + fx;
        if (o < 0 || o >= stamp.length || stamp[o] !== layerId) continue;
        const l = local[o];
        if (l < 0) continue;
        const kk = hm / (1.5 * (J + cJ[l] / cCnt[l]));
        nb[j * 4 + d] = l; kn[j * 4 + d] = kk; dg[j] += kk;
      }
    }
    const w = lsW, r = lsR, z = lsZ, p = lsP, Ap = lsAp;
    for (let j = 0; j < m; ++j) w[j] = rhs[j] / dg[j];
    const mul = (x: Float64Array, y: Float64Array) => {
      for (let j = 0; j < m; ++j) {
        let s = dg[j] * x[j];
        for (let d = 0; d < 4; ++d) { const l = nb[j * 4 + d]; if (l >= 0) s -= kn[j * 4 + d] * x[l]; }
        y[j] = s;
      }
    };
    mul(w, Ap);
    let rz = 0, bn = 0;
    for (let j = 0; j < m; ++j) { r[j] = rhs[j] - Ap[j]; z[j] = r[j] / dg[j]; p[j] = z[j]; rz += r[j] * z[j]; bn += (rhs[j] * rhs[j]) / (dg[j] * dg[j]); }
    for (let it = 0; it < 120 && rz > 1e-9 * bn; ++it) {
      mul(p, Ap);
      let pAp = 0;
      for (let j = 0; j < m; ++j) pAp += p[j] * Ap[j];
      if (!(pAp > 0)) break;
      const al = rz / pAp;
      let rz2 = 0;
      for (let j = 0; j < m; ++j) { w[j] += al * p[j]; r[j] -= al * Ap[j]; z[j] = r[j] / dg[j]; rz2 += r[j] * z[j]; }
      const be = rz2 / rz;
      rz = rz2;
      for (let j = 0; j < m; ++j) p[j] = z[j] + be * p[j];
    }
    for (let j = 0; j < m; ++j) {
      const c = cCell[j];
      wTop[c] = w[j] > 0 ? Math.min(w[j], 0.004) : 0;
      local[c] = -1;
    }
    for (let s = 0; s < nSamp; ++s) sag[sMove[s]] += wTop[sCell[s]] * 1000;
    nCells = 0;
  };

  let curLayer = -1;
  let pSup = 0, pWb = 0, pX = 0, pY = 0, pZb = 0, pH = 0;
  const probe = (ox: number, oy: number, weight: number) => {
    if (pZb < 0.6 * pH + 0.1) { pSup += weight; return; }
    const ci = Math.floor((pX + ox - fx0) / df), cj = Math.floor((pY + oy - fy0) / df);
    if (ci < 0 || cj < 0 || ci >= fx || cj >= fy) return;
    const c = cj * fx + ci;
    const own = stamp[c] === curLayer;
    const top = own ? zPrev[c] : zTop[c];
    if (top >= pZb - 0.6 * pH) { pSup += weight; pWb += weight * (own ? wPrev[c] : wTop[c]); }
  };
  const side = (qx: number, qy: number, z: number, hgt: number) => {
    const ci = Math.floor((qx - fx0) / df), cj = Math.floor((qy - fy0) / df);
    if (ci < 0 || cj < 0 || ci >= fx || cj >= fy) return 0;
    const c = cj * fx + ci;
    return stamp[c] === curLayer || zTop[c] >= z - 0.5 * hgt ? 1 : 0;
  };

  const samplesPerMove = new Uint16Array(n);
  let t = 0, nextStep = stepDt, samples = 0;
  let qf = 0, vc = 0, retracted = false, lastExtrude = -1, pulled = 0;
  let peakSub = 0, hotCount = 0, extrCount = 0;
  const hotByLayer = new Map<number, [number, number]>();
  let lastKey = -1, lastA = -1;

  for (let i = 1; i < n; ++i) {
    while (t >= nextStep) { step(nextStep); nextStep += stepDt; }
    const ty = type[i] & 0x7f;
    const dtm = time[i];
    const pa = inp.pa[inp.state[i]];
    if (ty === 1) { const r = Math.max(0, -inp.de[i]) * FIL_AREA; vc -= r; pulled += r; retracted = true; t += dtm; continue; }
    if (ty === 2) { const r = Math.max(0, inp.de[i]) * FIL_AREA; vc += r; pulled = Math.max(0, pulled - r); t += dtm; continue; }
    if (ty === 9) { if (inp.de[i] < 0) { vc += inp.de[i] * FIL_AREA; pulled -= inp.de[i] * FIL_AREA; retracted = true; } t += dtm; continue; }
    if (ty === 8) {
      if (lastExtrude >= 0 && !retracted && dtm > 0) { const r = (env.retract + (mods.retractAdd ?? 0)) * FIL_AREA; vc -= r; pulled += r; retracted = true; }
      else if (mods.retractAdd && retracted && (type[i - 1] & 0x7f) !== 8) { vc -= mods.retractAdd * FIL_AREA; pulled += mods.retractAdd * FIL_AREA; }
      const Tn = temp[i];
      const tau = 0.035 * Math.sqrt(viscosity(Tn, mat) / viscosity(mat.tRef, mat));
      const push = Math.max(0, vc) * (1 - Math.exp(-dtm / tau));
      vc -= push;
      const ooze = push + mat.drip * dtm * Math.exp(0.05 * (Tn - mat.tRef)) * Math.exp(-pulled / 1.2);
      const px = pos[i * 3 - 3], py = pos[i * 3 - 2], pz = pos[i * 3 - 1];
      const qx = pos[i * 3], qy = pos[i * 3 + 1];
      const len = Math.hypot(qx - px, qy - py);
      let gap = 0;
      for (let s = 1; s <= 4; ++s) {
        const ci = Math.floor((px + ((qx - px) * s) / 5 - fx0) / df), cj = Math.floor((py + ((qy - py) * s) / 5 - fy0) / df);
        if (ci >= 0 && cj >= 0 && ci < fx && cj < fy && zTop[cj * fx + ci] < pz - 1) gap++;
      }
      string[i] = 1 - Math.exp((-ooze * mat.string * Math.min(len, 30) * (0.3 + 0.7 * (gap / 4))) / 0.6);
      t += dtm;
      continue;
    }
    if (ty !== 10) { t += dtm; continue; }
    const x1 = pos[i * 3], y1 = pos[i * 3 + 1], z1 = pos[i * 3 + 2];
    const x0p = pos[i * 3 - 3], y0p = pos[i * 3 - 2], z0p = pos[i * 3 - 1];
    if (!(z1 > 0)) { t += dtm; continue; }
    const ly = inp.layer[i];
    if (ly !== curLayer) {
      if (curLayer >= 0) layerSolve(curLayer);
      nSamp = 0;
      curLayer = ly;
    }
    lastExtrude = i;
    retracted = false;
    pulled = 0;
    const v = inp.actual && inp.actual[i] > 0 ? inp.actual[i] : feed[i];
    const Q = inp.mm3[i] * v;
    const Tset = temp[i];
    qf += (Q - qf) * (1 - Math.exp(-dtm / 1.5));
    const qc = env.maxFlow * Math.log(Math.max(1.5, (Tset - 25) / 25));
    const tExit = Tset - (Tset - 25) * Math.exp(-qc / Math.max(qf, 0.05));
    const tauP = 0.035 * Math.sqrt(viscosity(tExit, mat) / viscosity(mat.tRef, mat));
    const kpa = pa >= 0 ? pa : tauP;
    vc += (Q * Math.min(tauP, kpa + 0.02) - vc) * (1 - Math.exp(-dtm / Math.max(tauP, 1e-3)));
    sheen[i] = Math.min(1, Math.max(0, 0.55 + (tExit - mat.tRef) / 20 - 0.12 * (fan[i] / 100)));

    const hgt = inp.height[i] >= 0.6 * hL ? inp.height[i] : hL;
    const w = inp.height[i] >= 0.6 * hL && inp.width[i] > 0 ? inp.width[i] : Math.min(2, inp.mm3[i] / hgt) || 0.45;
    const len = Math.hypot(x1 - x0p, y1 - y0p, z1 - z0p);
    const ns = Math.max(1, Math.min(4000, Math.ceil(len / (df * 1.5))));
    const ds = len / ns, dts = dtm / ns;
    const dV = inp.mm3[i] * ds;
    const nxv = len > 0 ? -(y1 - y0p) / len : 0, nyv = len > 0 ? (x1 - x0p) / len : 0;
    const wm = w * 1e-3, hm = hgt * 1e-3;
    const hAirFan = H_NAT + H_RAD + H_FAN * (fan[i] / 100);
    const cellV = dx * dx * dz;
    let tSum = 0, hotHere = 0;
    for (let s = 0; s < ns; ++s) {
      const u = (s + 0.5) / ns;
      const x = x0p + (x1 - x0p) * u, y = y0p + (y1 - y0p) * u, z = z0p + (z1 - z0p) * u;
      const ts = t + (s + 0.5) * dts;
      const ix = Math.min(nx - 2, Math.max(1, Math.floor((x - x0) / dx)));
      const iy = Math.min(ny - 2, Math.max(1, Math.floor((y - y0) / dx)));
      const iz = Math.min(nz - 2, Math.max(0, Math.floor(Math.max(0, z - hL / 2) / dz)));
      const key = iz * nxy + iy * nx + ix;
      let a = key === lastKey ? lastA : find(ix, iy, iz);
      let below = a >= 0 && LAY[a] !== ly && PHI[a] > 0.05 ? a : -1;
      for (let k = 1; below < 0 && k <= 3 && iz - k >= 0; ++k) { const b = find(ix, iy, iz - k); if (b >= 0 && PHI[b] > 0.05 && LAY[b] !== ly) { below = b; break; } }
      const zb = z - hgt;
      let tSub: number;
      if (below >= 0) tSub = voxelT(below, ts);
      else if (zb < 0.6 * hgt + 0.1) tSub = bedT[iy * nx + ix];
      else tSub = tAirAt(z);
      pSup = 0; pWb = 0; pX = x; pY = y; pZb = zb; pH = hgt;
      const fc = Math.floor((y - fy0) / df) * fx + Math.floor((x - fx0) / df);
      probe(0, 0, 0.5);
      probe(nxv * w * 0.35, nyv * w * 0.35, 0.25);
      probe(-nxv * w * 0.35, -nyv * w * 0.35, 0.25);
      const sup = pSup, wb = pWb;
      const lat = side(x + nxv * w, y + nyv * w, z, hgt) + side(x - nxv * w, y - nyv * w, z, hgt);
      const tAir = tAirAt(z);
      const hd = hDraft * (a >= 0 ? TOPF[a] : 1);
      const hAir = hAirFan + hd;
      const tAirEff = (hAirFan * tAir + hd * env.draftTemp) / hAir;
      const gSub = (sup * mat.k * wm) / (hm / 2);
      const gLat = (lat * mat.k * hm) / wm;
      const gAir = hAir * (wm + (2 - lat) * hm);
      const gs = gSub + gLat + gAir;
      const tLat = a >= 0 && PHI[a] > 0.05 && LAY[a] === ly ? voxelT(a, ts) : tSub;
      const tEq = (gSub * tSub + gLat * tLat + gAir * tAirEff) / gs;
      const tau = (mat.rho * mat.cp * wm * hm) / gs;
      let soak = 0;
      if (tEq + 0.5 > mat.tsol) {
        const vt = below;
        if (vt >= 0 && TI[vt] < mat.tsol && GI[vt] > 0) soak = Math.min(120, (cellC(vt) / GI[vt]) * Math.max(0, Math.log(Math.max(1, tEq - TI[vt]) / Math.max(0.5, mat.tsol - TI[vt]))));
        else soak = vt >= 0 ? 120 : 30;
      }
      const J = sup > 0.99 && soak === 0 ? 1 / mat.E + tau * 0.15 * invEta(tExit, mat) : compliance(tExit, tEq, tau, soak, mat);
      tSum += tSub;
      if (tSub > peakSub) peakSub = tSub;
      extrCount++;
      if (tSub > mat.tsol + 35) { hotCount++; hotHere++; }

      let fresh = false;
      if (a < 0) { a = add(ix, iy, iz, tSub); fresh = true; }
      lastKey = key; lastA = a;
      const Cv = rhoc * cellV * PHI[a];
      const tNow = PHI[a] > 0 ? voxelT(a, ts) : tSub;
      const Ca = rhoc * dV;
      T[a] = (Cv * tNow + Ca * (tExit - ((tExit - tAirEff) * gAir) / gs)) / (Cv + Ca);
      const pOld = PHI[a];
      PHI[a] = Math.min(1, pOld + dV / cellV);
      if (pOld < PHI_MIN && PHI[a] >= PHI_MIN) { occ[iz * nb8 + (COL[a] >> 3)] |= 1 << (COL[a] & 7); levelDirty[iz] = 1; }
      TR[a] = ts;
      LAY[a] = ly;
      if (fresh || GI[a] <= 0) { coef(a, stepDt, T[a], fan[i] / 100, 0, 0); GI[a] = cG; TI[a] = cG > 0 ? cGT / cG : T[a]; }
      if (FROZ[a]) {
        if (T[a] > mat.tsol + 3) { PHI[a] = pOld; setFrozen(a, false); PHI[a] = Math.min(1, pOld + dV / cellV); }
      }
      const col = iy * nx + ix;
      if (z > colH[col]) colH[col] = z;
      const cfi = Math.min(ncx - 1, Math.max(0, Math.floor((x - x0) / cf))) + Math.min(ncy - 1, Math.max(0, Math.floor((y - y0) / cf))) * ncx;
      fanDose[cfi] += (fan[i] / 100) * dts;
      fanStep += (fan[i] / 100) * dts;
      zNoz = z;
      if (z > zPrinted) zPrinted = z;

      const rad = Math.max(w / 2, ds / 2) + df * 0.3;
      const cxc = Math.floor((x - fx0) / df), cyc = Math.floor((y - fy0) / df);
      const ci0 = Math.floor((x - rad - fx0) / df), ci1 = Math.floor((x + rad - fx0) / df);
      const cj0 = Math.floor((y - rad - fy0) / df), cj1 = Math.floor((y + rad - fy0) / df);
      for (let cj = cj0; cj <= cj1; ++cj) for (let ci = ci0; ci <= ci1; ++ci) {
        if (ci < 0 || cj < 0 || ci >= fx || cj >= fy) continue;
        const cx = fx0 + (ci + 0.5) * df, cy = fy0 + (cj + 0.5) * df;
        if ((cx - x) ** 2 + (cy - y) ** 2 > rad * rad && !(ci === cxc && cj === cyc)) continue;
        const c = cj * fx + ci;
        if (stamp[c] !== curLayer) {
          zPrev[c] = zTop[c]; wPrev[c] = wTop[c]; stamp[c] = curLayer;
          if (nCells === cap) growCells();
          local[c] = nCells;
          cCell[nCells] = c; cJ[nCells] = 0; cPhi[nCells] = 0; cWb[nCells] = 0; cH[nCells] = 0; cCnt[nCells] = 0; cNs[nCells] = 0;
          nCells++;
        }
        const l = local[c];
        cJ[l] += J; cH[l] += hgt; cCnt[l] += 1;
        if (sup > cPhi[l]) cPhi[l] = sup;
        if (sup > 0) { cWb[l] += wb / sup; cNs[l] += 1; }
        if (z > zTop[c]) zTop[c] = z;
      }
      if (fc >= 0 && fc < zTop.length) {
        if (nSamp === sMove.length) {
          const a2 = new Int32Array(sMove.length * 2); a2.set(sMove); sMove = a2;
          const b2 = new Int32Array(sCell.length * 2); b2.set(sCell); sCell = b2;
        }
        sMove[nSamp] = i; sCell[nSamp] = fc; nSamp++;
        if (samplesPerMove[i] < 65535) samplesPerMove[i]++;
      }
      samples++;
    }
    thermal[i] = tSum / ns;
    const hb = hotByLayer.get(ly);
    if (hb) { hb[0] += ns; hb[1] += hotHere; } else hotByLayer.set(ly, [ns, hotHere]);
    t += dtm;
  }
  if (curLayer >= 0) layerSolve(curLayer);
  for (let k = 0; k < 3; ++k) { step(nextStep); nextStep += stepDt; }
  warpSolve(true);

  let maxSag = 0, sagX = 0, sagY = 0, sagZ = 0;
  for (let i = 1; i < n; ++i) {
    if ((type[i] & 0x7f) !== 10) continue;
    if (samplesPerMove[i]) sag[i] /= samplesPerMove[i];
    if (sag[i] > maxSag) { maxSag = sag[i]; sagX = pos[i * 3]; sagY = pos[i * 3 + 1]; sagZ = pos[i * 3 + 2]; }
  }

  let maxWarp = 0, warpX = 0, warpY = 0;
  for (let j = 0; j < plateCells.length; ++j) {
    const c = plateCells[j], wv = wPlate[j] * 1000;
    if (plateContact[j] && wv > maxWarp) { maxWarp = wv; warpX = x0 + ((c % nx) + 0.5) * dx; warpY = y0 + (Math.floor(c / nx) + 0.5) * dx; }
  }
  for (let i = 1; i < n; ++i) {
    if ((type[i] & 0x7f) !== 10) continue;
    const ix = Math.floor(((pos[i * 3] + pos[i * 3 - 3]) / 2 - x0) / dx), iy = Math.floor(((pos[i * 3 + 1] + pos[i * 3 - 2]) / 2 - y0) / dx);
    if (ix < 0 || iy < 0 || ix >= nx || iy >= ny) continue;
    const o = plateMap[iy * nx + ix];
    if (o >= 0) warp[i] = Math.max(0, wPlate[o] * 1000);
  }

  const layerGloss = new Map<number, [number, number, number]>();
  for (let i = 1; i < n; ++i) {
    if ((type[i] & 0x7f) !== 10) continue;
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    const px = pos[i * 3 - 3], py = pos[i * 3 - 2];
    const len = Math.hypot(x - px, y - py);
    if (len <= 0) continue;
    const w = inp.width[i] > 0 ? inp.width[i] : 0.45;
    const nxv = -(y - py) / len, nyv = (x - px) / len;
    const mx = (x + px) / 2, my = (y + py) / 2;
    let open = false;
    for (let sgn = -1; sgn <= 1; sgn += 2) {
      const ci = Math.floor((mx + sgn * nxv * (w * 0.5 + df) - fx0) / df), cj = Math.floor((my + sgn * nyv * (w * 0.5 + df) - fy0) / df);
      if (ci < 0 || cj < 0 || ci >= fx || cj >= fy || zTop[cj * fx + ci] < z - inp.height[i]) open = true;
    }
    if (!open) continue;
    exposed[i] = 1;
    const ly = inp.layer[i];
    const g = layerGloss.get(ly) ?? [0, 0, z];
    g[0] += sheen[i] * len; g[1] += len; g[2] = z;
    layerGloss.set(ly, g);
  }
  const gl = [...layerGloss.entries()].filter(([, g]) => g[1] > 5).sort((a, b) => a[0] - b[0]);
  let glossJump = 0, glossJumpZ = 0, glossLayer = -1;
  for (let k = 3; k + 3 < gl.length; ++k) {
    let a = 0, b = 0;
    for (let j = 1; j <= 3; ++j) { a += gl[k - j][1][0] / gl[k - j][1][1]; b += gl[k + j - 1][1][0] / gl[k + j - 1][1][1]; }
    const d = Math.abs(a - b) / 3;
    if (d > glossJump) { glossJump = d; glossJumpZ = gl[k][1][2]; glossLayer = gl[k][0]; }
  }

  let hotLayers: [number, number] | null = null;
  for (const [ly, [all, hot]] of [...hotByLayer.entries()].sort((a, b) => a[0] - b[0])) {
    if (all < 8 || hot / all < 0.25) continue;
    hotLayers = hotLayers ? [hotLayers[0], ly] : [ly, ly];
  }
  let sagLayers: [number, number] | null = null;
  for (let i = 1; i < n; ++i) {
    if ((type[i] & 0x7f) !== 10 || sag[i] < 0.1) continue;
    const ly = inp.layer[i];
    sagLayers = sagLayers ? [Math.min(sagLayers[0], ly), Math.max(sagLayers[1], ly)] : [ly, ly];
  }

  let maxString = 0, stringCount = 0;
  for (let i = 1; i < n; ++i) if (string[i] > 0) { if (string[i] > maxString) maxString = string[i]; if (string[i] > 0.5) stringCount++; }

  return {
    thermal, warp, sag, sheen, string, exposed, hotLayers, sagLayers, glossLayer,
    stats: {
      ms: performance.now() - t0, voxels: nv, steps, dx, dz, samples, peakSub, hotShare: extrCount ? hotCount / extrCount : 0,
      maxWarp, holdRatio, warpX, warpY, warpOnsetZ, maxSag, sagX, sagY, sagZ, glossJump, glossJumpZ, maxString, stringCount, printTime: ttot,
      bbox: [bx0, by0, 0, bx1, by1, bz1],
    },
  };
}
