import { sealedLength, PASSWORD_ENVELOPE_OVERHEAD } from '../../lib/passwordEnvelope';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const CORNER_COLUMNS = 32;

export interface Picked {
  file: File;
  url: string;
  width: number;
  height: number;
}

/** The first pixels of a finished picture, large enough to be told apart one by one. */
export interface Corner {
  columns: number;
  rows: number;
  colours: Uint8ClampedArray;
  changed: boolean[];
}

export interface Changes {
  count: number;
  total: number;
  corner: Corner;
}

export interface Hidden {
  dataUrl: string;
  /** Without it the finished picture is compared with the one it was made from. */
  changes?: Changes;
}

export interface Result {
  name: string;
  file: File;
  url: string;
  source: Picked;
  changes?: Changes;
}

export interface PictureCodec {
  suffix: string;
  /** How many UTF-8 bytes of a message fit into a picture of this size. */
  room(width: number, height: number): number;
  /** The share of the picture a message of this many bytes takes, 1 when it is full. */
  used(bytes: number, width: number, height: number): number;
  hide(image: HTMLImageElement, message: string, password: string): Promise<Hidden>;
  reveal(image: HTMLImageElement, password: string): Promise<{ text: string; sealed: Uint8Array }>;
}

export class PictureProblem extends Error {
  constructor(readonly what: 'nothing' | 'damaged' | 'refused' | 'tooLong') {
    super(what);
  }
}

const HEADER_BYTES = 8;
const pixelBytes = (width: number, height: number) => Math.floor((width * height * 3) / 8);

/** Three bits in every pixel, minus the marker, the length and the envelope. */
export function pixelRoom(width: number, height: number): number {
  return Math.max(0, pixelBytes(width, height) - HEADER_BYTES - PASSWORD_ENVELOPE_OVERHEAD);
}

export function pixelUsed(bytes: number, width: number, height: number): number {
  if (!bytes) return 0;
  return ((HEADER_BYTES + sealedLength(bytes, pixelBytes(width, height) - HEADER_BYTES)) * 8) / (width * height * 3);
}

const byteLength = (char: string) => {
  const code = char.codePointAt(0)!;
  return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
};

/** The size of a message, and how many characters at its end no longer fit. */
export function measure(text: string, room: number): { bytes: number; extra: number } {
  let bytes = 0;
  let extra = 0;
  for (const char of text) {
    bytes += byteLength(char);
    if (bytes > room) extra++;
  }
  return { bytes, extra };
}

/** What writing the message did to the picture. `before` holds the pixels it went through, `after` all of them. */
export function compareChanges(before: Uint8ClampedArray, after: Uint8ClampedArray, width: number, height: number): Changes {
  const touched = before.length / 4;
  const differs = (pixel: number) => pixel < touched && [0, 1, 2, 3].some((channel) => before[pixel * 4 + channel] !== after[pixel * 4 + channel]);
  let count = 0;
  for (let pixel = 0; pixel < touched; pixel++) if (differs(pixel)) count++;

  const columns = Math.min(CORNER_COLUMNS, width);
  const rows = Math.max(1, Math.min(height, Math.round((columns * height) / width)));
  const colours = new Uint8ClampedArray(columns * rows * 4);
  const changed: boolean[] = [];
  for (let y = 0; y < rows; y++) {
    const from = y * width * 4;
    colours.set(after.subarray(from, from + columns * 4), y * columns * 4);
    for (let x = 0; x < columns; x++) changed.push(differs(y * width + x));
  }
  return { count, total: width * height, corner: { columns, rows, colours, changed } };
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image failed to load'));
    img.src = src;
  });
}

/** A canvas that is too large for the browser answers with an empty address instead of an error. */
export function pngFile(dataUrl: string, name: string): File {
  const prefix = 'data:image/png;base64,';
  if (!dataUrl.startsWith(prefix)) throw new Error('Canvas too large');
  const binary = atob(dataUrl.slice(prefix.length));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new File([bytes], name, { type: 'image/png' });
}

export function outName(file: File, suffix: string, index: number, total: number): string {
  const base = file.name.replace(/\.[^.]+$/, '') || 'picture';
  return total > 1 ? `${base}-${suffix}-${index + 1}.png` : `${base}-${suffix}.png`;
}

export function download(result: Pick<Result, 'url' | 'name'>) {
  const link = document.createElement('a');
  link.download = result.name;
  link.href = result.url;
  link.click();
}
