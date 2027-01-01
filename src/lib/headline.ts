/**
 * The headline of the home page: its end is exchanged the way a message is unlocked, letter by letter out of characters,
 * and a letter that is pressed falls to pieces and comes back. Drawn on a canvas over the real words, and only while
 * something moves. The words stay in the page for everybody else.
 */
import { prefersReducedMotion } from './appPrefs';

const GLYPHS = '#$%&@*+=?!/<>{}[]01xX~^;:';
const HOLD_MS = 4600;
const STEP_MS = 38;
const SCRAMBLE_MS = 300;
const GLYPH_MS = 48;
const AWAY_MS = 900;
const REACH = 130;
const ABOVE = 48;
const BELOW = 230;
const MONO = '"Commit Mono", monospace';

type Tint = [number, number, number];
interface Spring { at: number; to: number; v: number }
interface Letter {
  char: string;
  /** What stood here before; it is shown until its turn to change has come. */
  before: string;
  x: Spring; y: Spring; size: Spring; heat: Spring;
  /** Where it belongs once its turn has come. */
  next: number;
  width: number;
  begin: number;
  end: number;
  /** In pieces until then. */
  back: number;
  glyph: string;
  glyphAt: number;
}
interface Shard { glyph: string; x: number; y: number; vx: number; vy: number; angle: number; spin: number; size: number; start: number }

const spring = (at: number, to = at): Spring => ({ at, to, v: 0 });
const any = () => GLYPHS[Math.floor(Math.random() * GLYPHS.length)]!;
function pull(s: Spring, dt: number, stiff = 210, damp = 24) {
  s.v += ((s.to - s.at) * stiff - s.v * damp) * dt;
  s.at += s.v * dt;
}

/** The words every phrase begins with stay where they are while the rest is exchanged. */
export function sharedStart(phrases: string[]): string {
  const words = phrases.map((phrase) => phrase.split(' '));
  let count = 0;
  while (words.every((list) => list.length > count + 1 && list[count] === words[0]![count])) count += 1;
  return words[0]!.slice(0, count).join(' ');
}

/** The cells of a small grid that a letter covers, so that its pieces have its shape. */
function pieces(char: string, font: string, size: number): { x: number; y: number }[] {
  const columnWidth = size * 0.155;
  const rowHeight = size * 0.19;
  const sketch = document.createElement('canvas');
  const width = (sketch.width = Math.ceil(size * 1.2));
  const height = (sketch.height = Math.ceil(size * 1.5));
  const pen = sketch.getContext('2d', { willReadFrequently: true });
  if (!pen) return [];
  pen.font = font;
  pen.textAlign = 'center';
  const inked = pen.measureText(char);
  pen.fillText(char, width / 2, size * 1.1);
  const { data } = pen.getImageData(0, 0, width, height);
  const ink = (x: number, y: number) => data[(Math.round(y) * width + Math.round(x)) * 4 + 3] ?? 0;
  // A browser that guards against fingerprinting hands out noise. Then the box of the letter has to do.
  const honest = [[1, 1], [width - 2, 1], [1, height - 2], [width - 2, height - 2]].every(([x, y]) => ink(x!, y!) < 16);
  const left = -inked.actualBoundingBoxLeft;
  const right = inked.actualBoundingBoxRight;
  const top = -inked.actualBoundingBoxAscent;
  const bottom = inked.actualBoundingBoxDescent;
  const columns = Math.max(1, Math.round((right - left) / columnWidth));
  const rows = Math.max(1, Math.round((bottom - top) / rowHeight));
  const found: { x: number; y: number }[] = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const x = left + ((column + 0.5) / columns) * (right - left);
      const y = top + ((row + 0.5) / rows) * (bottom - top);
      const near = [[0, 0], [-0.25, 0], [0.25, 0], [0, -0.25], [0, 0.25]].filter(([a, b]) => ink(width / 2 + x + a! * columnWidth, size * 1.1 + y + b! * rowHeight) > 110).length;
      if (!honest || near >= 2) found.push({ x, y });
    }
  }
  return found;
}

export function headline(title: HTMLElement, phrases: string[], calm: () => boolean): (() => void) | null {
  const [first, second] = title.querySelectorAll<HTMLElement>('span');
  const canvas = document.createElement('canvas');
  const pen = canvas.getContext('2d');
  if (!pen || !first || !second || prefersReducedMotion() || window.matchMedia('(forced-colors: active)').matches) return null;

  const start = sharedStart(phrases);
  const startLetters = start.replace(/\s/g, '').length;
  let family = '';
  let full = 0;
  let tracking = 0;
  let width = 0;
  let height = 0;
  let ratio = 1;
  let lines: number[] = [];
  let ink: Tint = [0, 0, 0];
  let accent: Tint = [0, 0, 0];
  let letters: Letter[] = [];
  let shards: Shard[] = [];
  let current = 0;

  const fontOf = (size: number, weight = 600) => `${weight} ${size}px ${family}`;
  const rgb = (token: string) => {
    const hex = getComputedStyle(document.documentElement).getPropertyValue(token).trim().slice(1);
    return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Tint;
  };
  const colors = () => {
    ink = rgb('--text');
    accent = rgb('--accent');
  };

  function measure() {
    const style = getComputedStyle(title);
    family = style.fontFamily;
    full = parseFloat(style.fontSize);
    tracking = parseFloat(style.letterSpacing) || 0;
    const box = title.getBoundingClientRect();
    width = document.documentElement.clientWidth;
    height = Math.ceil(box.height) + ABOVE + BELOW;
    ratio = Math.min(3, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.cssText = `position:absolute;left:${-box.left}px;top:${-ABOVE}px;width:${width}px;height:${height}px;max-width:none;pointer-events:none;letter-spacing:0`;
    // A canvas takes the spacing of the heading it stands in, and here every letter is placed by hand.
    pen!.letterSpacing = '0px';
    pen!.font = fontOf(full);
    const ascent = pen!.measureText('x').fontBoundingBoxAscent;
    const tops = [first!, second!].map((span) => span.getClientRects()[0]!.top - box.top + ABOVE + ascent);
    lines = tops[1]! - tops[0]! > full / 2 ? tops : [tops[0]!];
  }

  /** Where every letter of a phrase belongs, in the order they are read. */
  function places(phrase: string) {
    const rows = lines.length > 1 && start ? [start, phrase.slice(start.length + 1)] : [phrase];
    pen!.font = fontOf(full);
    const spread = (text: string) => pen!.measureText(text).width + text.length * tracking;
    const size = full * Math.min(1, (Math.min(width, 1184) - 32) / Math.max(...rows.map(spread)));
    const scale = size / full;
    return rows.flatMap((row, i) => {
      const left = width / 2 - (spread(row) * scale) / 2;
      return [...row].flatMap((char, n) => {
        const own = pen!.measureText(char).width * scale;
        return char === ' ' ? [] : [{ char, x: left + (spread(row.slice(0, n + 1)) - tracking) * scale - own / 2, y: lines[i]!, size, width: own }];
      });
    });
  }

  const put = (spot: ReturnType<typeof places>[number]): Letter => ({
    char: spot.char, before: spot.char, x: spring(spot.x), y: spring(spot.y), size: spring(spot.size), heat: spring(0), next: spot.x, width: spot.width, begin: 0, end: 0, back: 0, glyph: any(), glyphAt: 0,
  });

  function change(now: number) {
    current = (current + 1) % phrases.length;
    const spots = places(phrases[current]!);
    const old = letters;
    letters = spots.map((spot, i) => {
      const was = old[i];
      const l = was ?? put(spot);
      l.next = spot.x;
      if (i < startLetters || !was) l.x.to = spot.x;
      l.y.to = spot.y;
      l.size.to = spot.size;
      l.width = spot.width;
      if (i < startLetters) return l;
      l.before = was ? was.char : '';
      l.char = spot.char;
      l.begin = now + (i - startLetters) * STEP_MS;
      l.end = l.begin + SCRAMBLE_MS;
      return l;
    });
    // What the new words have no place for goes out the same way.
    old.slice(spots.length).forEach((l, i) => {
      l.before = l.char;
      l.char = '';
      l.begin = now + (spots.length - startLetters + i) * STEP_MS;
      l.end = l.begin + SCRAMBLE_MS;
      letters.push(l);
    });
    wake(now + letters.length * STEP_MS + SCRAMBLE_MS + 700);
  }

  function crumble(l: Letter, now: number) {
    const size = l.size.at;
    const parts = pieces(l.char, fontOf(size), size);
    const bottom = Math.max(...parts.map((part) => part.y));
    for (const part of parts) {
      shards.push({
        glyph: any(), x: l.x.at + part.x, y: l.y.at + part.y, vx: (Math.random() - 0.5) * 46, vy: 0, angle: 0, spin: (Math.random() - 0.5) * 5, size: size * 0.235,
        // It gives way from below, and what stood on it follows.
        start: now + 130 + ((bottom - part.y) / size) * 330 + Math.random() * 90,
      });
    }
    l.back = now + AWAY_MS;
    l.before = '';
    l.begin = l.back;
    l.end = l.back + SCRAMBLE_MS;
    wake(now + AWAY_MS + 1400);
  }

  // ---- the hand
  const hand = { x: -1e4, y: -1e4, over: null as Letter | null };

  function onMove(event: PointerEvent) {
    const box = canvas.getBoundingClientRect();
    hand.x = event.clientX - box.left;
    hand.y = event.clientY - box.top;
    const now = performance.now();
    const inside = event.target instanceof Node && title.contains(event.target);
    const over = inside ? (letters.find((l) => l.char && !l.back && Math.abs(l.x.at - hand.x) < l.width / 2 + 2 && Math.abs(l.y.at - l.size.at * 0.34 - hand.y) < l.size.at * 0.55) ?? null) : null;
    if (over && over !== hand.over && event.pointerType === 'mouse' && now > over.end) {
      over.before = over.char;
      over.begin = now;
      over.end = now + 150;
    }
    hand.over = over;
    title.style.cursor = over ? 'pointer' : '';
    if (Math.abs(hand.y - lines[0]!) < 320) wake(now + 700);
  }

  function onLeave() {
    hand.x = hand.y = -1e4;
    hand.over = null;
    wake(performance.now() + 700);
  }

  function onPress(event: PointerEvent) {
    onMove(event);
    if (hand.over) crumble(hand.over, performance.now());
    if (event.pointerType !== 'mouse') onLeave();
  }

  // ---- one frame
  function draw(now: number, dt: number) {
    pen!.setTransform(ratio, 0, 0, ratio, 0, 0);
    pen!.clearRect(0, 0, width, height);
    pen!.textAlign = 'center';
    pen!.textBaseline = 'alphabetic';
    for (const l of letters) {
      const push = Math.max(0, 1 - Math.hypot(l.x.at - hand.x, l.y.at - l.size.at * 0.34 - hand.y) / REACH);
      l.heat.to = push * push * (3 - 2 * push);
      for (const s of [l.x, l.y, l.size]) pull(s, dt);
      pull(l.heat, dt, 260, 22);
      if (l.back) {
        if (now < l.back) continue;
        l.back = 0;
      }
      const heat = Math.max(0, Math.min(1, l.heat.at));
      const y = l.y.at - heat * l.size.at * 0.1;
      if (now >= l.begin) l.x.to = l.next;
      if (now >= l.begin && now < l.end) {
        if (now - l.glyphAt > GLYPH_MS) {
          l.glyph = any();
          l.glyphAt = now;
        }
        pen!.font = `500 ${l.size.at * 0.78}px ${MONO}`;
        pen!.fillStyle = `rgb(${accent.join()})`;
        pen!.fillText(l.glyph, l.x.at, y);
        continue;
      }
      const char = now < l.begin ? l.before : l.char;
      if (!char) continue;
      pen!.font = fontOf(l.size.at, 600 + Math.round(heat * 10) * 10);
      pen!.fillStyle = `rgb(${ink.map((v, i) => Math.round(v + (accent[i]! - v) * heat)).join()})`;
      pen!.fillText(char, l.x.at, y);
    }
    pen!.textBaseline = 'middle';
    for (const s of shards) {
      const age = (now - s.start) / 1000;
      if (age > 0) {
        s.vy += 1150 * dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.angle += s.spin * dt;
      }
      const fade = Math.max(0, Math.min(1, 1.5 - Math.max(0, age) * 2.1));
      pen!.save();
      pen!.translate(s.x, s.y);
      pen!.rotate(s.angle);
      pen!.globalAlpha = fade;
      pen!.font = `500 ${s.size}px ${MONO}`;
      pen!.fillStyle = `rgb(${accent.join()})`;
      pen!.fillText(s.glyph, 0, 0);
      pen!.restore();
    }
    shards = shards.filter((s) => now - s.start < 720);
    letters = letters.filter((l) => l.char || now < l.end);
  }

  let frame = 0;
  let last = 0;
  let awake = 0;

  function tick(now: number) {
    const dt = Math.min(0.032, (now - (last || now)) / 1000);
    last = now;
    draw(now, dt);
    if (now < awake) frame = requestAnimationFrame(tick);
    else frame = last = 0;
  }

  /** Nothing is drawn while nothing moves. */
  function wake(until: number) {
    awake = Math.max(awake, until);
    frame ||= requestAnimationFrame(tick);
  }

  function lay() {
    measure();
    letters = places(phrases[current]!).map(put);
    shards = [];
    draw(performance.now(), 0);
  }

  title.insertAdjacentElement('beforeend', canvas);
  canvas.setAttribute('aria-hidden', 'true');
  colors();
  lay();
  title.dataset.live = '';

  let seen = true;
  const timer = window.setInterval(() => { if (seen && !document.hidden && !calm() && !hand.over) change(performance.now()); }, HOLD_MS);
  const sight = new IntersectionObserver(([entry]) => { seen = entry!.isIntersecting; });
  sight.observe(title);
  const theme = new MutationObserver(() => { colors(); wake(performance.now() + 100); });
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  let wide = width;
  const resize = new ResizeObserver(() => {
    if (document.documentElement.clientWidth === wide) return;
    wide = document.documentElement.clientWidth;
    lay();
  });
  resize.observe(document.documentElement);
  window.addEventListener('pointermove', onMove, { passive: true });
  document.documentElement.addEventListener('pointerleave', onLeave);
  title.addEventListener('pointerdown', onPress);

  return () => {
    cancelAnimationFrame(frame);
    clearInterval(timer);
    for (const watcher of [sight, theme, resize]) watcher.disconnect();
    window.removeEventListener('pointermove', onMove);
    document.documentElement.removeEventListener('pointerleave', onLeave);
    title.removeEventListener('pointerdown', onPress);
    canvas.remove();
    delete title.dataset.live;
  };
}
