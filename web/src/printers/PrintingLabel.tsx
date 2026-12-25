import { openDevice } from '../navigation';
import { useStore } from '../state/store';
import { statusLine } from './connections';

export function PrintingLabel() {
  const jobs = useStore((s) => JSON.stringify(s.printerConnections.connections.flatMap((c) => {
    const st = s.printerConnections.status[c.printer];
    if (!st?.online || (st.state !== 'printing' && st.state !== 'paused')) return [];
    const name = s.records.printers.find((p) => p.id === c.printer)?.name ?? c.name;
    return [{ printer: c.printer, name, state: st.state, detail: `${name}: ${statusLine(st)}`, progress: st.progress ?? 0 }];
  })));
  const list = JSON.parse(jobs) as { printer: string; name: string; state: string; detail: string; progress: number }[];
  if (!list.length) return null;
  const [first] = list;
  return <button type="button" className="btn-ghost printing-label" aria-label={list.map((j) => j.detail).join('; ')} onClick={() => openDevice(first.printer)}>
    {list.length > 1 ? `${list.length} printing` : <>{first.name}<span className="status-text" data-tone="printing"><span className="printing-word">{first.state === 'paused' ? 'Paused' : 'Printing'} </span>{Math.round(Math.min(1, Math.max(0, first.progress)) * 100)}%</span></>}
  </button>;
}
