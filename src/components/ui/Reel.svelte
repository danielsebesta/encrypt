<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { prefersReducedMotion } from '../../lib/appPrefs';

  /** Text that spins into place like a combination lock whenever it changes. */
  let { text, onmount = false, wrap = false }: { text: string; onmount?: boolean; /** Breaks lines where the same text would, after a hyphen or a space. */ wrap?: boolean } = $props();

  const TURNS = 4;
  const SPREAD_MS = 70;
  const TOTAL_MS = 280;

  // A wheel is as wide as the letter it stops on, so only letters of about that width may pass through it.
  const WIDTHS = ['fijlrtI1', 'mwMW', 'ABCDEGHKNOPQRSTUVXYZ', '0123456789', 'abcdeghknopqsuvxyz'];

  let cells = $state<string[][] | null>(null);
  let seen = untrack(() => (onmount ? '' : text));
  let timer: ReturnType<typeof setTimeout> | undefined;

  function spin(next: string) {
    clearTimeout(timer);
    const chars = Array.from(next);
    if (prefersReducedMotion()) { cells = null; return; }
    cells = chars.map((char) => {
      const pool = WIDTHS.find((letters) => letters.includes(char.normalize('NFD')[0]));
      return pool ? [char, ...Array.from({ length: TURNS }, () => pool[(Math.random() * pool.length) | 0])] : [char];
    });
    timer = setTimeout(() => { cells = null; }, TOTAL_MS);
  }

  $effect.pre(() => {
    const next = text;
    if (next === seen) return;
    seen = next;
    untrack(() => spin(next));
  });

  const words = $derived.by(() => {
    const out: { from: number; cells: string[][] }[] = [];
    (cells ?? []).forEach((cell, i) => {
      const last = out.at(-1);
      if (last && !/[-\s]/.test(last.cells.at(-1)![0])) last.cells.push(cell);
      else out.push({ from: i, cells: [cell] });
    });
    return out;
  });

  onDestroy(() => clearTimeout(timer));
</script>

{#snippet wheel(cell: string[], at: number, of: number)}{#if cell.length > 1}<span class="reel__cell">{cell[0]}<span class="reel__strip" style="--delay: {Math.round((at / of) * SPREAD_MS)}ms">{#each cell as char}<span>{char}</span>{/each}</span></span>{:else}{cell[0]}{/if}{/snippet}

{#if cells}
  <span class="sr-only">{text}</span><span class="reel" class:reel--wrap={wrap} aria-hidden="true">{#if wrap}{#each words as word}<span class="reel__word">{#each word.cells as cell, i}{@render wheel(cell, word.from + i, cells.length)}{/each}</span>{/each}{:else}{#each cells as cell, i}{@render wheel(cell, i, cells.length)}{/each}{/if}</span>
{:else}{text}{/if}
