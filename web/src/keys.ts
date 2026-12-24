const scrollKeys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', ' '];
let pressed: EventTarget | null = null;
addEventListener('pointerdown', (e) => { pressed = e.target; }, true);

function scrolls(e: KeyboardEvent) {
  if (!scrollKeys.includes(e.key)) return false;
  const horizontal = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
  const from = e.target === document.body ? pressed : e.target;
  for (let el = from instanceof Element ? from : null; el && el !== document.body; el = el.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(el);
    if (horizontal
      ? /auto|scroll/.test(overflowX) && el.scrollWidth > el.clientWidth
      : /auto|scroll/.test(overflowY) && el.scrollHeight > el.clientHeight) return true;
  }
  return false;
}

export const ownsKeys = (e: KeyboardEvent) =>
  e.target instanceof Element && !!e.target.closest('input,select,textarea,[contenteditable="true"],[role="slider"],[role="menu"],[role="listbox"],[aria-haspopup="listbox"],[role="dialog"],dialog') || scrolls(e);

