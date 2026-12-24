import { objectLabels } from '../plater/object-names';
import type { PreviewData } from './data';
import { MoveType } from './format';

export interface ObjectTotal { name: string; timeS: number; grams: number }
interface RecordObject { id?: number; name?: string; instances?: { shift_mm?: number[] }[] }

const SHARED_ROLES = new Set([12, 17, 18]);
const done = new WeakMap<PreviewData, ObjectTotal[]>();

export function objectTotals(d: PreviewData, record: Record<string, unknown> | undefined, gramsPerMm: number[], totalS: number, totalG: number): ObjectTotal[] {
  const kept = done.get(d);
  if (kept) return kept;
  const objects = ((record?.objects ?? []) as RecordObject[]).map((o, i) => ({ id: o.id ?? i, name: o.name ?? 'Object', instances: o.instances ?? [] }));
  if (!d.done || !d.states || objects.length < 2) return [];
  const byLabel = new Map<number, { timeS: number; grams: number; box: [number, number, number, number] }>();
  for (let i = 1; i < d.loaded; ++i) {
    const label = d.states.label[d.state[i]];
    if (label < 0 || SHARED_ROLES.has(d.role[i])) continue;
    let own = byLabel.get(label);
    if (!own) byLabel.set(label, own = { timeS: 0, grams: 0, box: [Infinity, Infinity, -Infinity, -Infinity] });
    own.timeS += d.time[i];
    if ((d.type[i] & 0x7f) !== MoveType.Extrude) continue;
    if (!(d.type[i] & 0x80)) own.grams += d.de[i] * (gramsPerMm[d.extruder[i]] ?? 0);
    const x = d.pos[i * 4], y = d.pos[i * 4 + 1], b = own.box;
    if (x < b[0]) b[0] = x;
    if (y < b[1]) b[1] = y;
    if (x > b[2]) b[2] = x;
    if (y > b[3]) b[3] = y;
  }
  const names = objectLabels(objects), totals = new Map(objects.map((o) => [o.id, { name: names.get(o.id)!, timeS: 0, grams: 0 }]));
  let restS = totalS, restG = totalG;
  for (const { timeS, grams, box } of byLabel.values()) {
    let best = Infinity, owner = objects[0].id;
    for (const o of objects) for (const { shift_mm: at } of o.instances) {
      if (!at) continue;
      const away = Math.hypot(at[0] - (box[0] + box[2]) / 2, at[1] - (box[1] + box[3]) / 2);
      if (away < best) (best = away), (owner = o.id);
    }
    const total = totals.get(owner)!;
    total.timeS += timeS;
    total.grams += grams;
    restS -= timeS;
    restG -= grams;
  }
  const rows = byLabel.size ? [...totals.values(), { name: 'Shared', timeS: Math.max(0, restS), grams: Math.max(0, restG) }] : [];
  done.set(d, rows);
  return rows;
}
