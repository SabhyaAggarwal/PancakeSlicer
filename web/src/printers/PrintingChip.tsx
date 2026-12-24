import { useStore } from '../state/store';
import { SEP } from '../separator';
import { openDevice } from './sendOutcome';
import { statusLine } from './connections';
import { printerModel } from './capabilities';
import './printers.css';

export const shortName = (model: string) => {
  const words = model.replace(/^bambu\s*lab\s+/i, '').split(/\s+/).filter(Boolean);
  if (words.length > 1 && !/^bambu/i.test(model)) words.shift();
  let at = words.findIndex((w) => /\d/.test(w));
  if (at < 0) at = 0;
  const raw = (words[at] ?? '?').replace(/[^\w.]/g, '');
  const core = !/\d/.test(raw) ? raw.slice(0, 2).toUpperCase() : raw.length > 4 ? raw[0].toUpperCase() + raw.replace(/^\D+/, '') : raw.toUpperCase();
  const suffix = words.slice(at + 1).map((w) => w.replace(/\W/g, '')[0] ?? '').join('');
  return ((core.length + suffix.length > 4 ? core.replace(/^([A-Z])[A-Z]+(?=\d)/, '$1') : core) + suffix).slice(0, 4);
};

const SHOWN = 2;
interface Job { id: string; title: string; short: string; mark: string; detail: string; paused: boolean; progress: number }

export function PrintingChip() {
  const jobs = useStore((s) => {
    const list = s.printerConnections.connections.flatMap((c) => {
      const st = s.printerConnections.status[c.printer];
      if (!st?.online || (st.state !== 'printing' && st.state !== 'paused')) return [];
      const model = c.kind.startsWith('bambu') && c.model && c.model !== '?' ? `Bambu Lab ${c.model}` : printerModel(s, c.printer);
      const named = c.name && c.name !== model && c.name !== c.model ? c.name : '';
      return [{ id: c.id, title: s.records.printers.find((p) => p.id === c.printer)?.name ?? (named || model || c.name), short: shortName(model || c.name), mark: '', name: named, detail: `${named ? `${named}${SEP}` : ''}${model || c.name}: ${statusLine(st)}`,
        paused: st.state === 'paused', progress: st.progress ?? 0 }];
    });
    for (const j of list) {
      const same = list.filter((o) => o.short === j.short);
      if (same.length < 2) continue;
      const initials = same.map((o) => o.name[0]?.toUpperCase() ?? '');
      same.forEach((o, i) => { o.mark = initials.every((x, k) => x && initials.indexOf(x) === k) ? initials[i] : String(i + 1); });
    }
    return JSON.stringify(list.map(({ name: _, ...j }) => j));
  });
  const list = JSON.parse(jobs) as Job[], lone = list.length === 1;
  if (!list.length) return null;
  const paused = list.filter((j) => j.paused).length;
  return <span className="print-jobs" data-many={list.length > 1 || undefined}>
    <span className="print-jobs-each">{list.slice(0, list.length > SHOWN ? 0 : SHOWN).map((j) =>
      <button key={j.id} type="button" className="print-job" data-paused={j.paused || undefined} onClick={() => openDevice()} aria-label={`${j.detail}. Open Device`}>
        <span className="print-job-name">{lone ? j.title : j.short}{j.mark && ` ${j.mark}`}</span><span className="print-job-done">{Math.round(Math.min(1, Math.max(0, j.progress)) * 100)}%</span>
      </button>)}</span>
    <button type="button" className="print-job print-job-all" data-shown={list.length > SHOWN || undefined} data-paused={paused === list.length || undefined} onClick={() => openDevice()} aria-label={`${list.length} printing. Open Device`}>
      <span className="print-job-done">{list.length} printing</span>
    </button>
  </span>;
}
