import { toggleSidebar } from '../sidebar';
import { setSettingsSheet, useOverlayRail } from '../workspace-sheet';
import { Segmented } from './kit';

export function RailSwitch({ panel }: { panel: 'result' | 'settings' }) {
  const overlay = useOverlayRail();
  return <div className="rail-switch"><Segmented label="Panel" value={panel} options={[{ id: 'result', label: 'Result' }, { id: 'settings', label: 'Settings' }]}
    onChange={(next) => overlay ? setSettingsSheet(next === 'settings') : toggleSidebar(next === 'result')} /></div>;
}
