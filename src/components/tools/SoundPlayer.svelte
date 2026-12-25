<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import { SIDE, type Box } from '../../lib/soundPicture';
  import { t } from '../../lib/t';
  import Button from '../ui/Button.svelte';

  interface Props {
    dict: Record<string, string>;
    /** The drawing, 0 to 255 for every point of the square. Call `draw` after changing it. */
    tones: Uint8Array;
    src?: string;
    seconds: number;
    /** How many of the seconds the drawing covers. */
    span: number;
    /** The rows of the square worth showing. */
    rows?: { top: number; height: number };
    /** The picture the drawing replaces while it is being made. */
    photo?: { src: string; box: Box } | null;
    /** Columns finished so far. */
    done?: number;
    facts?: string;
  }

  let { dict, tones, src = '', seconds, span, rows = { top: 0, height: SIDE }, photo = null, done = SIDE, facts = '' }: Props = $props();

  let canvas = $state<HTMLCanvasElement>();
  let audio = $state<HTMLAudioElement>();
  let playing = $state(false);
  let at = $state(0);
  let frame = 0;

  const making = $derived(done < SIDE);
  const drawn = $derived(making ? done / SIDE : Math.min(1, at / span));
  const midway = $derived(!making && at > 0 && at < span);
  const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const length = $derived(clock(seconds));

  let ramp = new Uint8Array(0);

  /** Quiet is the darker of the two inks and loud the lighter one, so a face stays a face in both themes. */
  function mixInk() {
    const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    if (!probe) return;
    const style = getComputedStyle(document.documentElement);
    const inks = ['--accent-strong', '--field'].map((name) => {
      probe.fillStyle = style.getPropertyValue(name).trim();
      probe.fillRect(0, 0, 1, 1);
      return [...probe.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    }).sort((a, b) => a[1] - b[1]);
    ramp = Uint8Array.from({ length: 768 }, (_, i) => inks[0][i % 3] + ((inks[1][i % 3] - inks[0][i % 3]) * Math.floor(i / 3)) / 255);
  }

  export function draw(from = 0, to = SIDE) {
    const context = canvas?.getContext('2d');
    if (!context || to <= from) return;
    if (!ramp.length) mixInk();
    const image = context.createImageData(to - from, rows.height);
    for (let y = 0; y < rows.height; y++) for (let x = from; x < to; x++) {
      const tone = tones[(rows.top + y) * SIDE + x] * 3;
      const o = (y * (to - from) + x - from) * 4;
      image.data[o] = ramp[tone];
      image.data[o + 1] = ramp[tone + 1];
      image.data[o + 2] = ramp[tone + 2];
      image.data[o + 3] = 255;
    }
    context.putImageData(image, from, 0);
  }

  export function pause() {
    audio?.pause();
  }

  function follow() {
    cancelAnimationFrame(frame);
    if (!audio || !playing) return;
    at = prefersReducedMotion() ? Math.floor(audio.currentTime) : audio.currentTime;
    frame = requestAnimationFrame(follow);
  }

  function play() {
    void audio?.play().catch(() => {});
  }

  function toggle() {
    if (playing) pause();
    else play();
  }

  function seek(event: Event) {
    if (!audio) return;
    at = Number((event.currentTarget as HTMLInputElement).value);
    audio.currentTime = at;
  }

  function keys(event: KeyboardEvent) {
    if (event.key !== ' ') return;
    event.preventDefault();
    if (!event.repeat) toggle();
  }

  /** Another mix of the same sound goes on where the last one was. */
  let loaded = '';
  $effect(() => {
    const next = src;
    const el = audio;
    if (!el || next === loaded) return;
    untrack(() => {
      const goOn = playing;
      const from = loaded ? el.currentTime : 0;
      loaded = next;
      if (!next) {
        el.removeAttribute('src');
        return;
      }
      el.src = next;
      if (from) el.currentTime = from;
      at = from;
      if (goOn) play();
    });
  });

  onMount(() => {
    if (done === SIDE) draw();
    const watch = new MutationObserver(() => {
      mixInk();
      draw(0, done);
    });
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    void tick().then(() => { if (done === SIDE) draw(); });
    return () => {
      watch.disconnect();
      cancelAnimationFrame(frame);
    };
  });
</script>

<div class="sound-player" class:sound-player--making={making} class:sound-player--midway={midway} style:--rows={rows.height}>
  <div class="sound-player__stage">
    <div class="sound-player__drawing">
      {#if photo && making}
        <img src={photo.src} alt="" style:left="{(photo.box.x / SIDE) * 100}%" style:top="{((photo.box.y - rows.top) / rows.height) * 100}%" style:width="{(photo.box.width / SIDE) * 100}%" style:height="{(photo.box.height / rows.height) * 100}%" />
      {/if}
      <canvas bind:this={canvas} width={SIDE} height={rows.height} role="img" aria-label={t(dict, 'tools.imageInSound.drawing')}></canvas>
      <span class="sound-player__ahead" style:transform="scaleX({1 - drawn})"></span>
      <span class="sound-player__line" style:transform="translateX({drawn * 100}%)"></span>
      <input
        type="range"
        class="sound-player__seek"
        min="0"
        max={span}
        step="0.05"
        value={Math.min(at, span)}
        disabled={!src}
        aria-label={t(dict, 'tools.imageInSound.position')}
        aria-valuetext={t(dict, 'tools.imageInSound.positionOf').replace('{at}', clock(at)).replace('{total}', length)}
        oninput={seek}
        onclick={() => { if (!playing) play(); }}
        onkeydown={keys}
      />
    </div>
  </div>
  <div class="sound-player__bar">
    <Button variant="secondary" class="shrink-0" icon={playing ? 'pause' : 'play'} label={t(dict, playing ? 'tools.imageInSound.pause' : 'tools.imageInSound.play')} aria-disabled={!src} onclick={toggle} />
    <span class="sound-player__time" aria-hidden="true"><span class="text-text">{clock(at)}</span> / {length}</span>
    {#if facts}<span class="sound-player__facts">{facts}</span>{/if}
  </div>
  <audio
    bind:this={audio}
    preload="auto"
    onplay={() => { playing = true; follow(); }}
    onpause={() => { playing = false; if (audio && !audio.ended) at = audio.currentTime; }}
    onended={() => { playing = false; at = 0; }}
  ></audio>
</div>
