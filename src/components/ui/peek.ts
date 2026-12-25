export interface PeekOptions {
  /** true while the button is held, false once it is let go. Not called any more when the button is taken away. */
  onpeek: (shown: boolean) => void;
}

const HOLD_MS = 250;
const CLICK_MS = 100;

/** Hold to look: the pointer or Space held on a toggle shows it for as long as it is held. A short press stays a click. */
export function peek(node: HTMLElement, options: PeekOptions) {
  let opts = options;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pressed: number | undefined;
  let released = Infinity;
  let shown = false;
  let swallow = false;

  function start(event: Event) {
    clearTimeout(timer);
    swallow = false;
    pressed = event.timeStamp;
    released = Infinity;
    timer = setTimeout(() => {
      shown = true;
      opts.onpeek(true);
    }, HOLD_MS);
  }

  function end() {
    clearTimeout(timer);
    pressed = undefined;
    if (!shown) return;
    shown = false;
    swallow = true;
    opts.onpeek(false);
  }

  // The times are those of the events. On a busy phone the timer comes late, and a long press must not count as a tap.
  function release(event: Event) {
    const held = pressed !== undefined && event.timeStamp - pressed >= HOLD_MS;
    end();
    if (held) swallow = true;
    released = event.timeStamp;
  }

  // Taking the button away blurs it first, in the middle of an update that must not be answered with another change.
  const onblur = () => queueMicrotask(() => { if (node.isConnected) end(); });
  const onpointerdown = (event: PointerEvent) => { if (event.button === 0) start(event); };
  const onkeydown = (event: KeyboardEvent) => {
    if (event.key !== ' ') swallow = false;
    else if (!event.repeat) start(event);
  };
  const onkeyup = (event: KeyboardEvent) => { if (event.code === 'Space') release(event); };
  const oncontextmenu = (event: Event) => { if (pressed !== undefined) event.preventDefault(); };
  // The click that belongs to the release carries its time. One that never comes must not cost the next.
  const onclick = (event: Event) => {
    const mine = swallow && event.timeStamp - released < CLICK_MS;
    swallow = false;
    if (!mine) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  node.addEventListener('pointerdown', onpointerdown);
  node.addEventListener('keydown', onkeydown);
  addEventListener('keyup', onkeyup);
  node.addEventListener('contextmenu', oncontextmenu);
  node.addEventListener('blur', onblur);
  node.addEventListener('click', onclick, true);
  addEventListener('pointerup', release);
  addEventListener('pointercancel', release);
  document.addEventListener('visibilitychange', end);

  return {
    update(next: PeekOptions) { opts = next; },
    destroy() {
      clearTimeout(timer);
      shown = false;
      node.removeEventListener('pointerdown', onpointerdown);
      node.removeEventListener('keydown', onkeydown);
      removeEventListener('keyup', onkeyup);
      node.removeEventListener('contextmenu', oncontextmenu);
      node.removeEventListener('blur', onblur);
      node.removeEventListener('click', onclick, true);
      removeEventListener('pointerup', release);
      removeEventListener('pointercancel', release);
      document.removeEventListener('visibilitychange', end);
    },
  };
}
