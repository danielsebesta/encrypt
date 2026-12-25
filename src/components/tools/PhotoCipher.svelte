<script lang="ts">
  import { sealPassword, openPassword, sealedCompactLength, stripFixedHeader, restoreFixedHeader } from '../../lib/passwordEnvelope';
  import PictureGuide from './PictureGuide.svelte';
  import { PictureProblem, type Hidden, type PictureCodec } from './pictureGuide';

  let { dict, otherHref }: { dict: Record<string, string>; otherHref: string } = $props();

  const BLOCK = 8;
  const DELTA = 24;
  const REP = 7;
  const MAGIC = 'PCP2';
  const COMPACT_MAGIC = 'PCP3';
  const PUBLIC_SEED = 0x50435032;
  const HEADER_SIZE = 8;
  const FIXED_HEADER = 12;
  const CIPHER_OVERHEAD = 16;
  const MIN_DIM = 800;
  const MAX_DIM = 2048;

  function xorshift32(seed: number) {
    let s = seed || 1;
    return () => { s ^= s << 13; s ^= s >> 17; s ^= s << 5; return s >>> 0; };
  }

  function shuffledOrder(count: number, seed: number): number[] {
    const arr = Array.from({ length: count }, (_, i) => i);
    const rng = xorshift32(seed);
    for (let i = arr.length - 1; i > 0; i--) {
      const j = rng() % (i + 1);
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function blockLuminance(d: Uint8ClampedArray, bx: number, by: number, w: number): number {
    let sum = 0;
    for (let dy = 0; dy < BLOCK; dy++)
      for (let dx = 0; dx < BLOCK; dx++) {
        const i = ((by * BLOCK + dy) * w + bx * BLOCK + dx) * 4;
        sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      }
    return sum / (BLOCK * BLOCK);
  }

  function qimEmbed(d: Uint8ClampedArray, bx: number, by: number, w: number, bit: number) {
    const L = blockLuminance(d, bx, by, w);
    let q = Math.round(L / DELTA);
    if ((q & 1) !== bit) {
      const up = q + 1, dn = q - 1;
      q = Math.abs(up * DELTA - L) <= Math.abs(dn * DELTA - L) ? up : dn;
    }
    const adj = q * DELTA - L;
    for (let dy = 0; dy < BLOCK; dy++)
      for (let dx = 0; dx < BLOCK; dx++) {
        const i = ((by * BLOCK + dy) * w + bx * BLOCK + dx) * 4;
        d[i]     = Math.max(0, Math.min(255, Math.round(d[i] + adj)));
        d[i + 1] = Math.max(0, Math.min(255, Math.round(d[i + 1] + adj)));
        d[i + 2] = Math.max(0, Math.min(255, Math.round(d[i + 2] + adj)));
      }
  }

  function qimExtract(d: Uint8ClampedArray, bx: number, by: number, w: number): number {
    return Math.round(blockLuminance(d, bx, by, w) / DELTA) & 1;
  }

  function bytesToBits(bytes: Uint8Array): number[] {
    const bits: number[] = [];
    for (const b of bytes) for (let i = 7; i >= 0; i--) bits.push((b >> i) & 1);
    return bits;
  }

  function bitsToBytes(bits: number[]): Uint8Array {
    const out = new Uint8Array(Math.ceil(bits.length / 8));
    for (let i = 0; i < bits.length; i++) out[i >> 3] |= (bits[i] & 1) << (7 - (i & 7));
    return out;
  }

  function cipherCapacity(blocks: number): number {
    return Math.floor(blocks / (8 * REP)) - HEADER_SIZE;
  }

  function maxChars(w: number, h: number): number {
    return Math.max(0, cipherCapacity(Math.floor(w / BLOCK) * Math.floor(h / BLOCK)) - CIPHER_OVERHEAD);
  }

  /** The size a photo is scaled to before anything is written into it. */
  function carrierSize(w: number, h: number): { w: number; h: number } {
    if (w < MIN_DIM || h < MIN_DIM) {
      const scale = Math.max(MIN_DIM / w, MIN_DIM / h);
      w = Math.round(w * scale);
      h = Math.round(h * scale);
    }
    if (w > MAX_DIM || h > MAX_DIM) {
      const scale = Math.min(MAX_DIM / w, MAX_DIM / h);
      w = Math.round(w * scale);
      h = Math.round(h * scale);
    }
    return { w, h };
  }

  function normalizeToCanvas(img: HTMLImageElement, forEncode: boolean): HTMLCanvasElement {
    let w = img.naturalWidth || img.width;
    let h = img.naturalHeight || img.height;
    if (forEncode) ({ w, h } = carrierSize(w, h));
    // Nothing we make is larger than this, so nothing can be hidden in it.
    if (!forEncode && (w > MAX_DIM || h > MAX_DIM)) throw new PictureProblem('nothing');
    w = Math.floor(w / BLOCK) * BLOCK;
    h = Math.floor(h / BLOCK) * BLOCK;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return c;
  }

  async function hide(img: HTMLImageElement, message: string, password: string): Promise<Hidden> {
    const norm = normalizeToCanvas(img, true);
    const ctx = norm.getContext('2d')!;
    const imageData = ctx.getImageData(0, 0, norm.width, norm.height);
    const px = imageData.data;
    const bx = norm.width / BLOCK;
    const by = norm.height / BLOCK;
    const total = bx * by;

    const cipher = await sealPassword(new TextEncoder().encode(message), password, { compact: true });
    const encoded = stripFixedHeader(cipher, true);
    const magic = new TextEncoder().encode(COMPACT_MAGIC);
    const len = encoded.length;
    const payload = new Uint8Array(HEADER_SIZE + len);
    payload.set(magic, 0);
    payload[4] = (len >> 24) & 0xff;
    payload[5] = (len >> 16) & 0xff;
    payload[6] = (len >> 8) & 0xff;
    payload[7] = len & 0xff;
    payload.set(encoded, HEADER_SIZE);

    const bits = bytesToBits(payload);
    const expanded: number[] = [];
    for (const b of bits) for (let r = 0; r < REP; r++) expanded.push(b);

    if (expanded.length > total) throw new PictureProblem('tooLong');

    const order = shuffledOrder(total, PUBLIC_SEED);
    await new Promise(r => setTimeout(r, 0));
    for (let i = 0; i < expanded.length; i++) {
      const idx = order[i];
      qimEmbed(px, idx % bx, Math.floor(idx / bx), norm.width, expanded[i]);
    }

    ctx.putImageData(imageData, 0, 0);
    return { dataUrl: norm.toDataURL('image/png') };
  }

  async function reveal(img: HTMLImageElement, password: string) {
    const norm = normalizeToCanvas(img, false);
    const ctx = norm.getContext('2d')!;
    const imageData = ctx.getImageData(0, 0, norm.width, norm.height);
    const px = imageData.data;
    const bxCount = norm.width / BLOCK;
    const byCount = norm.height / BLOCK;
    const total = bxCount * byCount;

    if (total < HEADER_SIZE * 8 * REP) {
      throw new PictureProblem('nothing');
    }

    const order = shuffledOrder(total, PUBLIC_SEED);
    const data: number[] = [];
    for (let i = 0; i < Math.floor(total / REP); i++) {
      let ones = 0;
      for (let r = 0; r < REP; r++) {
        const idx = order[i * REP + r];
        ones += qimExtract(px, idx % bxCount, Math.floor(idx / bxCount), norm.width);
      }
      data.push(ones > REP / 2 ? 1 : 0);
    }
    const prefix = new TextDecoder().decode(bitsToBytes(data.slice(0, 32)));
    if (prefix !== MAGIC && prefix !== COMPACT_MAGIC) {
      throw new PictureProblem('nothing');
    }

    const lenBytes = bitsToBytes(data.slice(32, 64));
    const payloadLen = (lenBytes[0] << 24) | (lenBytes[1] << 16) | (lenBytes[2] << 8) | lenBytes[3];
    if (payloadLen <= 0 || 64 + payloadLen * 8 > data.length) {
      throw new PictureProblem('damaged');
    }

    const cipherBytes = bitsToBytes(data.slice(64, 64 + payloadLen * 8));
    const sealed = prefix === COMPACT_MAGIC ? restoreFixedHeader(cipherBytes, true) : cipherBytes;
    try {
      return { text: new TextDecoder().decode(await openPassword(sealed, password)), sealed: cipherBytes };
    } catch {
      throw new PictureProblem('refused');
    }
  }

  const blocks = (width: number, height: number) => {
    const { w, h } = carrierSize(width, height);
    return Math.floor(w / BLOCK) * Math.floor(h / BLOCK);
  };

  const codec: PictureCodec = {
    suffix: 'cipher',
    room: (width, height) => {
      const { w, h } = carrierSize(width, height);
      return maxChars(w, h);
    },
    used: (bytes, width, height) => (bytes ? ((HEADER_SIZE + sealedCompactLength(bytes) - FIXED_HEADER) * 8 * REP) / blocks(width, height) : 0),
    hide,
    reveal,
  };
</script>

<PictureGuide {dict} prefix="tools.photoCipher" {codec} {otherHref} />
