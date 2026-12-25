import { toggleSidebar, useSidebarHidden } from '../sidebar';
import { Segmented } from './kit';

export function RailSwitch() {
  const result = useSidebarHidden();
  return <div className="rail-switch"><Segmented label="Panel" value={result ? 'result' : 'settings'} options={[{ id: 'result', label: 'Result' }, { id: 'settings', label: 'Settings' }]}
    onChange={(next) => toggleSidebar(next === 'result')} /></div>;
}
