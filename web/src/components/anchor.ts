const BOUND = '[data-menu-bound], .topbar, .tabbar, .sidebar, .pf-window, .modal, .optgroup, .opt-line';
export type Edge = { align: 'start' | 'end'; offset?: number; width?: number };
export function edgeOf(trigger: Element | null | undefined): Edge {
  if (!trigger) return { align: 'start' };
  const r = trigger.getBoundingClientRect(), box = (trigger.closest(BOUND) ?? document.documentElement).getBoundingClientRect();
  return { align: r.left > box.left + box.width / 2 ? 'end' : 'start' };
}
export function pickerEdgeOf(trigger: Element | null): Edge {
  const rail = trigger?.closest('.sidebar')?.getBoundingClientRect();
  return rail ? { align: 'start', offset: rail.left + 16 - trigger!.getBoundingClientRect().left, width: rail.width - 33 } : edgeOf(trigger);
}
