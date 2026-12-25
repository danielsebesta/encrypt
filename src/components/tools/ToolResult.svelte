<script lang="ts">
  import type { Snippet } from 'svelte';
  import CopyButton from '../CopyButton.svelte';
  import { t } from '../../lib/t';

  interface Props {
    dict: Record<string, string>;
    id: string;
    label: string;
    text?: string;
    copy?: boolean;
    /** Words somebody wrote, to be read. Without it the text is a technical value: Commit Mono on the accent tint. */
    prose?: boolean;
    class?: string;
    output?: Snippet;
    children?: Snippet;
  }

  let { dict, id, label, text = '', copy = true, prose = false, class: className = '', output, children }: Props = $props();
</script>

<div class="field">
  <div class="output-head">
    <span class="label" id="{id}-label">{label}</span>
    {#if copy && text}
      <CopyButton {text} label={t(dict, 'common.copy')} copiedLabel={t(dict, 'common.copied')} />
    {/if}
  </div>
  {#if output}
    {@render output()}
  {:else}
    <output {id} class="output {prose ? 'output--prose' : 'output--ok'} {className}" aria-labelledby="{id}-label">{text}</output>
  {/if}
  {@render children?.()}
</div>
