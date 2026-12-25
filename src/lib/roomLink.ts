export type LinkState = 'on' | 'lost' | 'offline' | 'back';

export const LINK_GRACE_MS = 1000;
export const LINK_BACK_MS = 2000;

/** Turns a flickering connection into what a person should be told: a blink says nothing, a loss is said, and so is the return. */
export function watchLink(tell: (state: LinkState) => void) {
  let state: LinkState = 'on';
  let seen: 'on' | 'lost' | 'offline' = 'on';
  let timer: ReturnType<typeof setTimeout> | undefined;

  function go(next: LinkState) {
    if (next === state) return;
    state = next;
    tell(next);
  }

  return {
    update(now: 'on' | 'lost' | 'offline') {
      if (now === seen) return;
      seen = now;
      clearTimeout(timer);
      if (now === 'offline') go('offline');
      else if (now === 'lost') {
        if (state === 'offline') go('lost');
        else timer = setTimeout(() => go('lost'), LINK_GRACE_MS);
      } else if (state === 'lost' || state === 'offline') {
        go('back');
        timer = setTimeout(() => go('on'), LINK_BACK_MS);
      } else go('on');
    },
    stop() {
      clearTimeout(timer);
    },
  };
}
