<script lang="ts" module>
  export interface PromiseFact {
    id: string;
    text: string;
    /** Something still has to be chosen before this is true. */
    open?: boolean;
  }
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import Reel from '../ui/Reel.svelte';

  /** What will happen to a share, in words. Only the words that change roll. */
  let { facts }: { facts: PromiseFact[] } = $props();

  let live = $state(false);
  onMount(() => { live = true; });
</script>

<span class="share-promise">
  {#each facts as fact (fact.id)}
    <span class="share-promise__fact" class:share-promise__fact--open={fact.open}>{#each fact.text.split(' ') as word, i (i)}{#if i}{' '}{/if}<span class="share-promise__word"><Reel text={word} onmount={live} /></span>{/each}</span>{' '}
  {/each}
</span>
