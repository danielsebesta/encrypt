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
  let shown = false;
  let swallow = false;

  function start() {
    clearTimeout(timer);
    swallow = false;
    timer = setTimeout(() => {
      shown = true;
      opts.onpeek(true);
    }, HOLD_MS);
  }

  function end() {
    clearTimeout(timer);
    if (!shown) return;
    shown = false;
    swallow = true;
    opts.onpeek(false);
  }

  // The click that belongs to the release comes at once. One that never comes must not cost the next Enter.
  function release() {
    end();
    if (swallow) setTimeout(() => { swallow = false; }, CLICK_MS);
  }

  // Taking the button away blurs it first, in the middle of an update that must not be answered with another change.
  const onblur = () => queueMicrotask(() => { if (node.isConnected) end(); });
  const onpointerdown = (event: PointerEvent) => { if (event.button === 0) start(); };
  const onkeydown = (event: KeyboardEvent) => { if (event.key === ' ' && !event.repeat) start(); };
  const onkeyup = (event: KeyboardEvent) => { if (event.code === 'Space') release(); };
  const oncontextmenu = (event: Event) => { if (shown || timer) event.preventDefault(); };
  const onclick = (event: Event) => {
    if (!swallow) return;
    swallow = false;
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
