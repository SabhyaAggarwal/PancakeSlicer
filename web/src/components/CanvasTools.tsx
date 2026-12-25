import { Range } from './Range';
import { useSyncExternalStore } from 'react';
import { alignSection, sectionView, setSection, subscribeSection } from '../plater/section';
import { SURFACE_LEGEND, toggleTopSurfaces, useSurfaceSource, useTopSurfaces } from '../top-surfaces';
import { Caret } from './Caret';
import { Glyph } from './Glyph';
import { MenuButton } from './Menu';
import { useViewItems } from './view-menu';

export function ViewMenu() {
  return <MenuButton className="btn-ghost canvas-more canvas-view" label="View options" items={useViewItems()}>View<Caret/></MenuButton>;
}

export default function CanvasTools() {
  const s = useSyncExternalStore(subscribeSection, sectionView);
  const surfaces = useTopSurfaces();
  const from = useSurfaceSource();
  if (!s.open && surfaces === 'off') return null;
  return (
    <div className="canvas-tools">
      {surfaces !== 'off' && (
        <div className="canvas-surface-legend" role="status">
          {SURFACE_LEGEND.map(([colour, label]) => <span key={label}><i style={{ background: colour }} />{label}</span>)}
          <span className="canvas-surface-source">{from === 'slice' ? 'From the slice' : from === 'plan' ? 'Preview estimate (slice to finalize)' : 'Estimated (slice to confirm)'}</span>
          <button type="button" className="icon-btn" aria-label="Hide top surfaces" onClick={() => toggleTopSurfaces()}><Glyph name="close" size={14}/></button>
        </div>
      )}
      {s.open && (
        <div className="canvas-section-panel">
          <span>Section view</span>
          <Range min={0} max={1} step={0.01} value={s.ratio} aria-label="Section view" onValueChange={(next) => setSection({ ratio: next })} />
          <input className="text num" type="number" min={0} max={1} step={0.05} value={s.ratio.toFixed(2)} aria-label="Section view ratio" onChange={(e) => setSection({ ratio: Number(e.target.value) || 0 })} />
          <button type="button" className="btn" onClick={alignSection}>Set viewing angle</button>
          <button type="button" className="icon-btn" aria-label="Close section view" onClick={() => setSection({ open: false, ratio: 0 })}><Glyph name="close" size={14}/></button>
        </div>
      )}
    </div>
  );
}
