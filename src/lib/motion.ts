import { prefersReducedMotion } from './appPrefs';
import { haptic } from './haptics';

const SPRING = 'cubic-bezier(0.3, 1.35, 0.5, 1)';
const REVEAL_COLUMNS = [9, 16, 30, 54];
const REVEAL_STEP_MS = 70;

function animate(el: Element | null | undefined, frames: Keyframe[], options: KeyframeAnimationOptions) {
  if (el && !prefersReducedMotion()) el.animate(frames, options);
}

/** A ring that leaves the edge of a card: something about the whole card has just been settled. */
export function pulse(el: Element | null | undefined) {
  const ring = 'color-mix(in srgb, var(--accent) 55%, transparent)';
  animate(el, [{ boxShadow: `0 0 0 0 ${ring}` }, { boxShadow: '0 0 0 10px transparent' }], { duration: 320, easing: 'ease-out' });
}

/** The field says no. Only for an answer that was wrong, not for one that is missing. */
export function refuse(input: Element | null | undefined) {
  animate(input?.closest('.passphrase') ?? input, [0, -6, 5, -3, 2, 0].map((x) => ({ transform: `translateX(${x}px)` })), { duration: 260, easing: 'ease-out' });
  haptic('warning');
}

/** `use:hop={key}` lets an avatar jump whenever the key changes. */
export function hop(node: HTMLElement, key: unknown) {
  let last = key;
  return {
    update(next: unknown) {
      if (next === last) return;
      last = next;
      animate(node, [
        { transform: 'none' },
        { transform: 'translateY(-14%) scale(1.06, 0.98) rotate(-5deg)', offset: 0.4 },
        { transform: 'none' },
      ], { duration: 280, easing: SPRING });
    },
  };
}

/** `use:pixelReveal` brings a freshly opened picture into focus from a coarse grid. */
export function pixelReveal(img: HTMLImageElement) {
  if (prefersReducedMotion()) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let canvas: HTMLCanvasElement | undefined;
  let gone = false;
  img.style.visibility = 'hidden';

  function finish() {
    canvas?.remove();
    img.style.visibility = '';
  }

  function run() {
    const parent = img.parentElement;
    if (gone || !parent || !img.naturalWidth || !img.clientWidth) return finish();
    if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative';
    const box = { w: img.clientWidth, h: img.clientHeight };
    const fit = getComputedStyle(img).objectFit === 'contain' ? Math.min(box.w / img.naturalWidth, box.h / img.naturalHeight) : 0;
    const w = fit ? img.naturalWidth * fit : box.w;
    const h = fit ? img.naturalHeight * fit : box.h;
    canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    canvas.className = 'pixel-reveal';
    Object.assign(canvas.style, {
      left: `${img.offsetLeft + img.clientLeft + (box.w - w) / 2}px`,
      top: `${img.offsetTop + img.clientTop + (box.h - h) / 2}px`,
      width: `${w}px`,
      height: `${h}px`,
      borderRadius: getComputedStyle(img).borderRadius,
    });
    parent.insertBefore(canvas, img.nextSibling);
    const context = canvas.getContext('2d');
    const step = (index: number) => {
      if (gone || !canvas || !context || index >= REVEAL_COLUMNS.length) return finish();
      canvas.width = REVEAL_COLUMNS[index];
      canvas.height = Math.max(1, Math.round((canvas.width * h) / w));
      context.drawImage(img, 0, 0, canvas.width, canvas.height);
      timer = setTimeout(() => step(index + 1), REVEAL_STEP_MS);
    };
    step(0);
  }

  img.decode().then(run, finish);
  return {
    destroy() {
      gone = true;
      clearTimeout(timer);
      finish();
    },
  };
}
