<script lang="ts" module>
  export interface PromiseFact {
    id: string;
    /** A whole sentence. What can be changed about it stands in square brackets. */
    text: string;
    /** Something still has to be chosen before this is true. */
    open?: boolean;
  }
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import Reel from '../ui/Reel.svelte';
  import { tiedFact } from '../../lib/shareSentence';

  /** What will happen to a share, in sentences. Only the words that change roll. */
  let { facts }: { facts: PromiseFact[] } = $props();

  let live = $state(false);
  onMount(() => { live = true; });
</script>

{#snippet words(part: string)}{#each part.split(' ') as word, i (i)}{#if i}{' '}{/if}{#if /^[.,]$/.test(word)}{'\u2060'}{word}{:else if word}<span class="share-promise__word"><Reel text={word} onmount={live} /></span>{/if}{/each}{/snippet}

<span class="share-promise">
  {#each facts as fact (fact.id)}
    <span class="share-promise__fact" class:share-promise__open={fact.open}>{#each tiedFact(fact.text).split(/[[\]]/) as part, i (i)}{#if i % 2}<u>{@render words(part)}</u>{:else}{@render words(part)}{/if}{/each}</span>{' '}
  {/each}
</span>
