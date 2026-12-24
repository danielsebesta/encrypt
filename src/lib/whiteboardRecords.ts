import { COLOR_IDS, SIZE_IDS, DASH_IDS, FILL_IDS, GEO_IDS, FONTS } from '@quickdrawjs/core';
import type { ShapeRecord, ScribbleStroke } from '@quickdrawjs/core';
import { parseNickname } from './alias';
import { validSignatureFields } from './roomSignature';
import { b64ToBytes } from './whiteboardCrypto';

export const SHAPE_TYPES = ['draw', 'highlight', 'geo', 'arrow', 'line', 'text', 'note', 'image'] as const;

const MAX_COORD = 1e7;
const MAX_TEXT = 20000;
const MAX_PTS = 90000;
const ID_RE = /^[A-Za-z0-9:_-]{1,64}$/;

export const validBoardId = (id: string) => ID_RE.test(id);

const REQUIRED: Record<string, string[]> = {
  draw: ['pts', 'color', 'size'],
  highlight: ['pts', 'color', 'size'],
  geo: ['geo', 'w', 'h', 'color', 'size', 'dash', 'fill'],
  arrow: ['dx', 'dy', 'color', 'size', 'dash'],
  line: ['dx', 'dy', 'color', 'size', 'dash'],
  text: ['text', 'color', 'size'],
  note: ['text', 'color', 'size'],
  image: ['w', 'h', 'assetId'],
};

const finite = (n: unknown, max = MAX_COORD): n is number => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= max;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

type Check = (value: unknown) => boolean;

const oneOf = (ids: readonly string[]): Check => (v) => typeof v === 'string' && ids.includes(v);
const positive: Check = (v) => finite(v) && v > 0;
const coordinate: Check = (v) => finite(v);
const flag: Check = (v) => typeof v === 'boolean';
const text: Check = (v) => typeof v === 'string' && v.length <= MAX_TEXT;
const points: Check = (v) => Array.isArray(v) && v.length >= 3 && v.length <= MAX_PTS && v.length % 3 === 0 && v.every((n) => finite(n));

const color = oneOf(COLOR_IDS);
const size = oneOf(SIZE_IDS);
const dash = oneOf(DASH_IDS);
const font = oneOf(Object.keys(FONTS));
const line = { dx: coordinate, dy: coordinate, bend: coordinate, color, size, dash };

// Every prop the editor writes. Bounds, zoom to fit and export run over all shapes, so one wrong type there breaks the whole board.
const PROPS: Record<ShapeRecord['type'], Record<string, Check>> = {
  draw: { pts: points, color, size, dash, done: flag, isPen: flag },
  highlight: { pts: points, color, size, done: flag, isPen: flag },
  geo: {
    geo: oneOf(GEO_IDS), w: positive, h: positive, color, size, dash, fill: oneOf(FILL_IDS), font,
    label: text, labelSize: size, labelScale: positive,
  },
  arrow: line,
  line,
  text: {
    text, color, size, font, scale: positive, autosize: flag,
    w: (v) => finite(v) && v >= 0, align: oneOf(['start', 'middle', 'end']),
  },
  note: { text, color, size, font, scale: positive },
  image: { w: positive, h: positive, assetId: (v) => typeof v === 'string' && ID_RE.test(v) },
};

export function validShapeRecord(rec: unknown, key: string): rec is ShapeRecord {
  if (!isPlainObject(rec) || rec.id !== key || typeof key !== 'string' || !ID_RE.test(key)) return false;
  if (rec.typeName !== 'shape' || !SHAPE_TYPES.includes(rec.type as any)) return false;
  if (!finite(rec.x) || !finite(rec.y) || !finite(rec.z) || !finite(rec.rot, 100)) return false;
  const props = rec.props;
  if (!isPlainObject(props)) return false;
  const checks = PROPS[rec.type as ShapeRecord['type']];
  for (const [k, v] of Object.entries(props)) if (!Object.hasOwn(checks, k) || !checks[k](v)) return false;
  return REQUIRED[rec.type as string].every((k) => Object.hasOwn(props, k));
}

export const IMAGE_MAX_EDGE = 1600;
export const IMAGE_TARGET_BYTES = 400 * 1024;
export const BOARD_ASSET_BYTES = 12 * 1024 * 1024;
const IMAGE_MAX_BYTES = 512 * 1024;
const IMAGE_MAGIC: Record<string, string> = { 'image/webp': 'UklGR', 'image/jpeg': '/9j/', 'image/png': 'iVBORw0KGgo' };
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export type BoardAsset = { mime: string; width: number; height: number; data: string };

export function assetBytes(data: string): number {
  return Math.floor(data.length * 3 / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
}

const IMAGE_HEAD_CHARS = 65536;

/** The size a browser decodes the picture at, read from its header. Null when the header is not a plain one. */
function encodedSize(mime: string, data: string): [number, number] | null {
  const bytes = b64ToBytes(data.slice(0, IMAGE_HEAD_CHARS));
  if (bytes.length < 30) return null;
  const view = new DataView(bytes.buffer);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (mime === 'image/png') return tag(12) === 'IHDR' ? [view.getUint32(16), view.getUint32(20)] : null;
  if (mime === 'image/webp') {
    if (tag(8) !== 'WEBP') return null;
    const uint24 = (at: number) => view.getUint16(at, true) | (bytes[at + 2] << 16);
    switch (tag(12)) {
      case 'VP8X': return [uint24(24) + 1, uint24(27) + 1];
      case 'VP8 ': return [view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff];
      case 'VP8L': {
        const bits = view.getUint32(21, true);
        return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
      }
      default: return null;
    }
  }
  for (let at = 2; at + 9 <= bytes.length;) {
    const marker = bytes[at + 1];
    if (bytes[at] !== 0xff) return null;
    if (marker >= 0xc0 && marker <= 0xc2) return [view.getUint16(at + 7), view.getUint16(at + 5)];
    // Application data, comments and tables may come before the frame header; anything else there is refused.
    if (!(marker >= 0xe0 && marker <= 0xef) && ![0xc4, 0xdb, 0xdd, 0xfe].includes(marker)) return null;
    const length = view.getUint16(at + 2);
    if (length < 2) return null;
    at += 2 + length;
  }
  return null;
}

export function validAssetRecord(value: unknown, key: string): value is BoardAsset {
  if (!isPlainObject(value) || typeof key !== 'string' || !ID_RE.test(key)) return false;
  if (Object.keys(value).some((k) => !['mime', 'width', 'height', 'data'].includes(k))) return false;
  const { mime, width, height, data } = value;
  if (typeof mime !== 'string' || !Object.hasOwn(IMAGE_MAGIC, mime)) return false;
  for (const n of [width, height]) if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > IMAGE_MAX_EDGE) return false;
  if (typeof data !== 'string' || data.length % 4 || assetBytes(data) > IMAGE_MAX_BYTES || !data.startsWith(IMAGE_MAGIC[mime]) || !B64_RE.test(data)) return false;
  const encoded = encodedSize(mime, data);
  return !!encoded && encoded[0] === width && encoded[1] === height;
}

const MAX_SCRIBBLES = 4;
const MAX_SCRIBBLE_POINTS = 80;

export function sanitizeScribbles(list: unknown): ScribbleStroke[] {
  if (!Array.isArray(list)) return [];
  const out: ScribbleStroke[] = [];
  for (const s of list.slice(-MAX_SCRIBBLES)) {
    if (!isPlainObject(s) || !Array.isArray(s.points)) continue;
    const points: { x: number; y: number }[] = [];
    for (const p of s.points.slice(-MAX_SCRIBBLE_POINTS)) {
      if (isPlainObject(p) && finite(p.x) && finite(p.y)) points.push({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 });
    }
    if (!points.length) continue;
    const opacity = finite(s.opacity, 1) ? Math.max(0, s.opacity) : 1;
    out.push({ points, opacity: Math.round(opacity * 100) / 100 });
  }
  return out;
}

export const BOARD_CHAT_MAX_TEXT = 2000;
export const BOARD_CHAT_KEEP = 200;

export type BoardChatItem = { id: string; text: string; alias: [number, number, number]; nick?: string; at: number; ttl?: number; _pk: string; _pq: string; _sig: string; _pqsig: string };
export type UnsignedBoardChatItem = Omit<BoardChatItem, '_pk' | '_pq' | '_sig' | '_pqsig'>;

export function validBoardChatItem(value: unknown): value is BoardChatItem {
  if (!isPlainObject(value)) return false;
  const { id, text, alias, nick, at, ttl } = value;
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(id)) return false;
  if (typeof text !== 'string' || !text.trim() || text.length > BOARD_CHAT_MAX_TEXT) return false;
  if (!Array.isArray(alias) || alias.length !== 3 || !alias.every((n) => Number.isInteger(n) && n >= 0 && n < 360)) return false;
  if (nick !== undefined && !parseNickname(nick)) return false;
  if (!finite(at, 1e13) || at <= 0) return false;
  if (ttl !== undefined && !(Number.isInteger(ttl) && (ttl as number) >= 1 && (ttl as number) <= 3600)) return false;
  return validSignatureFields(value);
}

/**
 * How a disappearing message is listed: under an id no saved message or other author can hold, until its lifetime,
 * counted from the signed send time, is over. Null when it already is.
 */
export function burningEntry(item: BoardChatItem, now = Date.now()): { id: string; expiresAt: number } | null {
  const expiresAt = Math.min(item.at, now) + (item.ttl ?? 0) * 1000;
  return expiresAt > now ? { id: `burn:${item._pk}:${item.id}`, expiresAt } : null;
}
