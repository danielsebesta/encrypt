import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync, inflateSync } from 'node:zlib';
import { canSniffStego, createStegoImage, extractStego, STEGO_SNIFF_BYTES } from '../src/lib/pngSteganography';

const random = (length: number) => {
  const out = new Uint8Array(length);
  for (let at = 0; at < length; at += 65536) crypto.getRandomValues(out.subarray(at, at + 65536));
  return out;
};

function chunks(png: Uint8Array): { type: string; body: Uint8Array }[] {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const out = [];
  for (let at = 8; at < png.length;) {
    const length = view.getUint32(at);
    out.push({ type: String.fromCharCode(...png.subarray(at + 4, at + 8)), body: png.subarray(at + 8, at + 8 + length) });
    at += 12 + length;
  }
  return out;
}

function rebuild(signature: Uint8Array, parts: { type: string; body: Uint8Array }[]): Uint8Array {
  return Buffer.concat([signature, ...parts.flatMap(({ type, body }) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    return [length, Buffer.from(type), Buffer.from(body), Buffer.alloc(4)];
  })]);
}

test('hidden data survives the round trip without a canvas', async () => {
  for (const length of [0, 1, 9381, 200_000]) {
    const data = random(length);
    const png = await createStegoImage(data);
    assert.deepEqual([...png.subarray(1, 4)], [...Buffer.from('PNG')]);
    assert.deepEqual(await extractStego(png), data);
  }
});

function header(width: number, height: number, depth = 8): Uint8Array {
  const body = Buffer.alloc(13);
  body.writeUInt32BE(width, 0);
  body.writeUInt32BE(height, 4);
  body.set([depth, 6, 0, 0, 0], 8);
  return body;
}

/** Stands in for the browser decoder and counts how far an image gets into it. */
async function withCanvas(width: number, height: number, run: () => Promise<void>) {
  const calls = { decoded: 0, read: 0, closed: 0 };
  const globals = globalThis as any;
  globals.createImageBitmap = async () => { calls.decoded++; return { width, height, close: () => { calls.closed++; } }; };
  globals.document = {
    createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData: () => { calls.read++; return { data: new Uint8ClampedArray(4) }; } }) }),
  };
  try { await run(); } finally { delete globals.createImageBitmap; delete globals.document; }
  return calls;
}

test('images larger than a carrier are refused before any decoder sees them', async () => {
  const signature = (await createStegoImage(new Uint8Array(1))).subarray(0, 8);
  const image = (parts: Uint8Array[]) => rebuild(signature, [
    ...parts.map((body) => ({ type: 'IHDR', body })),
    { type: 'IDAT', body: deflateSync(Buffer.alloc(1024)) },
    { type: 'IEND', body: new Uint8Array(0) },
  ]);
  const calls = await withCanvas(10, 10, async () => {
    for (const parts of [[header(8000, 8000)], [header(4097, 1)], [header(2049, 2048)], [header(8000, 8000, 16)], [header(10, 10), header(9000, 9000)]]) {
      assert.equal(await extractStego(image(parts)), null);
    }
    assert.equal(await extractStego(new Uint8Array(32 * 1024 * 1024 + 1)), null);
  });
  assert.deepEqual(calls, { decoded: 0, read: 0, closed: 0 });
});

test('the canvas fallback checks the decoded size before reading pixels', async () => {
  const big = await withCanvas(5000, 100, async () => { assert.equal(await extractStego(new Uint8Array(64)), null); });
  assert.deepEqual(big, { decoded: 1, read: 0, closed: 1 });
  const small = await withCanvas(1, 1, async () => { assert.equal(await extractStego(new Uint8Array(64)), null); });
  assert.deepEqual(small, { decoded: 1, read: 1, closed: 0 });
});

test('the largest share image still opens, and only small images are inspected unasked', async () => {
  const data = random(500 * 1024);
  const png = await createStegoImage(data);
  assert.deepEqual(await extractStego(png), data);
  const head = png.subarray(0, STEGO_SNIFF_BYTES);
  assert.equal(canSniffStego(head, png.length), true);
  assert.equal(canSniffStego(head, 8 * 1024 * 1024 + 1), false);
  assert.equal(canSniffStego(png.subarray(0, 8), png.length), false);
  const wide = rebuild(png.subarray(0, 8), [{ type: 'IHDR', body: header(2000, 1000) }]);
  assert.equal(canSniffStego(wide.subarray(0, STEGO_SNIFF_BYTES), wide.length), false);
  await assert.rejects(createStegoImage(new Uint8Array(2 * 1024 * 1024)), /too large/);
});

test('every PNG row filter and split image data decode to the same payload', async () => {
  const data = random(5000);
  const png = await createStegoImage(data);
  const parts = chunks(png);
  const header = parts.find((p) => p.type === 'IHDR')!.body;
  const size = Buffer.from(header).readUInt32BE(0);
  const row = size * 4;
  const raw = inflateSync(parts.find((p) => p.type === 'IDAT')!.body);
  const pixel = (x: number, y: number) => (x < 0 || y < 0 ? 0 : raw[y * (row + 1) + 1 + x]);
  const filtered = Buffer.from(raw);
  for (let y = 0; y < size; y++) {
    const filter = y % 5;
    filtered[y * (row + 1)] = filter;
    for (let x = 0; x < row; x++) {
      const left = pixel(x - 4, y);
      const up = pixel(x, y - 1);
      const corner = pixel(x - 4, y - 1);
      const p = left + up - corner;
      const nearest = Math.abs(p - left) <= Math.abs(p - up) && Math.abs(p - left) <= Math.abs(p - corner) ? left : Math.abs(p - up) <= Math.abs(p - corner) ? up : corner;
      const predicted = [0, left, up, (left + up) >> 1, nearest][filter];
      filtered[y * (row + 1) + 1 + x] = (pixel(x, y) - predicted) & 0xff;
    }
  }
  const compressed = deflateSync(filtered);
  const again = rebuild(png.subarray(0, 8), [
    { type: 'IHDR', body: header },
    { type: 'IDAT', body: compressed.subarray(0, 100) },
    { type: 'IDAT', body: compressed.subarray(100) },
    { type: 'IEND', body: new Uint8Array(0) },
  ]);
  assert.deepEqual(await extractStego(again), data);
});
