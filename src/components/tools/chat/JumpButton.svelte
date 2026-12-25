<script lang="ts">
  import Icon from '../../Icon.svelte';
  import Odometer from '../../ui/Odometer.svelte';
  import { arrive } from '../../../lib/motion';
  import { t } from '../../../lib/t';

  let { dict, appMode = false, count, onclick }: { dict: Record<string, string>; appMode?: boolean; count: number; onclick: () => void } = $props();
</script>

<button
  type="button"
  class={appMode ? 'chat-jump-latest' : count ? 'btn-secondary btn-sm chat-jump' : 'btn-secondary btn-sm btn-icon chat-jump'}
  aria-label={count ? undefined : t(dict, 'chat.jumpLatest')}
  title={t(dict, 'chat.jumpLatest')}
  {onclick}
  {@attach (node) => arrive(node, { y: 8 })}
>
  {#if count}
    <span class={appMode ? 'chat-jump-latest__count' : 'badge badge--accent chat-jump__count'}>{#if count > 99}99+{:else}<Odometer text={String(count)} />{/if}</span>
    <span>{t(dict, 'chat.newBelow')}</span>
  {/if}
  <Icon name="arrow-down" />
</button>

<style>
  .chat-jump {
    position: absolute;
    right: var(--chat-pad);
    bottom: 0.75rem;
    z-index: 4;
    max-width: calc(100% - 2 * var(--chat-pad));
  }
  .chat-jump__count { font-family: var(--font-mono); }
  .chat-jump-latest {
    position: absolute;
    right: 1.25rem;
    bottom: 0.75rem;
    z-index: 4;
    min-width: 2.5rem;
    min-height: 2.5rem;
    justify-content: center;
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    max-width: calc(100% - 2rem);
    padding: 0.4375rem 0.875rem;
    border: 1px solid var(--accent-line);
    border-radius: var(--radius-md);
    background: var(--surface);
    color: var(--accent-strong);
    font-size: 0.875rem;
    font-weight: 600;
    line-height: 1.2;
    cursor: pointer;
  }
  @media (hover: hover) and (pointer: fine) {
    .chat-jump-latest:hover { background: var(--accent-weak); }
  }
  .chat-jump-latest:focus-visible {
    background: var(--accent-weak);
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .chat-jump-latest__count {
    display: inline-flex;
    min-width: 1.25rem;
    justify-content: center;
    padding: 1px 0.375rem;
    border-radius: var(--radius-md);
    border: 1px solid var(--warn);
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--warn);
    background: var(--surface);
  }
</style>
