<script lang="ts">
  import { encrypt, decrypt } from '../../lib/aesGcm';
  import PictureGuide from './PictureGuide.svelte';
  import { PictureProblem, compareChanges, pixelRoom, pixelUsed, type Hidden, type PictureCodec } from './pictureGuide';

  let { dict, otherHref }: { dict: Record<string, string>; otherHref: string } = $props();

  const MAGIC = 'ECMD';

  function pixelsOf(img: HTMLImageElement) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('ctx');
    canvas.width = img.width;
    canvas.height = img.height;
    ctx.drawImage(img, 0, 0);
    return { canvas, ctx, imageData: ctx.getImageData(0, 0, canvas.width, canvas.height) };
  }

  async function hide(img: HTMLImageElement, message: string, password: string): Promise<Hidden> {
    const { canvas, ctx, imageData } = pixelsOf(img);
    const data = imageData.data;
    const msgBytes = await encrypt(message, password, Math.floor(data.length * 0.75 / 8) - 8);
    const magicBytes = new TextEncoder().encode(MAGIC);
    const length = msgBytes.length;
    const totalRequiredBits = (magicBytes.length + 4 + msgBytes.length) * 8;
    if (totalRequiredBits > data.length * 0.75) throw new PictureProblem('tooLong');
    const fullData = new Uint8Array(magicBytes.length + 4 + msgBytes.length);
    fullData.set(magicBytes, 0);
    fullData[4] = (length >> 24) & 0xff;
    fullData[5] = (length >> 16) & 0xff;
    fullData[6] = (length >> 8) & 0xff;
    fullData[7] = length & 0xff;
    fullData.set(msgBytes, 8);
    const before = data.slice(0, Math.ceil(totalRequiredBits / 3) * 4);
    let bitIdx = 0;
    for (let i = 0; i < fullData.length; i++) {
      for (let bit = 7; bit >= 0; bit--) {
        const pixelIdx = Math.floor(bitIdx / 3);
        const channelIdx = bitIdx % 3;
        const byteIdx = pixelIdx * 4 + channelIdx;
        const bitVal = (fullData[i] >> bit) & 1;
        data[byteIdx] = (data[byteIdx] & 0xfe) | bitVal;
        data[pixelIdx * 4 + 3] = 255;
        bitIdx++;
      }
    }
    ctx.putImageData(imageData, 0, 0);
    return { dataUrl: canvas.toDataURL('image/png'), changes: compareChanges(before, data, canvas.width, canvas.height) };
  }

  async function reveal(img: HTMLImageElement, password: string) {
    const { data } = pixelsOf(img).imageData;
    let bitIdx = 0;
    function readBits(count: number): Uint8Array {
      const bytes = new Uint8Array(Math.ceil(count / 8));
      for (let i = 0; i < count; i++) {
        const pixelIdx = Math.floor(bitIdx / 3);
        const channelIdx = bitIdx % 3;
        const byteIdx = pixelIdx * 4 + channelIdx;
        const bitVal = data[byteIdx] & 1;
        const bytePos = Math.floor(i / 8);
        const bitPos = 7 - (i % 8);
        bytes[bytePos] |= (bitVal << bitPos);
        bitIdx++;
      }
      return bytes;
    }
    if (new TextDecoder().decode(readBits(32)) !== MAGIC) throw new PictureProblem('nothing');
    const lengthBytes = readBits(32);
    const lengthHeader = (lengthBytes[0] << 24) | (lengthBytes[1] << 16) | (lengthBytes[2] << 8) | lengthBytes[3];
    if (lengthHeader <= 0 || lengthHeader > (data.length / 8)) throw new PictureProblem('damaged');
    const sealed = readBits(lengthHeader * 8);
    try {
      return { text: await decrypt(sealed, password), sealed };
    } catch {
      throw new PictureProblem('refused');
    }
  }

  const codec: PictureCodec = { suffix: 'secret', room: pixelRoom, used: pixelUsed, hide, reveal };
</script>

<PictureGuide {dict} prefix="tools.steganography" {codec} {otherHref} />
