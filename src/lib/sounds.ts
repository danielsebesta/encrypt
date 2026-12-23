const KEY = 'encrypt-sounds';

export type SoundKind = 'lock' | 'unlock' | 'seal';

let context: AudioContext | undefined;

export function soundsOn(): boolean {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}

export function setSounds(on: boolean): void {
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch {}
}

function click(ctx: AudioContext, at: number, pitch: number, level: number) {
  const tone = ctx.createOscillator();
  const gain = ctx.createGain();
  tone.type = 'triangle';
  tone.frequency.setValueAtTime(pitch, at);
  tone.frequency.exponentialRampToValueAtTime(pitch / 3, at + 0.03);
  gain.gain.setValueAtTime(level, at);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.045);
  tone.connect(gain).connect(ctx.destination);
  tone.start(at);
  tone.stop(at + 0.05);
}

function rustle(ctx: AudioContext, at: number) {
  const length = 0.18;
  const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * length), ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * Math.sin((Math.PI * i) / data.length);
  const source = ctx.createBufferSource();
  const band = ctx.createBiquadFilter();
  const gain = ctx.createGain();
  source.buffer = buffer;
  band.type = 'bandpass';
  band.Q.value = 1.4;
  band.frequency.setValueAtTime(3200, at);
  band.frequency.exponentialRampToValueAtTime(1100, at + length);
  gain.gain.value = 0.09;
  source.connect(band).connect(gain).connect(ctx.destination);
  source.start(at);
}

/** Quiet, synthesised on the spot, and silent until someone turns sounds on. */
export function playSound(kind: SoundKind): void {
  if (!soundsOn()) return;
  try {
    context ??= new AudioContext();
    if (context.state === 'suspended') void context.resume().catch(() => {});
    const now = context.currentTime + 0.01;
    if (kind === 'seal') {
      rustle(context, now);
      click(context, now + 0.17, 1500, 0.06);
    } else {
      const [first, second] = kind === 'lock' ? [2100, 1200] : [1200, 2100];
      click(context, now, first, 0.05);
      click(context, now + 0.055, second, 0.09);
    }
  } catch {}
}
