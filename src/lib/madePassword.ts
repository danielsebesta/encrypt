/**
 * Which passwords this page has generated itself. Only those may be shown without asking.
 * Never the passwords: a mark is 64 bits of a hash with a seed that is drawn anew on every load. The generators set the
 * marks, so a value nobody marked was typed, pasted or restored, and stays hidden.
 */
export interface MadePassword {
  /** The person covered it with the eye. */
  hidden: boolean;
  /** It has already spun into place. */
  shown: boolean;
}

const LIMIT = 32;
const made = new Map<string, MadePassword>();
let seeds: Uint32Array | undefined;

function mark(value: string): string {
  seeds ??= crypto.getRandomValues(new Uint32Array(2));
  let a = seeds[0]!;
  let b = seeds[1]!;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    a = Math.imul(a ^ code, 0x9e3779b1);
    b = Math.imul(b ^ code, 0x5f356495);
    a ^= b >>> 15;
    b ^= a >>> 13;
  }
  a = Math.imul(a ^ (a >>> 16), 0x85ebca6b);
  b = Math.imul(b ^ (b >>> 15), 0xc2b2ae35);
  return `${(a ^ (b >>> 13)) >>> 0}.${(b ^ (a >>> 16)) >>> 0}`;
}

/** Call it where a password is generated. Returns the value, so a generator can end with it. */
export function markMade(value: string): string {
  const key = mark(value);
  made.delete(key);
  made.set(key, { hidden: false, shown: false });
  if (made.size > LIMIT) made.delete(made.keys().next().value!);
  return value;
}

export function madePassword(value: string): MadePassword | undefined {
  return value ? made.get(mark(value)) : undefined;
}

/**
 * Whether a field may show this value when it appears or is handed the value. A generated one is readable until somebody
 * covers it. Any other stays covered; only a field that shows typed passwords on purpose (`plain`) follows what its parent
 * remembers, and that turns false as soon as the person covers the value.
 */
export function startsReadable(field: { value: string; mode: 'new' | 'enter'; plain: boolean; revealed: boolean }): boolean {
  if (field.mode !== 'new') return false;
  const known = madePassword(field.value);
  return known ? !known.hidden : field.plain && field.revealed;
}

/**
 * What a field does after someone typed into it. A readable field has to swap its element to hide the text, and that would
 * break off a running composition, so the letters are masked in place until it ends.
 */
export function afterTyping(field: { readable: boolean; composing: boolean; shownByUser: boolean; plain: boolean }): 'keep' | 'mask' | 'hide' {
  if (!field.readable || field.shownByUser || field.plain) return 'keep';
  return field.composing ? 'mask' : 'hide';
}
