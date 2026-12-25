<script lang="ts">
  import Icon from '../../Icon.svelte';
  import { clockOf, type SendState } from '../../../lib/chatThread';
  import { t } from '../../../lib/t';

  interface Props {
    dict: Record<string, string>;
    locale: string;
    state: SendState;
    /** Set on the last message of a group. */
    time?: number;
    once?: boolean;
    onretry: () => void;
  }

  let { dict, locale, state: sent, time, once = false, onretry }: Props = $props();
</script>

{#if once || time || sent === 'waiting' || sent === 'failed'}
  <div class="chat-foot">
    {#if once}<span class="chat-foot__item"><Icon name="lock" />{t(dict, 'chat.once')}</span>{/if}
    {#if sent === 'waiting'}
      <span class="chat-foot__item chat-send-state swap-in" role="status"><Icon name="clock" />{t(dict, 'chat.queued')}</span>
    {:else if sent === 'failed'}
      <span class="chat-foot__item chat-foot__item--failed" role="status"><Icon name="circle-exclamation-point" />{t(dict, 'chat.notSent')}</span>
      <button type="button" class="btn-link chat-foot__retry" onclick={onretry}>{t(dict, 'chat.tryAgain')}</button>
    {/if}
    {#if time && sent !== 'waiting' && sent !== 'failed'}<time class="chat-foot__time" datetime={new Date(time).toISOString()}>{clockOf(time, locale)}</time>{/if}
  </div>
{/if}

<style>
  .chat-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem 0.625rem;
    padding: 0.25rem 0.125rem 0;
    font-size: 0.75rem;
    line-height: 1rem;
    color: var(--muted);
  }
  .chat-foot__item { display: inline-flex; align-items: center; gap: 0.25rem; }
  .chat-foot__item :global(.icon) { width: 0.75rem; height: 0.75rem; }
  .chat-foot__item--failed { color: var(--danger); }
  .chat-foot__time { font-family: var(--font-mono); }
  .chat-foot__retry {
    position: relative;
    min-height: 0;
    font-size: inherit;
    line-height: inherit;
  }
  .chat-foot__retry::after {
    content: "";
    position: absolute;
    inset: -0.875rem -0.5rem;
  }
</style>
