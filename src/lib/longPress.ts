const HOLD_MS = 500;
const SLOP_PX = 10;

/** While the finger rests, the element carries `data-held`, so that the hold can be felt. */
export function longPress(node: HTMLElement, callback: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let start: { x: number; y: number } | null = null;
  let fired = false;

  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
    start = null;
    delete node.dataset.held;
  };

  function down(event: PointerEvent) {
    if (event.pointerType !== 'touch') return;
    if ((event.target as HTMLElement | null)?.closest('button, a, input, audio, video, [role="button"]')) return;
    fired = false;
    start = { x: event.clientX, y: event.clientY };
    node.dataset.held = '';
    timer = setTimeout(() => {
      fired = true;
      cancel();
      callback();
    }, HOLD_MS);
  }

  function move(event: PointerEvent) {
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > SLOP_PX) cancel();
  }

  function menu(event: Event) {
    if (fired || start) event.preventDefault();
  }

  // Otherwise the mouse events a browser makes up from the lifted finger would press whatever has just opened under it.
  function lift(event: TouchEvent) {
    if (fired && event.cancelable) event.preventDefault();
    fired = false;
  }

  node.addEventListener('pointerdown', down);
  node.addEventListener('pointermove', move);
  node.addEventListener('pointerup', cancel);
  node.addEventListener('pointercancel', cancel);
  node.addEventListener('contextmenu', menu);
  node.addEventListener('touchend', lift);
  return {
    update(next: () => void) {
      callback = next;
    },
    destroy() {
      cancel();
      node.removeEventListener('pointerdown', down);
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', cancel);
      node.removeEventListener('pointercancel', cancel);
      node.removeEventListener('contextmenu', menu);
      node.removeEventListener('touchend', lift);
    },
  };
}
