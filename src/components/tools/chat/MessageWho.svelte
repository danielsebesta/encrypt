<script lang="ts">
  import Icon from '../../Icon.svelte';
  import { t } from '../../../lib/t';

  interface Props {
    dict: Record<string, string>;
    name: string;
    color: string;
    /** False in a room of two, where the side says it. A screen reader hears the name all the same. */
    shown: boolean;
    keyNew?: boolean;
    keyDiffers?: boolean;
    oncompare: () => void;
  }

  let { dict, name, color, shown, keyNew = false, keyDiffers = false, oncompare }: Props = $props();
</script>

{#if shown || keyNew || keyDiffers}
  <div class="chat-who">
    <span class="chat-who__name" style="color: color-mix(in srgb, {color} 40%, var(--text))">{name}</span>
    {#if keyDiffers}
      <button type="button" class="badge badge--danger chat-who__flag" onclick={oncompare}><Icon name="shield" />{t(dict, 'chat.verifyMismatchShort')}</button>
    {:else if keyNew}
      <button type="button" class="badge badge--warn chat-who__flag" title={t(dict, 'chat.keyNewHint')} onclick={oncompare}><Icon name="shield" />{t(dict, 'chat.keyNew')}</button>
    {/if}
  </div>
{:else}
  <span class="sr-only">{name}</span>
{/if}

<style>
  .chat-who {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem 0.5rem;
    margin-bottom: 0.25rem;
    padding-inline-start: 0.125rem;
    font-size: 0.875rem;
    font-weight: 500;
    line-height: 1.25rem;
  }
  .chat-who__name { overflow-wrap: anywhere; }
  .chat-who__flag { position: relative; }
  .chat-who__flag::after {
    content: "";
    position: absolute;
    inset: -0.75rem -0.25rem;
  }
</style>
