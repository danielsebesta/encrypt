<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { prefersReducedMotion } from '../../lib/appPrefs';

  /** Text that spins into place like a combination lock whenever it changes. */
  let { text, onmount = false }: { text: string; onmount?: boolean } = $props();

  const TURNS = 4;
  const SPREAD_MS = 70;
  const TOTAL_MS = 280;

  let cells = $state<string[][] | null>(null);
  let seen = untrack(() => (onmount ? '' : text));
  let timer: ReturnType<typeof setTimeout> | undefined;

  function spin(next: string) {
    clearTimeout(timer);
    const chars = Array.from(next);
    const pool = chars.filter((char) => /[\p{L}\p{N}]/u.test(char));
    if (!pool.length || prefersReducedMotion()) { cells = null; return; }
    cells = chars.map((char) => (/[\p{L}\p{N}]/u.test(char) ? [char, ...Array.from({ length: TURNS }, () => pool[(Math.random() * pool.length) | 0])] : [char]));
    timer = setTimeout(() => { cells = null; }, TOTAL_MS);
  }

  $effect.pre(() => {
    const next = text;
    if (next === seen) return;
    seen = next;
    untrack(() => spin(next));
  });

  onDestroy(() => clearTimeout(timer));
</script>

{#if cells}
  <span class="sr-only">{text}</span><span class="reel" aria-hidden="true">{#each cells as cell, i}{#if cell.length > 1}<span class="reel__cell">{cell[0]}<span class="reel__strip" style="--delay: {Math.round((i / cells.length) * SPREAD_MS)}ms">{#each cell as char}<span>{char}</span>{/each}</span></span>{:else}{cell[0]}{/if}{/each}</span>
{:else}{text}{/if}
