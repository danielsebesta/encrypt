/** A picture is SIDE columns of SIDE tones. One column lasts one frame. Changing any of these breaks the files people already have. */
export const SIDE = 512;
export const FRAME = 2048;
export const RATE = 44100;
const LOW_HZ = 300;
const HIGH_HZ = 14000;
const PICTURE_SAMPLES = (SIDE + 1) * FRAME;

/** What a residue louder than 16-bit rounding looks like, and how much of it has to stand exactly where this tool puts it. */
const AUDIBLE = 0.004;
const OURS = 0.6;

const binOf = (hz: number, rate: number) => Math.round((hz * FRAME) / rate);

function lineBins(rate: number): Int32Array {
  const low = binOf(LOW_HZ, rate);
  const span = binOf(HIGH_HZ, rate) - low;
  return Int32Array.from({ length: SIDE }, (_, y) => low + Math.round(((SIDE - 1 - y) * span) / SIDE));
}

/** The tone of each line of the picture, from the top. */
export const LINES = lineBins(RATE);

const COS = Float64Array.from({ length: FRAME / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / FRAME));
const SIN = Float64Array.from({ length: FRAME / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / FRAME));

export function fft(re: Float64Array, im: Float64Array) {
  for (let i = 1, j = 0; i < FRAME; i++) {
    let bit = FRAME >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const r = re[i]; re[i] = re[j]; re[j] = r;
      const m = im[i]; im[i] = im[j]; im[j] = m;
    }
  }
  for (let half = 1; half < FRAME; half <<= 1) {
    const step = FRAME / (half << 1);
    for (let start = 0; start < FRAME; start += half << 1) {
      for (let k = 0; k < half; k++) {
        const a = start + k;
        const b = a + half;
        const c = COS[k * step];
        const s = SIN[k * step];
        const r = c * re[b] - s * im[b];
        const m = c * im[b] + s * re[b];
        re[b] = re[a] - r;
        im[b] = im[a] - m;
        re[a] += r;
        im[a] += m;
      }
    }
  }
}

export interface Sound {
  rate: number;
  length: number;
  /** One sample of all channels together, -1 to 1. Silence past the end. */
  at(index: number): number;
}

function sampleReader(view: DataView, format: number, bits: number): ((at: number) => number) | null {
  if (format === 3 && bits === 32) return (at) => view.getFloat32(at, true);
  if (format === 3 && bits === 64) return (at) => view.getFloat64(at, true);
  if (format !== 1) return null;
  if (bits === 8) return (at) => (view.getUint8(at) - 128) / 128;
  if (bits === 16) return (at) => view.getInt16(at, true) / 32768;
  if (bits === 24) return (at) => ((view.getInt8(at + 2) << 16) | view.getUint16(at, true)) / 8388608;
  if (bits === 32) return (at) => view.getInt32(at, true) / 2147483648;
  return null;
}

/** Throws when the bytes are not a WAV with plain samples in it. The buffer may still be filling up. */
export function openWav(buffer: ArrayBuffer): Sound {
  const view = new DataView(buffer);
  const word = (at: number) => String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));
  if (buffer.byteLength < 44 || word(0) !== 'RIFF' || word(8) !== 'WAVE') throw new Error('Not a WAV');
  let read: ((at: number) => number) | null = null;
  let channels = 0;
  let rate = 0;
  let width = 0;
  for (let at = 12; at + 8 <= buffer.byteLength;) {
    const name = word(at);
    const size = view.getUint32(at + 4, true);
    at += 8;
    if (name === 'fmt ' && at + 16 <= buffer.byteLength) {
      const tag = view.getUint16(at, true);
      const bits = view.getUint16(at + 14, true);
      channels = view.getUint16(at + 2, true);
      rate = view.getUint32(at + 4, true);
      width = bits / 8;
      read = sampleReader(view, tag === 0xfffe && size >= 26 ? view.getUint16(at + 24, true) : tag, bits);
    } else if (name === 'data') {
      if (!read || !channels || !rate) break;
      const sample = read;
      const step = channels * width;
      const length = Math.floor(Math.min(size || Infinity, buffer.byteLength - at) / step);
      if (!length) break;
      const at0 = at;
      return {
        rate,
        length,
        at(index) {
          if (index >= length) return 0;
          let sum = 0;
          for (let c = 0; c < channels; c++) sum += sample(at0 + index * step + c * width);
          return sum / channels;
        },
      };
    }
    at += size + (size & 1);
  }
  throw new Error('No samples');
}

export function wavBlob(samples: Float32Array): Blob {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const word = (at: number, text: string) => { for (let i = 0; i < 4; i++) view.setUint8(at + i, text.charCodeAt(i)); };
  word(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  word(8, 'WAVE');
  word(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  word(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([view.buffer as ArrayBuffer], { type: 'audio/wav' });
}

const gains = (strength: number) => ({ music: 1 - strength * 0.7, picture: strength * 3 });

/** A picture on its way into a sound: grey values in, one column at a time, then the whole recording for any strength. */
export function soundPicture(grey: Uint8Array, music: Sound) {
  // Every tone starts a frame at its top, so the loudest sample of a column is its first one.
  let peak = 0;
  for (let x = 0; x < SIDE; x++) {
    let sum = 0;
    for (let y = 0; y < SIDE; y++) sum += grey[y * SIDE + x];
    peak = Math.max(peak, (2 * sum) / 255 / FRAME);
  }
  const unit = peak ? 1 / (255 * peak) : 0;
  const tones = new Float32Array(SIDE * FRAME);
  const musicRe = new Float32Array(SIDE * SIDE);
  const musicIm = new Float32Array(SIDE * SIDE);
  const re = new Float64Array(FRAME);
  const im = new Float64Array(FRAME);

  return {
    /** Turns one column into sound and listens to the music under it. */
    make(x: number) {
      re.fill(0);
      im.fill(0);
      for (let y = 0; y < SIDE; y++) {
        const value = grey[y * SIDE + x] * unit;
        re[LINES[y]] = value;
        re[FRAME - LINES[y]] = value;
      }
      fft(re, im);
      for (let i = 0; i < FRAME; i++) {
        tones[x * FRAME + i] = re[i] / FRAME;
        re[i] = music.at(x * FRAME + i);
      }
      im.fill(0);
      fft(re, im);
      for (let y = 0; y < SIDE; y++) {
        musicRe[x * SIDE + y] = re[LINES[y]];
        musicIm[x * SIDE + y] = im[LINES[y]];
      }
    },
    /** How loud each tone of a finished column is in the mix, from the top. */
    hear(x: number, strength: number, out: Float32Array) {
      const gain = gains(strength);
      for (let y = 0; y < SIDE; y++) {
        const r = gain.music * musicRe[x * SIDE + y] + gain.picture * grey[y * SIDE + x] * unit;
        const i = gain.music * musicIm[x * SIDE + y];
        out[y] = Math.sqrt(r * r + i * i);
      }
    },
    /** The loudness a drawing of the mix shows as full: the brightest point of the picture, with room for the music. */
    full: (strength: number) => gains(strength).picture * 255 * unit + 3 * gains(strength).music,
    mix(strength: number): Float32Array {
      const gain = gains(strength);
      const out = new Float32Array(Math.max(music.length, PICTURE_SAMPLES));
      let loudest = 1;
      for (let i = 0; i < out.length; i++) {
        out[i] = music.at(i) * gain.music + (i < tones.length ? tones[i] * gain.picture : 0);
        loudest = Math.max(loudest, Math.abs(out[i]));
      }
      if (loudest > 1) for (let i = 0; i < out.length; i++) out[i] /= loudest;
      return out;
    },
  };
}

/** How loud the known music is in a recording, measured where the picture is already over. */
function musicGain(sound: Sound, music: Sound): number {
  const end = Math.min(sound.length, music.length);
  let both = 0;
  let alone = 0;
  for (let i = end - PICTURE_SAMPLES > 2 * FRAME ? PICTURE_SAMPLES : 0; i < end; i++) {
    const m = music.at(i);
    both += sound.at(i) * m;
    alone += m * m;
  }
  return alone ? both / alone : 0;
}

export interface Found {
  /** `picture`: drawn by this tool. `other`: some other sound. `nothing`: silence, or the music alone. */
  kind: 'picture' | 'other' | 'nothing';
  grey: Uint8Array;
}

/** Takes the music out of a recording and reads what is left, column by column. `step` runs after each one. */
export async function readPicture(sound: Sound, music: Sound, step: (column: number) => void | Promise<void> = () => {}): Promise<Found> {
  const gain = sound.rate === music.rate ? musicGain(sound, music) : 0;
  const re = new Float64Array(FRAME);
  const im = new Float64Array(FRAME);
  const levels = new Float32Array(SIDE * SIDE);
  let left = 0;
  let upright = 0;
  let total = 0;
  let brightest = 0;
  for (let x = 0; x < SIDE; x++) {
    for (let i = 0; i < FRAME; i++) {
      const at = x * FRAME + i;
      re[i] = sound.at(at) - gain * music.at(at);
      left = Math.max(left, Math.abs(re[i]));
    }
    im.fill(0);
    fft(re, im);
    for (let y = 0; y < SIDE; y++) {
      const r = re[LINES[y]];
      upright += r;
      total += Math.hypot(r, im[LINES[y]]);
      levels[y * SIDE + x] = r;
      brightest = Math.max(brightest, r);
    }
    await step(x);
  }
  const grey = new Uint8Array(SIDE * SIDE);
  if (left < AUDIBLE) return { kind: 'nothing', grey };
  if (sound.rate !== RATE || upright < OURS * total) return { kind: 'other', grey };
  for (let i = 0; i < grey.length; i++) grey[i] = Math.max(0, Math.round((levels[i] / brightest) * 255));
  return { kind: 'picture', grey };
}

/** The columns of a recording: frame by frame where the picture stands, or the whole of any other sound, however long it is. */
export function soundColumns(sound: Sound, framed: boolean) {
  const bins = lineBins(sound.rate).map((bin) => Math.min(bin, FRAME / 2 - 1));
  const hop = framed ? FRAME : Math.max(0, sound.length - FRAME) / (SIDE - 1);
  const re = new Float64Array(FRAME);
  const im = new Float64Array(FRAME);
  return (x: number, out: Float32Array) => {
    const start = Math.round(x * hop);
    for (let i = 0; i < FRAME; i++) re[i] = sound.at(start + i) * (framed ? 1 : 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FRAME));
    im.fill(0);
    fft(re, im);
    for (let y = 0; y < SIDE; y++) out[y] = Math.hypot(re[bins[y]], im[bins[y]]);
  };
}

export interface Box { x: number; y: number; width: number; height: number }

/** Loudness to ink, 0 to 255. The square root lifts the quiet parts the way an ear does. */
export function ink(level: number, full: number): number {
  return full > 0 ? Math.min(255, Math.round(255 * Math.sqrt(level / full))) : 0;
}

/** The loudness that only a few points of a drawing go over. */
export function fullLevel(levels: Float32Array): number {
  const sample = levels.filter((_, i) => i % 7 === 0).sort();
  return sample[Math.floor(sample.length * 0.985)] || 0;
}

/** Where a picture of this shape stands in the square. */
export function fitBox(width: number, height: number): Box {
  const scale = SIDE / Math.max(width, height);
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  return { x: Math.floor((SIDE - w) / 2), y: Math.floor((SIDE - h) / 2), width: w, height: h };
}

/** The picture without the two black bars `fitBox` left beside it. Any other darkness belongs to the picture. */
export function pictureBox(grey: Uint8Array): Box {
  const whole = { x: 0, y: 0, width: SIDE, height: SIDE };
  let left = SIDE, right = -1, top = SIDE, bottom = -1;
  for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) {
    if (grey[y * SIDE + x] < 5) continue;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  if (right < 0) return whole;
  const width = right - left + 1;
  const height = bottom - top + 1;
  const even = (before: number, after: number) => Math.abs(before - after) <= 1;
  if (height === SIDE && width < SIDE && even(left, SIDE - 1 - right)) return { ...whole, x: left, width };
  if (width === SIDE && height < SIDE && even(top, SIDE - 1 - bottom)) return { ...whole, y: top, height };
  return whole;
}
