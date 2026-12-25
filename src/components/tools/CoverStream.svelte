<script lang="ts">
  import { coverBubbles } from './coverBubbles';

  /** A cover text shown as the chat it pretends to be. The messages come in one after another, in CSS alone. */
  let { text, label, limit = Infinity, busy = false }: { text: string; label: string; limit?: number; busy?: boolean } = $props();

  const bubbles = $derived(coverBubbles(text).slice(0, limit));
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="cover-chat" class:cover-chat--short={limit < Infinity} role="group" aria-label={label} aria-busy={busy || undefined} tabindex={limit < Infinity ? undefined : 0}>
  {#key text}
    {#each bubbles as bubble, i (i)}<p class="cover-chat__bubble" style="--i: {Math.min(i, 5)}">{bubble}</p>{/each}
  {/key}
</div>
