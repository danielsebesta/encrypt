export interface Ink {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  lineHeight: number;
}

/** The text of an element drawn into a canvas exactly where it stands on the page, line by line. */
export function textInk(el: HTMLElement, colour: string): Ink | null {
  const node = el.firstChild;
  const box = el.getBoundingClientRect();
  const canvas = document.createElement('canvas');
  const scale = Math.max(1, window.devicePixelRatio || 1);
  canvas.width = Math.round(box.width * scale);
  canvas.height = Math.round(box.height * scale);
  const context = canvas.getContext('2d');
  if (!(node instanceof Text) || !context || !canvas.width || !canvas.height) return null;
  const style = getComputedStyle(el);
  context.scale(scale, scale);
  context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  context.fillStyle = colour;
  const range = document.createRange();
  for (const word of node.data.matchAll(/\S+/g)) {
    range.setStart(node, word.index);
    range.setEnd(node, word.index + word[0].length);
    const place = range.getBoundingClientRect();
    const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = context.measureText(word[0]);
    context.fillText(word[0], place.left - box.left, place.top - box.top + (place.height - up - down) / 2 + up);
  }
  return { canvas, width: box.width, height: box.height, lineHeight: parseFloat(style.lineHeight) || 20 };
}

/** The same ink on a coarse grid, `cell` CSS pixels wide. */
export function drawPixels(target: HTMLCanvasElement, ink: Ink, cell: number) {
  target.width = Math.max(1, Math.round(ink.width / cell));
  target.height = Math.max(1, Math.round(ink.height / cell));
  target.getContext('2d')?.drawImage(ink.canvas, 0, 0, target.width, target.height);
}

const BAR = 4;

/** How much ink stands in each 4 px column of each line, from 0 to 1: the line as a sound. */
export function inkLevels(ink: Ink): number[][] {
  const { width, height } = ink.canvas;
  const data = ink.canvas.getContext('2d')?.getImageData(0, 0, width, height).data;
  if (!data) return [];
  const scale = width / ink.width;
  const lines = Array.from({ length: Math.round(ink.height / ink.lineHeight) }, () => new Array<number>(Math.floor(ink.width / BAR)).fill(0));
  for (let y = 0; y < height; y++) {
    const line = lines[Math.floor(y / scale / ink.lineHeight)];
    if (!line) continue;
    for (let x = 0; x < width; x++) {
      const column = Math.floor(x / scale / BAR);
      if (column < line.length) line[column] += data[(y * width + x) * 4 + 3];
    }
  }
  const loudest = Math.max(1, ...lines.flat());
  return lines.map((line) => line.map((sum) => sum / loudest));
}

export function drawBars(target: HTMLCanvasElement, ink: Ink, levels: number[][], progress: number, colour: string) {
  const { width, height } = ink.canvas;
  if (target.width !== width) target.width = width;
  if (target.height !== height) target.height = height;
  const context = target.getContext('2d');
  if (!context) return;
  const scale = width / ink.width;
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.clearRect(0, 0, ink.width, ink.height);
  context.fillStyle = colour;
  levels.forEach((line, row) => line.forEach((level, column) => {
    if (!level) return;
    const grown = Math.min(1, Math.max(0, progress * 2 - column / line.length));
    const tall = Math.max(2, level * (ink.lineHeight - 4)) * grown;
    if (tall > 0) context.fillRect(column * BAR + 1, (row + 0.5) * ink.lineHeight - tall / 2, 2, tall);
  }));
}
