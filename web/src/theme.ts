import { bootShape } from './boot-shape';
import { observePreference, preferenceText, savedPreferencesSnapshot, savePreferences } from './saved-preferences';
export type ThemePref = 'system' | 'light' | 'dark';

const KEY = 'orca.web.theme';
const media = window.matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set<() => void>();
const read = (saved: string | undefined): ThemePref => saved === 'system' || saved === 'light' ? saved : 'dark';
let pref: ThemePref = read(bootShape()?.theme);
let dark = false;


function apply(changed = false) {
  const next = pref === 'dark' || (pref === 'system' && media.matches);
  document.documentElement.dataset.theme = next ? 'dark' : 'light';
  if (next === dark && !changed) return;
  dark = next;
  listeners.forEach((l) => l());
}

media.addEventListener('change', () => apply());
apply();

export const themePref = () => pref;
export const isDark = () => dark;

export function setThemePref(p: ThemePref) {
  pref = p;
  savePreferences({[KEY]: p});
  apply(true);
}

export function subscribeTheme(l: () => void) {
  listeners.add(l);
  return () => void listeners.delete(l);
}

observePreference(KEY, () => { const saved = preferenceText(KEY); if (saved === undefined && !savedPreferencesSnapshot().hydrated) return; pref = read(saved); apply(true); });
