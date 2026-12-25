import { preferenceText, savePreferences, usePreference } from '../saved-preferences';
import { MenuButton, type MenuEntry } from './Menu';
import { Caret } from './Caret';
import type { OptionMode } from '../options';
import { effectiveMode, setState, useStore } from '../state/store';
const choices=[{id:'simple',label:'Simple'},{id:'advanced',label:'Advanced'},{id:'develop',label:'Expert'}] as const;
type Detail = (typeof choices)[number]['id'];
const EDITOR_DETAIL = 'orca.editor_detail';
const pick = (mode: Detail) => {
  savePreferences({'orca.settings_detail': mode, 'orca.developer_mode': '0'});
  setState({uiMode: mode, developerMode: false});
};
const detailItems = (value: OptionMode, onPick: (mode: Detail) => void): MenuEntry[] =>
  choices.map((o) => ({label: o.label, role: 'menuitemradio', checked: o.id === (value === 'developer' ? 'develop' : value), action: () => onPick(o.id)}));
export const useDetailItems = () => detailItems(useStore(effectiveMode), pick);
export function useEditorDetail(): OptionMode {
  usePreference(EDITOR_DETAIL);
  const saved = preferenceText(EDITOR_DETAIL);
  return saved === 'simple' || saved === 'advanced' ? saved : 'develop';
}
function DetailMenu({value, onPick}: {value: OptionMode; onPick(mode: Detail): void}) {
  const current = choices.find((o) => o.id === (value === 'developer' ? 'develop' : value)) ?? choices[0];
  return <MenuButton className="btn detail-menu" label={`Settings detail: ${current.label}`} items={detailItems(value, onPick)}>{current.label} settings<Caret/></MenuButton>;
}
export const SettingsDetail = () => <DetailMenu value={useStore(effectiveMode)} onPick={pick}/>;
export const EditorDetail = () => <DetailMenu value={useEditorDetail()} onPick={(mode) => savePreferences({[EDITOR_DETAIL]: mode})}/>;
