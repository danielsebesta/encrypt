<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { IconName } from '../../lib/iconManifest';
  import Icon from '../Icon.svelte';
  import LockIcon from '../ui/LockIcon.svelte';

  interface Props {
    /** Closed with the lock on the flap, or open with the flap turned up over the edge. */
    open?: boolean;
    /** The flap comes down when the letter appears: it has just been closed. */
    closing?: boolean;
    /** Nothing will come out of it any more: no flap, no lock, only the reason where the lock was. */
    ended?: IconName;
    class?: string;
    children: Snippet;
  }

  /** The envelope both ends of a link see: the sender when it is closed, the recipient before it opens. */
  let { open = false, closing = false, ended, class: className = '', children }: Props = $props();
</script>

<div class="letter {className}" class:letter--open={open} class:letter--closing={closing} class:letter--ended={!!ended}>
  {#if ended}
    <span class="letter__seal swap-in" aria-hidden="true"><Icon name={ended} size={20} /></span>
  {:else}
    <span class="letter__flap" aria-hidden="true"></span>
    <span class="letter__seal" aria-hidden="true"><LockIcon locked={!open} size={20} /></span>
  {/if}
  <div class="letter__body">{@render children()}</div>
</div>
