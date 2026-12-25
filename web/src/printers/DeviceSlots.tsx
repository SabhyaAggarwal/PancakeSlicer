import { useMemo } from 'react';
import { Dropdown } from '../components/Dropdown';
import { FilamentColourMenu } from '../profiles/FilamentColourMenu';
import { getState, toast, useStore } from '../state/store';
import { editSetup, setUnits, setupOf } from './device-slots';
import { feedOf, nozzleFor, slotLabels, unitsOf } from './feeds';
import { INSTALLED } from '../profiles/records';
import { extruderLabel } from '../multinozzle/config';
import { openLibrary } from '../navigation';
import { NozzleSize } from '../profiles/NozzleSize';
import { ExtruderRows } from '../profiles/ExtruderRows';
import { useAskedValues } from '../profiles/view';
import { shownForPrinter } from '../profiles/printer-scope';

const edit = (...args: Parameters<typeof editSetup>) => { editSetup(...args).catch((e: Error) => toast('deviceslots_failed', { detail: e.message })); };

export function NozzleBar({ printer }: { printer: string }) {
  useAskedValues({ type: 'machine', id: printer });
  return <div className="device-nozzles"><NozzleSize printerId={printer}/><ExtruderRows printerId={printer}/></div>;
}

export function NozzleCard({ printer }: { printer: string }) {
  const record = useStore((s) => s.records.printers.find((p) => p.id === printer));
  if (!record?.nozzles.length) return null;
  const many = record.nozzles.length > 1, bambu = record.vendor === 'BBL';
  return <section className="device-card"><div className="device-card-head"><h2>Nozzle</h2><button type="button" className="btn" onClick={() => openLibrary('machine', { name: printer })}>Edit printer</button></div>
    {record.nozzles.map((n, i) => <div key={i} className="device-row"><span className="device-row-label">{many ? extruderLabel(i, record.nozzles.length, bambu) : 'Size'}</span>
      <span>{[`${Math.round(n.diameter * 1000) / 1000} mm`, bambu && (n.volume ?? INSTALLED.volume)].filter(Boolean).join(', ')}</span></div>)}</section>;
}

export function SlotsCard({ printer, live, nozzles = true }: { printer: string; live: boolean; nozzles?: boolean }) {
  const setup = useStore((s) => setupOf(s, printer)), library = useStore((s) => s.records.filaments), printers = useStore((s) => s.records.printers);
  const filaments = useMemo(() => library.filter((f) => !f.archived && (shownForPrinter(getState(), 'filament', f.id, printer) || setup?.slots.some((slot) => slot.filament === f.id)))
    .map((f) => ({ value: f.id, label: f.name })).sort((a, b) => a.label.localeCompare(b.label)), [library, printers, printer, setup]);
  if (!setup) return null;
  const model = setup.model, feed = feedOf(model), labels = slotLabels(setup, model, setup.slots.length);
  const units = feed ? unitsOf(feed, setup).length : 0;
  return <section className="device-card device-slot-map"><div className="device-slots-head"><h2>Filament</h2>{nozzles && <NozzleBar printer={printer}/>}</div>
    <div className="device-slot-grid">
    {feed && live && <span className="device-slots-units"><span>{feed.unit}</span><span>{units ? `${units} attached` : 'None'}</span></span>}
    {feed && !live && <label className="device-slots-units"><span>{feed.unit}</span>
      <Dropdown className="combo" aria-label={`${feed.unit} units`} value={String(units)} onValueChange={(v) => { const next = unitsOf(feed, setup).slice(0, Number(v)); while (next.length < Number(v)) next.push({ nozzle: nozzleFor(feed, next) }); setUnits(printer, next, feed.unit).catch((e: Error) => toast('deviceslots_failed_2', { detail: e.message })); }}
        options={Array.from({ length: feed.maxUnits + 1 }, (_, n) => ({ value: String(n), label: n === 0 ? 'None' : feed.maxUnits === 1 ? 'Attached' : `${n} attached` }))}/></label>}
    {setup.slots.map((slot, i) => <div key={slot.id} className="device-slot-row">
      {labels[i].group && labels[i].group !== labels[i - 1]?.group && <div className="device-slot-group">{labels[i].group}</div>}
      <span className="device-slot-label"><FilamentColourMenu printer={printer} slot={i}/></span>
      <Dropdown className="combo" aria-label={`${labels[i].label} filament`} value={slot.filament} placeholder="Pick a filament…"
        options={[{ value: '', label: 'Pick a filament…' }, ...filaments]}
        onValueChange={(v) => edit(printer, (x) => ({ ...x, slots: x.slots.map((s) => s.id === slot.id ? { ...s, filament: v } : s) }))}/>
    </div>)}
    </div>
  </section>;
}
