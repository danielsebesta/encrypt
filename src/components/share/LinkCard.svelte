<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { IconName } from '../../lib/iconManifest';
  import Icon from '../Icon.svelte';
  import LockIcon from '../ui/LockIcon.svelte';

  interface Props {
    /** What was inside has come out, so the lock is gone and the content starts at the top. */
    open?: boolean;
    /** It has just been locked: the lock arrives with the card. */
    closing?: boolean;
    /** Nothing will come out of it any more: the reason stands where the lock was. */
    ended?: IconName;
    class?: string;
    children: Snippet;
  }

  /** What both ends of a link see: a lock, one title, one sentence and one button. It has no frame of its own. */
  let { open = false, closing = false, ended, class: className = '', children }: Props = $props();
</script>

<div class="link-card {className}" class:link-card--open={open} class:link-card--closing={closing} class:link-card--ended={!!ended}>
  {#if ended}
    <span class="link-card__mark swap-in" aria-hidden="true"><Icon name={ended} size={20} /></span>
  {:else if !open}
    <span class="link-card__mark" aria-hidden="true"><LockIcon locked size={20} /></span>
  {/if}
  {@render children()}
</div>
