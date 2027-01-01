<script lang="ts">
  import type { Snippet } from 'svelte';
  import LockIcon from '../ui/LockIcon.svelte';

  interface Props {
    /** Closed with the lock on the flap, or open with the flap lifted away. */
    open?: boolean;
    /** The flap comes down when the letter appears: it has just been closed. */
    closing?: boolean;
    class?: string;
    children: Snippet;
  }

  /** The envelope both ends of a link see: the sender when it is closed, the recipient before it opens. */
  let { open = false, closing = false, class: className = '', children }: Props = $props();
</script>

<div class="letter {className}" class:letter--open={open} class:letter--closing={closing}>
  <span class="letter__flap" aria-hidden="true"></span>
  <span class="letter__seal" aria-hidden="true"><LockIcon locked={!open} size={20} /></span>
  <div class="letter__body">{@render children()}</div>
</div>
