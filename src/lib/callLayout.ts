export type Rect = { x: number; y: number; w: number; h: number };

export type StageShape = {
  w: number;
  h: number;
  count: number;
  /** The tile that gets the stage, or null when everyone gets the same. */
  main: number | null;
  /** The largest tile of an even grid, in pixels. */
  max: number;
  /** Size of the tiles beside the main one. */
  side: number;
  /** The one small tile may lie over the picture. A shared screen has text in every corner, so there it may not. */
  over: boolean;
};

export const RATIO = 1.6;
const GAP = 8;
const INSET = 12;
const SIDE_MIN = 32;
const SCREEN = 16 / 9;

const fitted = (w: number, h: number) => Math.min(w, h * SCREEN);

function even({ w, h, count, max }: StageShape): Rect[] {
  let cols = 1;
  let tile = 0;
  for (let n = 1; n <= count; n++) {
    const rows = Math.ceil(count / n);
    const size = Math.min((w - (n - 1) * GAP) / n, ((h - (rows - 1) * GAP) / rows) * RATIO);
    if (size > tile) [tile, cols] = [size, n];
  }
  const tw = Math.floor(Math.min(tile, max));
  const th = Math.floor(tw / RATIO);
  const rows = Math.ceil(count / cols);
  const top = (h - rows * th - (rows - 1) * GAP) / 2;
  return Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / cols);
    const inRow = Math.min(cols, count - row * cols);
    const left = (w - inRow * tw - (inRow - 1) * GAP) / 2;
    return { x: Math.round(left + (i % cols) * (tw + GAP)), y: Math.round(top + row * (th + GAP)), w: tw, h: th };
  });
}

/** Where every tile of a call stands. The order of the tiles never changes, so nothing is mounted again and no sound stops. */
export function callLayout(shape: StageShape): Rect[] {
  const { w, h, count, main, side, over } = shape;
  if (w <= 0 || h <= 0 || count <= 0) return [];
  if (main === null) return even(shape);
  const others = count - 1;
  let stage: Rect = { x: 0, y: 0, w, h };
  let small: Rect[] = [];
  if (others === 1 && over) {
    const sh = Math.round(side / RATIO);
    small = [{ x: w - side - INSET, y: h - sh - INSET, w: side, h: sh }];
  } else if (others) {
    let sw = side;
    let cols = 1;
    for (; ; sw -= 4) {
      cols = Math.max(1, Math.floor((w + GAP) / (sw + GAP)));
      const strip = Math.ceil(others / cols) * (Math.round(sw / RATIO) + GAP);
      if (strip <= h * 0.4 || sw - 4 < SIDE_MIN) break;
    }
    const sh = Math.round(sw / RATIO);
    const rows = Math.ceil(others / cols);
    const below = h - rows * (sh + GAP);
    const beside = w - side - GAP;
    const columnH = Math.round(side / RATIO);
    const column = others * (columnH + GAP) - GAP;
    if (column <= h && fitted(beside, h) > fitted(w, below)) {
      stage = { x: 0, y: 0, w: beside, h };
      small = Array.from({ length: others }, (_, i) => ({ x: beside + GAP, y: h - column + i * (columnH + GAP), w: side, h: columnH }));
    } else {
      stage = { x: 0, y: 0, w, h: Math.max(0, below) };
      small = Array.from({ length: others }, (_, i) => {
        const row = Math.floor(i / cols);
        const inRow = Math.min(cols, others - row * cols);
        return { x: w - (inRow - (i % cols)) * (sw + GAP) + GAP, y: below + GAP + row * (sh + GAP), w: sw, h: sh };
      });
    }
  }
  small.splice(main, 0, stage);
  return small;
}
