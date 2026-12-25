<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../Icon.svelte';

  interface Props {
    title: string;
    /** What is set inside, at the right end of the row, so nobody has to open it to find out. */
    value?: string;
    open?: boolean;
    /** Sections that share a name close each other. */
    name?: string;
    class?: string;
    bodyClass?: string;
    children: Snippet;
  }

  let { title, value = '', open = $bindable(false), name, class: className = '', bodyClass = '', children }: Props = $props();
</script>

<details class="more {className}" class:more--value={!!value} {name} bind:open>
  <summary><Icon name="chevron-down" /><span>{title}</span>{#if value}<span class="more__value">{value}</span>{/if}</summary>
  <div class="more__body {bodyClass}">{@render children()}</div>
</details>
