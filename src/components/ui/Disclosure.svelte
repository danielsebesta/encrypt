<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../Icon.svelte';

  interface Props {
    title: string;
    open?: boolean;
    /** Sections that share a name close each other. */
    name?: string;
    class?: string;
    bodyClass?: string;
    children: Snippet;
  }

  let { title, open = $bindable(false), name, class: className = '', bodyClass = '', children }: Props = $props();
</script>

<details class="more {className}" {name} bind:open>
  <summary><Icon name="chevron-down" /><span>{title}</span></summary>
  <div class="more__body {bodyClass}">{@render children()}</div>
</details>
