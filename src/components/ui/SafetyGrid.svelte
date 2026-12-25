<script lang="ts">
  import { t } from '../../lib/t';
  import Icon from '../Icon.svelte';

  interface Props {
    /** Four groups of seven emoji, as safetyNumber() returns them, split at the spaces. */
    groups: string[];
    dict: Record<string, string>;
    /** Makes every row a button to tick off and is called once all of them are. Ticking helps people keep their place;
        it must never be the only way to say that the codes match. */
    onconfirm?: () => void;
    compact?: boolean;
  }

  let { groups, dict, onconfirm, compact = false }: Props = $props();

  const code = $derived(groups.join(' '));
  let ticked = $state<Record<string, boolean>>({});
  const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;
  const split = (group: string) => (segmenter ? Array.from(segmenter.segment(group), (part) => part.segment) : Array.from(group));

  function toggle(row: number) {
    const key = `${code}#${row}`;
    ticked[key] = !ticked[key];
    if (ticked[key] && groups.every((_, i) => ticked[`${code}#${i}`])) onconfirm?.();
  }
</script>

{#snippet cells(group: string)}{#each split(group) as emoji, i (i)}<span class="safety-grid__cell">{emoji}</span>{/each}{/snippet}

<ol class="safety-grid" class:safety-grid--compact={compact}>
  {#each groups as group, row (row)}
    {@const done = !!ticked[`${code}#${row}`]}
    <li>
      {#if onconfirm}
        <button type="button" class="tick safety-grid__row" aria-pressed={done} onclick={() => toggle(row)}>
          <span class="safety-grid__n" aria-hidden="true">{#if done}<Icon name="check" class="tick__mark" />{:else}{row + 1}{/if}</span>
          <span class="sr-only">{t(dict, 'common.compare.row').replace('{n}', String(row + 1))}</span>
          {@render cells(group)}
        </button>
      {:else}
        <span class="safety-grid__row"><span class="safety-grid__n" aria-hidden="true">{row + 1}</span>{@render cells(group)}</span>
      {/if}
    </li>
  {/each}
</ol>
