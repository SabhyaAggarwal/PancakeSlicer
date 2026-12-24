import { Range } from './Range';
import { useSyncExternalStore } from 'react';
import { alignSection, sectionView, setSection, subscribeSection } from '../plater/section';
import { SURFACE_LEGEND, toggleTopSurfaces, useSurfaceSource, useTopSurfaces } from '../top-surfaces';
import { IconButton } from './Icon';
import { Glyph, type GlyphName } from './Glyph';

let lastRatio = 0.5;

function ViewTool({ glyph, label, on, busy, onClick }: { glyph: GlyphName; label: string; on?: boolean; busy?: boolean; onClick(): void }) {
  return <button type="button" className={`icon-btn view-tool${busy ? ' loading' : ''}`} aria-label={label} title={label} aria-pressed={on} onClick={onClick}><Glyph name={glyph}/></button>;
}

export default function CanvasTools() {
  const s = useSyncExternalStore(subscribeSection, sectionView);
  const active = s.ratio > 0;
  const surfaces = useTopSurfaces();
  const from = useSurfaceSource();
  const toggle = () => { if (active) { lastRatio = s.ratio; setSection({ ratio: 0 }); } else setSection({ ratio: lastRatio }); };
  return (
    <div className="canvas-tools">
      {s.open && (
        <div className="canvas-section-panel">
          <span>Section view</span>
          <Range min={0} max={1} step={0.01} value={s.ratio} aria-label="Section view" onValueChange={(next) => setSection({ ratio: next })} />
          <input className="text num" type="number" min={0} max={1} step={0.05} value={s.ratio.toFixed(2)} aria-label="Section view ratio" onChange={(e) => setSection({ ratio: Number(e.target.value) || 0 })} />
          <button type="button" className="btn small" onClick={alignSection}>Set viewing angle</button>
          <IconButton icon="revert_btn" size={14} title="Reset" disabled={!active} onClick={() => setSection({ ratio: 0 })} />
        </div>
      )}
      <span onContextMenu={(e) => { e.preventDefault(); toggle(); }} onWheel={(e) => setSection({ ratio: s.ratio + (e.deltaY > 0 ? -0.01 : 0.01) })}
        onAuxClick={(e) => e.button === 1 && alignSection()}>
        <ViewTool glyph="section" label="Section view" on={s.open || active} onClick={() => setSection({ open: !s.open })} />
      </span>
      <span className="canvas-surfaces">
        <ViewTool glyph="surface" label="Top surfaces" on={surfaces !== 'off'} busy={surfaces === 'loading'} onClick={() => toggleTopSurfaces()} />
        {surfaces !== 'off' && (
          <span className="canvas-surface-legend" role="status">
            {SURFACE_LEGEND.map(([colour, label]) => <span key={label}><i style={{ background: colour }} />{label}</span>)}
            <span className="canvas-surface-source">{from === 'slice' ? 'From the slice' : from === 'plan' ? 'Preview estimate (slice to finalize)' : 'Estimated (slice to confirm)'}</span>
          </span>
        )}
      </span>
      <ViewTool glyph="fit" label="Fit view" onClick={() => window.dispatchEvent(new CustomEvent('camera-fit'))} />
    </div>
  );
}
