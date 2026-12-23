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
