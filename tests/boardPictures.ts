const b64 = (bytes: Buffer, total: number) => Buffer.concat([bytes, Buffer.alloc(Math.max(0, total - bytes.length))]).toString('base64');

/** Header-only pictures: enough for the size to be read, padded to `total` bytes. */
export function webpPicture(width: number, height: number, total = 60): string {
  const head = Buffer.alloc(30);
  head.write('RIFF', 0);
  head.writeUInt32LE(total - 8, 4);
  head.write('WEBPVP8X', 8);
  head.writeUInt32LE(10, 16);
  head.writeUIntLE(width - 1, 24, 3);
  head.writeUIntLE(height - 1, 27, 3);
  return b64(head, total);
}

export function pngPicture(width: number, height: number, total = 60): string {
  const head = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).copy(head);
  head.write('IHDR', 12);
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return b64(head, total);
}

export function jpegPicture(width: number, height: number, total = 60): string {
  const app = [0xff, 0xe0, 0, 16, ...Array(14).fill(0)];
  const comment = [0xff, 0xfe, 0, 4, 0xff, 0xc0];
  const frame = [0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255];
  return b64(Buffer.from([0xff, 0xd8, ...app, ...comment, ...frame]), total);
}
