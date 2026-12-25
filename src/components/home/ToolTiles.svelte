<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import Icon from '../Icon.svelte';
  import Odometer from '../ui/Odometer.svelte';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import { playFrames, sealFrame } from '../../lib/scramble';
  import { drawBars, drawPixels, inkLevels, textInk } from '../../lib/textInk';
  import type { IconName } from '../../lib/iconManifest';

  interface Tool {
    slug: string;
    href: string;
    label: string;
    icon: IconName;
    text: string;
    /** What the trick shows: a line the chat cipher really wrote, or the word hidden in the text. */
    trick?: string;
  }

  let { tools, locale }: { tools: Tool[]; locale: string } = $props();

  const DELAY_MS = 80;
  const TELL_MS = 280;
  const HOLD_MS = 1200;
  const PIXELS = [8, 5, 3, 2];

  let playing = $state<string | null>(null);
  let words = $state('');
  let clock = $state('');
  let lines = $state(2);
  let canvas = $state<HTMLCanvasElement>();
  let canHover = false;
  let run = 0;
  let cancel = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;

  const wait = (ms: number) => new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); });
  const frames = (draw: (progress: number) => void) => new Promise<void>((resolve) => { cancel = playFrames(TELL_MS, draw, resolve); });
  const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const moment = (at: Date) => new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(at);

  function hiddenLetters(text: string, word: string) {
    let next = 0;
    return Array.from(text).map((char) => {
      const hit = next < word.length && char.toLowerCase() === word[next];
      if (hit) next++;
      return { char, hit };
    });
  }

  function stop() {
    run++;
    cancel();
    clearTimeout(timer);
    playing = null;
  }

  async function play(tool: Tool, line: HTMLElement | null | undefined) {
    stop();
    if (!line || prefersReducedMotion()) return;
    const mine = run;
    const off = () => mine !== run;
    await wait(DELAY_MS);
    if (off()) return;
    const { slug, text, trick = '' } = tool;
    const ink = slug === 'photo-cipher' || slug === 'image-in-sound' ? textInk(line, token('--muted')) : null;
    lines = Math.max(1, Math.round(line.offsetHeight / (parseFloat(getComputedStyle(line).lineHeight) || 20)));
    words = text;
    clock = moment(new Date());
    playing = slug;
    await tick();

    if (slug === 'chat-cipher') {
      await frames((p) => { words = sealFrame(text, trick, p); });
      if (off()) return;
      words = trick;
      await wait(HOLD_MS);
      if (off()) return;
      await frames((p) => { words = sealFrame(trick, text, p); });
    } else if (slug === 'time-capsule') {
      await wait(DELAY_MS);
      if (off()) return;
      clock = moment(new Date(new Date().getFullYear() + 1, 0, 1));
      await wait(TELL_MS + HOLD_MS);
    } else if (slug === 'steganography') {
      await wait(TELL_MS + HOLD_MS);
    } else if (canvas && ink && slug === 'photo-cipher') {
      for (const cell of PIXELS) {
        drawPixels(canvas, ink, cell);
        await wait(TELL_MS / PIXELS.length);
        if (off()) return;
      }
    } else if (canvas && ink) {
      const levels = inkLevels(ink);
      const colour = token('--accent');
      const target = canvas;
      await frames((p) => drawBars(target, ink, levels, p, colour));
      if (off()) return;
      drawBars(target, ink, levels, 1, colour);
      await wait(HOLD_MS / 2);
    }
    if (!off()) stop();
  }

  const lineOf = (event: Event) => (event.currentTarget as HTMLElement).querySelector<HTMLElement>('.home-tools__text');

  onMount(() => { canHover = window.matchMedia('(hover: hover) and (pointer: fine)').matches; });
  onDestroy(stop);
</script>

<ul>
  {#each tools as tool (tool.slug)}
    <li>
      <a
        href={tool.href}
        onpointerenter={(event) => { if (canHover) void play(tool, lineOf(event)); }}
        onpointerleave={stop}
        onfocus={(event) => { if (event.currentTarget.matches(':focus-visible')) void play(tool, lineOf(event)); }}
        onblur={stop}
      >
        <Icon name={tool.icon} size={20} class="home-tools__icon" />
        <span class="home-tools__copy">
          <strong>{tool.label}</strong>
          <span class="home-tools__line">
            <span class="home-tools__text" class:home-tools__text--away={playing === tool.slug}>{tool.text}</span>
            {#if playing === tool.slug}
              <span class="home-tools__trick" style:--lines={lines} aria-hidden="true">
                {#if tool.slug === 'chat-cipher'}
                  <span class="home-tools__words">{words}</span>
                {:else if tool.slug === 'time-capsule'}
                  <span class="home-tools__clock"><Odometer text={clock} /></span>
                {:else if tool.slug === 'steganography'}
                  {#each hiddenLetters(tool.text, tool.trick ?? '') as { char, hit }, i (i)}<span class={hit ? 'home-tools__hit' : 'home-tools__miss'}>{char}</span>{/each}
                {:else}
                  <canvas class="home-tools__ink" bind:this={canvas}></canvas>
                {/if}
              </span>
            {/if}
          </span>
        </span>
        <Icon name="arrow-right" class="home-tools__arrow" />
      </a>
    </li>
  {/each}
</ul>
