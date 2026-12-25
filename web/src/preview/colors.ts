import { MoveType } from './format';
import type { PreviewData } from './data';

export type RGB = [number, number, number];

export const ROLE_COLORS: RGB[] = [
  [230, 179, 179],
  [255, 230, 77],
  [255, 125, 56],
  [31, 31, 255],
  [176, 48, 41],
  [150, 84, 204],
  [240, 64, 64],
  [102, 92, 199],
  [255, 140, 105],
  [77, 128, 186],
  [77, 128, 186],
  [255, 255, 255],
  [0, 135, 110],
  [0, 59, 110],
  [0, 255, 0],
  [0, 128, 0],
  [0, 64, 0],
  [179, 227, 171],
  [94, 209, 148],
  [128, 128, 128],
];

export const OPTION_COLORS = {
  travel: [56, 72, 155] as RGB,
  wipe: [255, 255, 0] as RGB,
  retract: [205, 34, 214] as RGB,
  unretract: [73, 173, 207] as RGB,
  seam: [230, 230, 230] as RGB,
  toolChange: [193, 190, 99] as RGB,
  colorChange: [218, 148, 139] as RGB,
  pausePrint: [82, 240, 131] as RGB,
  customGCode: [226, 210, 67] as RGB,
};

export function optionColor(type: number): RGB {
  switch (type) {
    case MoveType.Travel: return OPTION_COLORS.travel;
    case MoveType.Wipe: return OPTION_COLORS.wipe;
    case MoveType.Retract: return OPTION_COLORS.retract;
    case MoveType.Unretract: return OPTION_COLORS.unretract;
    case MoveType.Seam: return OPTION_COLORS.seam;
    case MoveType.ToolChange: return OPTION_COLORS.toolChange;
    case MoveType.ColorChange: return OPTION_COLORS.colorChange;
    case MoveType.PausePrint: return OPTION_COLORS.pausePrint;
    case MoveType.CustomGCode: return OPTION_COLORS.customGCode;
    default: return DUMMY_COLOR;
  }
}

export const DUMMY_COLOR: RGB = [64, 64, 64];

export const RANGE_PALETTE: RGB[] = [
  [11, 44, 122], [19, 89, 133], [28, 136, 145], [4, 214, 15], [170, 242, 0], [252, 249, 3],
  [245, 206, 10], [227, 136, 32], [209, 104, 48], [194, 82, 60], [148, 38, 22],
];

export const NONPLANAR_PLANAR_COLOR: RGB = [140, 140, 140];
const NONPLANAR_PALETTE: RGB[] = [[230, 159, 0], [86, 180, 233], [0, 158, 115], [240, 228, 66], [0, 114, 178], [213, 94, 0], [204, 121, 167]];
export const NONPLANAR_HUES = NONPLANAR_PALETTE.length;
export function nonplanarIndexColor(index: number): RGB {
  return index < 0 ? [230, 230, 230] : NONPLANAR_PALETTE[index % NONPLANAR_PALETTE.length];
}

export class ColorRange {
  min = Infinity;
  max = -Infinity;
  count = 0;
  constructor(public log = false) {}
  update(v: number) {
    v = Math.fround(v);
    if (v !== this.min && v !== this.max) ++this.count;
    if (v < this.min) this.min = v;
    if (v > this.max) this.max = v;
  }
  private step() {
    const n = RANGE_PALETTE.length - 1;
    if (this.log) return this.min !== 0 ? Math.log(this.max / this.min) / n : 0;
    return (this.max - this.min) / n;
  }
  colorAt(value: number): RGB {
    const p = this.packedAt(value);
    return [p & 255, (p >> 8) & 255, (p >> 16) & 255];
  }
  packedAt(value: number): number {
    return this.packer()(value);
  }
  packer(): (value: number) => number {
    const f = Math.fround, { min, max, log } = this, step = f(this.step()), maxIdx = RANGE_PALETTE.length - 1;
    const shades = RANGE_PALETTE.flat();
    return (value) => {
      const v = f(Math.min(Math.max(value, min), max));
      let t = 0;
      if (step > 0) t = log ? (min !== 0 ? f(f(Math.log(f(v / min))) / step) : 0) : f(f(v - min) / step);
      const lo = Math.min(Math.max(Math.trunc(t), 0), maxIdx), hi = Math.min(lo + 1, maxIdx), u = f(Math.min(Math.max(f(t - lo), 0), 1)), w = f(1 - u);
      const a = lo * 3, b = hi * 3;
      const r = Math.trunc(f(f(w * shades[a]) + f(u * shades[b])));
      const g = Math.trunc(f(f(w * shades[a + 1]) + f(u * shades[b + 1])));
      return r | (g << 8) | (Math.trunc(f(f(w * shades[a + 2]) + f(u * shades[b + 2]))) << 16) | 0xff000000;
    };
  }
  values(): number[] {
    if (!(this.max >= this.min)) return [];
    if (this.count <= 1) return [this.min];
    if (this.count === 2) return [this.min, this.max];
    const s = this.step();
    return RANGE_PALETTE.map((_, i) => (this.log ? Math.exp(Math.log(this.min) + i * s) : this.min + i * s));
  }
}

export function roundToBin(value: number): number {
  const scale = [100, 1000, 10000, 100000, 1000000];
  const threshold = [0.095, 0.0095, 0.00095, 0.000095, 0.0000095];
  let i = 0;
  while (value < threshold[i] && i < 4) ++i;
  return Math.floor(value * scale[i] + 0.5) / scale[i];
}

export type ViewType =
  | 'feature' | 'filament' | 'speed' | 'height' | 'width' | 'flow' | 'layer_time' | 'layer_time_log'
  | 'fan' | 'temperature' | 'acceleration' | 'jerk' | 'pressure_advance' | 'nonplanar'
  | 'actual_speed' | 'actual_flow' | 'clearance' | 'visible_lines';

export const EXTENDED_VIEWS = new Set<ViewType>(['actual_speed', 'actual_flow', 'clearance']);

export const VIEW_TYPES: { key: ViewType; label: string }[] = [
  { key: 'feature', label: 'Line type' },
  { key: 'filament', label: 'Filament' },
  { key: 'speed', label: 'Speed' },
  { key: 'actual_speed', label: 'Actual speed' },
  { key: 'acceleration', label: 'Acceleration' },
  { key: 'jerk', label: 'Jerk' },
  { key: 'clearance', label: 'Clearance' },
  { key: 'nonplanar', label: 'Non-planar' },
  { key: 'height', label: 'Layer height' },
  { key: 'width', label: 'Line width' },
  { key: 'flow', label: 'Flow' },
  { key: 'actual_flow', label: 'Actual flow' },
  { key: 'layer_time', label: 'Layer time' },
  { key: 'layer_time_log', label: 'Layer time (log)' },
  { key: 'fan', label: 'Fan speed' },
  { key: 'temperature', label: 'Temperature' },
  { key: 'pressure_advance', label: 'Pressure advance' },
  { key: 'visible_lines', label: 'Visible lines' },
];

export const LINE_CHANGES: { label: string; upTo: number; color: RGB }[] = [
  { label: '0–10', upTo: 0.1, color: RANGE_PALETTE[0] },
  { label: '10–30', upTo: 0.3, color: RANGE_PALETTE[2] },
  { label: '30–60', upTo: 0.6, color: RANGE_PALETTE[5] },
  { label: '60–100', upTo: 1, color: RANGE_PALETTE[7] },
  { label: '100+', upTo: Infinity, color: RANGE_PALETTE[10] },
];

export type NonplanarColor = 'shell' | 'band' | 'patch' | 'bead_height' | 'slope' | 'curved';
export const CURVED_COLOR: RGB = [22, 179, 160];
export const NONPLANAR_COLORS: { key: NonplanarColor; label: string }[] = [
  { key: 'shell', label: 'Shell' },
  { key: 'band', label: 'Band' },
  { key: 'patch', label: 'Patch' },
  { key: 'bead_height', label: 'Bead height' },
  { key: 'slope', label: 'Slope' },
];

export interface Visibility {
  travel: boolean;
  wipe: boolean;
  retract: boolean;
  unretract: boolean;
  seam: boolean;
  hiddenRoles: Set<number>;
}

const MAPPED_ROLES = [6, 8];

export function drawMasks(v: Visibility, surface = false): { roleMask: number; typeMask: number; optionMask: number } {
  let roleMask = 0;
  for (let r = 0; r < 20; ++r) if (!v.hiddenRoles.has(r) && !(surface && MAPPED_ROLES.includes(r))) roleMask |= 1 << r;
  let typeMask = 1 << MoveType.Extrude;
  if (v.travel) typeMask |= 1 << MoveType.Travel;
  if (v.wipe) typeMask |= 1 << MoveType.Wipe;
  let optionMask = 0;
  if (v.retract) optionMask |= 1 << MoveType.Retract;
  if (v.unretract) optionMask |= 1 << MoveType.Unretract;
  if (v.seam) optionMask |= 1 << MoveType.Seam;
  return { roleMask, typeMask, optionMask };
}

export interface Ranges {
  height: ColorRange;
  width: ColorRange;
  speed: ColorRange;
  actualSpeed: ColorRange;
  actualFlow: ColorRange;
  fan: ColorRange;
  temperature: ColorRange;
  flow: ColorRange;
  acceleration: ColorRange;
  jerk: ColorRange;
  pa: ColorRange;
  layerTime: ColorRange;
  layerTimeLog: ColorRange;
  shell: ColorRange;
  beadHeight: ColorRange;
  slope: ColorRange;
}

interface CachedRanges { ranges: Ranges; loaded: number; slope: Float32Array | null; vis: Visibility }
const rangeCache = new WeakMap<PreviewData, Map<number, CachedRanges>>();

export function updateCachedRanges(d: PreviewData) {
  for (const entry of rangeCache.get(d)?.values() ?? []) computeRanges(d, entry.vis);
}

export function computeRanges(d: PreviewData, vis: Visibility): Ranges {
  const key = Number(vis.travel) | Number(vis.wipe) << 1 | Number(vis.hiddenRoles.has(18)) << 2;
  let cache = rangeCache.get(d);
  if (!cache) rangeCache.set(d, cache = new Map());
  let entry = cache.get(key);
  if (entry && (entry.loaded > d.loaded || entry.slope !== d.slope)) entry = undefined;
  const r: Ranges = entry?.ranges ?? {
    height: new ColorRange(), width: new ColorRange(), speed: new ColorRange(), actualSpeed: new ColorRange(), actualFlow: new ColorRange(), fan: new ColorRange(),
    temperature: new ColorRange(), flow: new ColorRange(), acceleration: new ColorRange(), jerk: new ColorRange(), pa: new ColorRange(),
    layerTime: new ColorRange(), layerTimeLog: new ColorRange(true), shell: new ColorRange(),
    beadHeight: new ColorRange(), slope: new ColorRange(),
  };
  const s = d.states!;
  const custom = !vis.hiddenRoles.has(18);
  const ext = d.actual.length > 0;
  const { type, state, role, height, width, mm3, feed, actual, slope } = d;
  let lastHeight = NaN, lastWidth = NaN, lastFlow = NaN, lastActualFlow = NaN, lastFeed = NaN, lastActual = NaN, lastState = -1, lastMoving = -1;
  for (let i = Math.max(1, entry?.loaded ?? 1), end = d.loaded; i < end; ++i) {
    const t = type[i] & 0x7f;
    if (t < MoveType.Travel || t > MoveType.Extrude || t === MoveType.Travel && !vis.travel || t === MoveType.Wipe && !vis.wipe) continue;
    const st = state[i];
    if (t === MoveType.Extrude) {
      const h = height[i];
      if (role[i] !== 18 || custom) {
        const w = width[i], flow = mm3[i] * feed[i];
        if (w !== lastWidth) r.width.update(roundToBin(lastWidth = w));
        if (flow !== lastFlow) r.flow.update(roundToBin(lastFlow = flow));
        if (ext) {
          const real = mm3[i] * actual[i];
          if (real !== lastActualFlow) r.actualFlow.update(roundToBin(lastActualFlow = real));
        }
      }
      if (h !== lastHeight) r.height.update(roundToBin(lastHeight = h));
      if (st !== lastState) {
        r.fan.update(roundToBin(s.fan[st]));
        r.temperature.update(roundToBin(s.temp[st]));
        if (s.pa[st] >= 0) r.pa.update(s.pa[st]);
        lastState = st;
      }
      if (s.shell[st] !== 0xff) {
        r.shell.update(s.shell[st]);
        r.beadHeight.update(roundToBin(h));
        if (slope) r.slope.update(Math.round(slope[i]));
      }
    }
    const f = feed[i];
    if (f !== lastFeed) r.speed.update(lastFeed = f);
    if (ext && actual[i] !== lastActual) r.actualSpeed.update(lastActual = actual[i]);
    if (st !== lastMoving) {
      r.acceleration.update(s.accel[st]);
      r.jerk.update(s.jerk[st]);
      lastMoving = st;
    }
  }
  r.layerTime = new ColorRange();
  r.layerTimeLog = new ColorRange(true);
  for (const lt of d.layerTimes) {
    r.layerTime.update(lt);
    r.layerTimeLog.update(lt);
  }
  cache.set(key, { ranges: r, loaded: d.loaded, slope: d.slope, vis: { ...vis, hiddenRoles: new Set(vis.hiddenRoles) } });
  return r;
}

export interface ColorContext {
  view: ViewType;
  nonplanar: NonplanarColor;
  ranges: Ranges;
  extruderColors: RGB[];
  colorPrintColors: RGB[];
  clearance?: { margin: number; floor: number };
}

export function colorKey(c: ColorContext): string | null {
  const r = c.ranges;
  if (c.view === 'layer_time' || c.view === 'layer_time_log' || c.view === 'filament' || c.view === 'visible_lines' || (c.view === 'nonplanar' && c.nonplanar === 'slope')) return null;
  const range: ColorRange | undefined = c.view === 'nonplanar'
    ? (c.nonplanar === 'bead_height' ? r.beadHeight : r.shell)
    : ({ height: r.height, width: r.width, speed: r.speed, actual_speed: r.actualSpeed, actual_flow: r.actualFlow, acceleration: r.acceleration,
      jerk: r.jerk, fan: r.fan, temperature: r.temperature, pressure_advance: r.pa, flow: r.flow } as Partial<Record<ViewType, ColorRange>>)[c.view];
  return JSON.stringify([c.view, c.nonplanar, range?.min, range?.max, c.clearance]);
}

export function clearanceColor(clearance: number, margin: number, floor: number): RGB {
  if (Number.isNaN(clearance)) return [128, 128, 128];
  const red: RGB = [220, 55, 45], amber: RGB = [245, 180, 45], green: RGB = [35, 175, 100];
  if (clearance <= 0) return red;
  floor = Math.max(floor, 0.001);
  if (clearance >= floor) return green;
  margin = Math.min(Math.max(margin, 0.001), floor);
  const low = clearance < margin;
  const a = low ? red : amber, b = low ? amber : green;
  const t = low ? clearance / margin : (clearance - margin) / (floor - margin);
  return [0, 1, 2].map((k) => Math.trunc(a[k] + Math.fround(t) * (b[k] - a[k]))) as RGB;
}

export function hexToRgb(h: string | undefined): RGB {
  const m = /^#?([0-9a-f]{6})/i.exec(h ?? '');
  if (!m) return [242, 117, 78];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const packRGB = (col: RGB) => col[0] | (col[1] << 8) | (col[2] << 16) | 0xff000000;

export function mergeRanges(a: Ranges, b: Ranges): Ranges {
  const out = {} as Record<keyof Ranges, ColorRange>;
  for (const k of Object.keys(a) as (keyof Ranges)[]) {
    const x = a[k], y = b[k], r = new ColorRange(x.log);
    r.min = Math.min(x.min, y.min);
    r.max = Math.max(x.max, y.max);
    r.count = Math.max(x.count, y.count, x.min === y.min && x.max === y.max ? 0 : 2);
    out[k] = r;
  }
  return out;
}

export const EXTRUDED = 16;

export function blankVertices(d: PreviewData, out: Uint32Array, from: number, to: number) {
  const { type, role } = d;
  for (let i = from; i < to; ++i) {
    const t = type[i] & 15;
    out[i - from] = (t === MoveType.Extrude ? EXTRUDED + role[i] : t) << 24;
  }
}

export function colorVertices(d: PreviewData, c: ColorContext, out: Uint32Array, from: number, to: number) {
  const { view } = c, { type, role } = d;
  const fixed = new Uint32Array(128).fill(packRGB(DUMMY_COLOR)), roles = new Uint32Array(256).fill(packRGB(DUMMY_COLOR));
  for (let t = MoveType.Retract; t <= MoveType.Wipe; ++t) fixed[t] = packRGB(optionColor(t));
  ROLE_COLORS.forEach((color, k) => { roles[k] = packRGB(color); });
  const moving = view === 'speed' || view === 'actual_speed' || view === 'acceleration' || view === 'jerk';
  const pick = vertexColor(d, c);
  for (let i = from; i < to; ++i) {
    const raw = type[i], t = raw & 0x7f, extruded = t === MoveType.Extrude;
    let col: number;
    if (extruded || t === MoveType.Travel || t === MoveType.Wipe) {
      if (view === 'feature') col = extruded ? roles[role[i]] : fixed[t];
      else if (extruded || moving || view === 'clearance' || view === 'filament' && t === MoveType.Travel) col = pick(i);
      else col = fixed[t];
    } else col = fixed[t];
    const code = raw & 15;
    out[i - from] = (col & 0xffffff) | (code === MoveType.Extrude ? EXTRUDED + role[i] : code) << 24;
  }
}

function vertexColor(d: PreviewData, c: ColorContext): (i: number) => number {
  const s = d.states!, { ranges: r } = c;
  const repeat = (value: (i: number) => number, color: (v: number) => number) => {
    let was = NaN, col = 0;
    return (i: number) => {
      const v = value(i);
      if (v !== was) { was = v; col = color(v); }
      return col;
    };
  };
  const ranged = (range: ColorRange, value: (i: number) => number) => repeat(value, range.packer());
  const layered = (color: (layer: number) => number) => {
    let end = 0, col = 0;
    return (i: number) => {
      if (i >= end) {
        const at = d.layerAt(i);
        end = d.layers[at + 1]?.first ?? Infinity;
        col = color(at);
      }
      return col;
    };
  };
  const { state, height, width, feed, mm3, actual, clearance, slope, cp, layerTimes } = d;
  switch (c.view) {
    case 'height': return ranged(r.height, (i) => height[i]);
    case 'width': return ranged(r.width, (i) => width[i]);
    case 'speed': return ranged(r.speed, (i) => feed[i]);
    case 'actual_speed': return ranged(r.actualSpeed, actual.length ? (i) => actual[i] : () => 0);
    case 'actual_flow': return ranged(r.actualFlow, actual.length ? (i) => mm3[i] * actual[i] : () => 0);
    case 'flow': return ranged(r.flow, (i) => mm3[i] * feed[i]);
    case 'acceleration': return ranged(r.acceleration, (i) => s.accel[state[i]]);
    case 'jerk': return ranged(r.jerk, (i) => s.jerk[state[i]]);
    case 'fan': return ranged(r.fan, (i) => s.fan[state[i]]);
    case 'temperature': return ranged(r.temperature, (i) => s.temp[state[i]]);
    case 'pressure_advance': return ranged(r.pa, (i) => s.pa[state[i]]);
    case 'layer_time': { const at = r.layerTime.packer(); return layered((l) => at(layerTimes[l] ?? 0)); }
    case 'layer_time_log': { const at = r.layerTimeLog.packer(); return layered((l) => at(layerTimes[l] ?? 0)); }
    case 'clearance': {
      const { margin, floor } = c.clearance ?? { margin: 0.3, floor: 1 }, none = packRGB(clearanceColor(NaN, margin, floor));
      if (!clearance.length) return () => none;
      const at = repeat((i) => clearance[i], (v) => packRGB(clearanceColor(v, margin, floor)));
      return (i) => (Number.isNaN(clearance[i]) ? none : at(i));
    }
    case 'filament': {
      const pal = c.colorPrintColors.length ? c.colorPrintColors : c.extruderColors, dummy = packRGB(DUMMY_COLOR);
      const tools = Array.from({ length: 256 }, (_, k) => packRGB(pal[k % Math.max(1, pal.length)] ?? DUMMY_COLOR));
      const changed = layered((l) => (d.colorPrintOptionLayers.has(l) ? 1 : 0));
      return (i) => (changed(i) ? dummy : tools[cp[i]]);
    }
    case 'visible_lines': {
      const change = d.visibleLines?.change;
      const none = packRGB(NONPLANAR_PLANAR_COLOR);
      if (!change) return () => none;
      const colors = LINE_CHANGES.map((b) => packRGB(b.color));
      return (i) => {
        const v = change[i];
        if (Number.isNaN(v)) return none;
        for (let k = 0; k < LINE_CHANGES.length; ++k) if (v < LINE_CHANGES[k].upTo) return colors[k];
        return none;
      };
    }
    case 'nonplanar': {
      const planar = packRGB(NONPLANAR_PLANAR_COLOR), curved = curvedColor();
      return (i) => (s.shell[state[i]] === 0xff ? planar : curved(i));
    }
    default: return () => packRGB(DUMMY_COLOR);
  }

  function curvedColor(): (i: number) => number {
    switch (c.nonplanar) {
      case 'band': return repeat((i) => s.band[state[i]], (v) => packRGB(nonplanarIndexColor(v)));
      case 'patch': return repeat((i) => s.patch[state[i]], (v) => packRGB(nonplanarIndexColor(v)));
      case 'bead_height': return ranged(r.beadHeight, (i) => height[i]);
      case 'slope': return ranged(r.slope, slope ? (i) => slope[i] : () => 0);
      case 'curved': return () => packRGB(CURVED_COLOR);
      default: return ranged(r.shell, (i) => s.shell[state[i]]);
    }
  }
}
