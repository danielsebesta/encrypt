<script lang="ts">
  import { onDestroy } from 'svelte';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import { pixelReveal } from '../../lib/motion';
  import { pageLocale } from '../../lib/plural';
  import { playFrames } from '../../lib/scramble';
  import { t } from '../../lib/t';
  import Button from '../ui/Button.svelte';
  import { peek } from '../ui/peek';
  import type { Result } from './pictureGuide';

  interface Props {
    dict: Record<string, string>;
    prefix: string;
    result: Result;
    /** The picture has already come into focus once. */
    seen?: boolean;
  }

  let { dict, prefix, result, seen = $bindable(false) }: Props = $props();

  const MIN_CELL = 6;
  const LIGHT_MS = 240;

  let toggled = $state(false);
  let held = $state(false);
  let lens = $state<HTMLCanvasElement>();
  const other = $derived(toggled || held);
  const number = $derived(new Intl.NumberFormat(pageLocale()));
  const resting = $derived(t(dict, `${prefix}.compareRest`).replace('{count}', number.format(result.changes?.count ?? 0)).replace('{total}', number.format(result.changes?.total ?? 0)));
  const showing = $derived(t(dict, `${prefix}.compareHeld`));

  function onpeek(shown: boolean) {
    held = shown;
    if (!shown) toggled = false;
  }

  function firstLook(img: HTMLImageElement) {
    if (seen) return;
    seen = true;
    return pixelReveal(img);
  }

  /** The corner pixel by pixel. Those the message changed light up in the order it was written. */
  function draw(progress: number) {
    const corner = result.changes?.corner;
    const context = lens?.getContext('2d');
    if (!corner || !lens || !context) return;
    const { columns, rows, changed } = corner;
    // Drawn at the size it is shown, or the lines between the pixels come out uneven.
    const cell = Math.max(MIN_CELL, Math.round((lens.clientWidth * devicePixelRatio) / columns));
    const line = Math.max(1, Math.round(cell / 14));
    lens.width = columns * cell;
    lens.height = rows * cell;
    const small = document.createElement('canvas');
    small.width = columns;
    small.height = rows;
    small.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(corner.colours), columns, rows), 0, 0);
    context.imageSmoothingEnabled = false;
    context.globalAlpha = 0.35;
    context.drawImage(small, 0, 0, lens.width, lens.height);
    for (let x = 1; x <= columns; x++) context.clearRect(x * cell - line, 0, line, lens.height);
    for (let y = 1; y <= rows; y++) context.clearRect(0, y * cell - line, lens.width, line);
    context.globalAlpha = 1;
    context.fillStyle = getComputedStyle(lens).getPropertyValue('--accent').trim();
    const lit = Math.ceil(progress * (changed.lastIndexOf(true) + 1));
    for (let i = 0; i < lit; i++) if (changed[i]) context.fillRect((i % columns) * cell, Math.floor(i / columns) * cell, cell - line, cell - line);
  }

  let cancel = () => {};
  $effect(() => {
    if (!other || !lens) return;
    if (prefersReducedMotion()) draw(1);
    else cancel = playFrames(LIGHT_MS, draw, () => draw(1));
    return () => cancel();
  });
  onDestroy(() => cancel());
</script>

<div class="wizard__picture" role="presentation" use:peek={{ onpeek }}>
  <div class="wizard__picture-stack" style:--ratio={result.source.width / result.source.height}>
    <img src={result.url} alt={t(dict, `${prefix}.encodedAlt`)} draggable="false" use:firstLook />
    {#if result.changes}
      <canvas class="wizard__picture-other" class:wizard__picture-other--shown={other} bind:this={lens} aria-hidden="true"></canvas>
    {:else}
      <img class="wizard__picture-other" class:wizard__picture-other--shown={other} src={result.source.url} alt="" draggable="false" />
    {/if}
  </div>
</div>
<div class="wizard__picture-note">
  <p class="hint" role="status">
    {#each [resting, showing] as text (text)}<span class:wizard__picture-hold={(text === showing) !== other} aria-hidden={(text === showing) !== other}>{text}</span>{/each}
  </p>
  <span use:peek={{ onpeek }}><Button variant="secondary" size="sm" icon="eye" pressed={other} onclick={() => { toggled = !other; }}>{t(dict, `${prefix}.compare`)}</Button></span>
</div>
