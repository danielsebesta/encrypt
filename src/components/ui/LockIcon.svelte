<script lang="ts">
  import Icon from '../Icon.svelte';

  /** A padlock whose shackle really drops in when `locked` turns true. */
  let { locked, size = 16, class: className = '' }: { locked: boolean; size?: 16 | 20; class?: string } = $props();
</script>

<Icon name="lock-live" {size} class="lock-live {locked ? 'lock-live--shut' : ''} {className}" />
