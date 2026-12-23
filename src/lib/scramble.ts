const GLYPHS = '!<>-_\\/[]{}=+*^?#';
const WAVE = 8;

const glyph = () => GLYPHS[(Math.random() * GLYPHS.length) | 0];

export function scrambleTail(text: string, from: number, cap: number): string {
  let out = text.slice(0, from);
  for (let i = from; i < cap; i++) out += text[i] === '\n' ? '\n' : glyph();
  return out;
}

/** One frame of `from` turning into `to`: a short wave of glyphs runs left to right and leaves `to` behind it. */
export function sealFrame(from: string, to: string, progress: number): string {
  const plain = Array.from(from);
  const length = Math.max(plain.length, to.length);
  const head = Math.floor(Math.min(Math.max(progress, 0), 1) * (length + WAVE));
  const done = Math.min(Math.max(0, head - WAVE), length);
  const wave = Array.from({ length: Math.min(head, length) - done }, glyph).join('');
  return to.slice(0, done) + wave + plain.slice(head).join('');
}

/** One frame of `text` burning up from its right end: a few ember glyphs eat what is left of it. */
export function burnFrame(text: string, progress: number): string {
  const chars = Array.from(text);
  const left = Math.ceil((1 - Math.min(Math.max(progress, 0), 1)) * (chars.length + WAVE)) - WAVE;
  const embers = Math.min(WAVE, Math.max(0, left + WAVE), chars.length - Math.max(0, left));
  return chars.slice(0, Math.max(0, left)).join('') + Array.from({ length: embers }, glyph).join('');
}

export function playFrames(ms: number, draw: (progress: number) => void, done: () => void): () => void {
  const started = performance.now();
  let raf = 0;
  const step = (now: number) => {
    const progress = Math.max(0, now - started) / ms;
    if (progress >= 1) {
      done();
      return;
    }
    draw(progress);
    raf = requestAnimationFrame(step);
  };
  draw(0);
  raf = requestAnimationFrame(step);
  return () => cancelAnimationFrame(raf);
}
