import { prefersReducedMotion } from './appPrefs';
import { haptic } from './haptics';
import { burnFrame, playFrames } from './scramble';

const SPRING = 'cubic-bezier(0.3, 1.35, 0.5, 1)';
const EASE_OUT = 'cubic-bezier(0.2, 0, 0, 1)';
const BURN_MS = 180;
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

/** Something new comes in from the side it belongs to: 8 px at most, never with an overshoot. */
export function arrive(el: Element | null | undefined, { x = 0, y = 0 }: { x?: number; y?: number } = {}) {
  animate(el, [{ opacity: 0, transform: `translate(${x}px, ${y}px)` }, { opacity: 1, transform: 'none' }], { duration: 180, easing: EASE_OUT });
}

/** What a press has changed begins at its head, even when the page had been scrolled past it. */
export function showTop(el: Element | null | undefined) {
  if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
}

/** One ring of a phone, for a call that has just come in. */
export function ring(el: Element | null | undefined) {
  animate(el, [0, -14, 12, -9, 6, 0].map((deg) => ({ transform: `rotate(${deg}deg)` })), { duration: 280, easing: 'ease-in-out' });
}

/** The text is eaten from its end, then the row closes. Remove the element once this resolves. */
export async function burnAway(el: HTMLElement | null | undefined): Promise<void> {
  if (!el || prefersReducedMotion() || document.hidden) return;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const pieces: { node: Text; length: number }[] = [];
  let text = '';
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (!node.data.trim() || node.parentElement?.closest('.sr-only')) continue;
    pieces.push({ node, length: Array.from(node.data).length });
    text += node.data;
  }
  const box = el.getBoundingClientRect();
  el.style.overflow = 'clip';
  el.style.minHeight = `${box.height}px`;
  await new Promise<void>((resolve) => {
    const cancel = playFrames(BURN_MS, (progress) => {
      const left = Array.from(burnFrame(text, progress));
      for (const { node, length } of pieces) node.data = left.splice(0, length).join('');
    }, resolve);
    setTimeout(() => { cancel(); resolve(); }, BURN_MS + 100);
  });
  el.style.minHeight = '0';
  const { marginTop, marginBottom, paddingTop, paddingBottom } = getComputedStyle(el);
  await Promise.race([
    el.animate([
      { height: `${box.height}px`, marginTop, marginBottom, paddingTop, paddingBottom, opacity: 1 },
      { height: '0px', marginTop: '0px', marginBottom: '0px', paddingTop: '0px', paddingBottom: '0px', opacity: 0 },
    ], { duration: 120, easing: EASE_OUT, fill: 'forwards' }).finished,
    new Promise((resolve) => setTimeout(resolve, 250)),
  ]).catch(() => {});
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
