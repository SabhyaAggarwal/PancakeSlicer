import { useStore } from '../state/store';
import { statusLine } from './connections';

export function PrintingChip() {
  const jobs = useStore((s) => JSON.stringify(s.printerConnections.connections.flatMap((c) => {
    const st = s.printerConnections.status[c.printer];
    if (!st?.online || (st.state !== 'printing' && st.state !== 'paused')) return [];
    return [{ detail: `${s.records.printers.find((p) => p.id === c.printer)?.name ?? c.name}: ${statusLine(st)}`, progress: st.progress ?? 0 }];
  })));
  const list = JSON.parse(jobs) as { detail: string; progress: number }[];
  if (!list.length) return null;
  const text = list.length > 1 ? `${list.length} printing` : `${Math.round(Math.min(1, Math.max(0, list[0].progress)) * 100)}%`;
  return <span className="view-tab-job" aria-label={list.map((j) => j.detail).join('; ')}>{text}</span>;
}
