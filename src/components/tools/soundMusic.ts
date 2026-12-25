import { FRAME, openWav, type Sound } from '../../lib/soundPicture';

const HEADER = 44;
const MOST = 16 * 1024 * 1024;

export interface Music {
  sound: Sound;
  /** Settles once this column of the recording has arrived. */
  column(x: number): Promise<void> | void;
  all: Promise<void>;
}

let music: Promise<Music> | null = null;

async function fetchMusic(): Promise<Music> {
  const response = await fetch('/encrypt-carrier.wav');
  if (!response.ok || !response.body) throw new Error('No music');
  const reader = response.body.getReader();
  let first = new Uint8Array(0);
  while (first.length < HEADER) {
    const { value, done } = await reader.read();
    if (done) throw new Error('Music cut off');
    const joined = new Uint8Array(first.length + value.length);
    joined.set(first);
    joined.set(value, first.length);
    first = joined;
  }
  const total = new DataView(first.buffer).getUint32(4, true) + 8;
  if (total > MOST) throw new Error('Not our music');
  const bytes = new Uint8Array(total);
  bytes.set(first.subarray(0, total));
  let arrived = Math.min(total, first.length);
  const sound = openWav(bytes.buffer);
  let waiting: { at: number; go: () => void; stop: (e: unknown) => void }[] = [];
  const bytesFor = (x: number) => Math.min(total, HEADER + Math.ceil(((x + 1) * FRAME * (total - HEADER)) / sound.length));

  const until = (at: number) => new Promise<void>((go, stop) => {
    if (arrived >= at) go();
    else waiting.push({ at, go, stop });
  });
  const all = until(total);
  all.catch(() => {});

  void (async () => {
    try {
      while (arrived < total) {
        const { value, done } = await reader.read();
        if (done) throw new Error('Music cut off');
        const part = value.subarray(0, total - arrived);
        bytes.set(part, arrived);
        arrived += part.length;
        waiting = waiting.filter((one) => {
          if (one.at > arrived) return true;
          one.go();
          return false;
        });
      }
    } catch (e) {
      music = null;
      for (const one of waiting) one.stop(e);
    }
  })();

  return { sound, column: (x) => (arrived >= bytesFor(x) ? undefined : until(bytesFor(x))), all };
}

/** The music under every picture. Fetched with the first file somebody chooses, never before. */
export function loadMusic(): Promise<Music> {
  music ??= fetchMusic().catch((e) => {
    music = null;
    throw e;
  });
  return music;
}
