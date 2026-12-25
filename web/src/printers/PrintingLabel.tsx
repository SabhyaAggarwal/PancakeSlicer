import { useStore } from '../state/store';
import { statusLine } from './connections';

export function PrintingLabel() {
  const jobs = useStore((s) => JSON.stringify(s.printerConnections.connections.flatMap((c) => {
    const st = s.printerConnections.status[c.printer];
    if (!st?.online || (st.state !== 'printing' && st.state !== 'paused')) return [];
    const name = s.records.printers.find((p) => p.id === c.printer)?.name ?? c.name;
    return [{ name, detail: `${name}: ${statusLine(st)}`, progress: st.progress ?? 0 }];
  })));
  const list = JSON.parse(jobs) as { name: string; detail: string; progress: number }[];
  if (!list.length) return null;
  const [first] = list;
  return <span className="view-tab-job" aria-label={list.map((j) => j.detail).join('; ')}>
    {list.length > 1 ? <span>{list.length} printing</span> : <>{first.name} <span>{Math.round(Math.min(1, Math.max(0, first.progress)) * 100)}%</span></>}
  </span>;
}
