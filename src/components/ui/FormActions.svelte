<script lang="ts">
  import type { Snippet } from 'svelte';

  interface Props {
    /** Label of the button that leads away. Left out on a first step. */
    back?: string;
    onback?: () => void;
    disabled?: boolean;
    children: Snippet;
  }

  let { back = '', onback, disabled = false, children }: Props = $props();
</script>

<div class="form-actions">
  {#if back}<button type="button" class="btn-secondary" {disabled} onclick={onback}>{back}</button>{/if}
  {@render children()}
</div>
