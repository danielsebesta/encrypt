<script lang="ts">
  import { cubicOut } from 'svelte/easing';
  import { prefersReducedMotion } from '../../lib/appPrefs';

  /** Digits that roll down to the next value, one wheel each. */
  let { text }: { text: string } = $props();

  function roll(_: Element, { from }: { from: -1 | 1 }) {
    return { duration: prefersReducedMotion() ? 0 : 240, easing: cubicOut, css: (t: number) => `transform: translateY(${from * (1 - t) * 100}%)` };
  }
</script>

<span class="sr-only">{text}</span><span class="odometer" aria-hidden="true">{#each text.split(/(\s+)/) as word, w (w)}{#if word.trim()}<span class="odometer__word">{#each Array.from(word) as char, i (i)}{#if /\p{N}/u.test(char)}<span class="odometer__wheel">{#key char}<span in:roll={{ from: -1 }} out:roll={{ from: 1 }}>{char}</span>{/key}</span>{:else}{char}{/if}{/each}</span>{:else}{word}{/if}{/each}</span>
