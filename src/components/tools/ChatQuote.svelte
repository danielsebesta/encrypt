<script lang="ts">
  import { t } from '../../lib/t';
  import Icon from '../Icon.svelte';

  let { dict, appMode = false, name, color, text, lines = 1, onjump, oncancel }: {
    dict: Record<string, string>;
    appMode?: boolean;
    name: string;
    color: string;
    text: string;
    lines?: 1 | 2;
    onjump?: () => void;
    oncancel?: () => void;
  } = $props();

  const ink = $derived(`color: ${appMode ? color : `color-mix(in srgb, ${color} 40%, var(--text))`}`);
</script>

<div class="msg-quote" class:msg-quote--composer={Boolean(oncancel)} class:msg-quote--two={lines === 2}>
  {#if onjump}
    <button type="button" class={appMode ? 'msg-quote__body' : 'btn-ghost btn-sm btn-block msg-quote__body'} onclick={onjump} title={t(dict, 'chat.replyJump')}>
      {#if name}<span class="msg-quote__name" style={ink}>{name}</span>{/if}
      <span class="msg-quote__text">{text}</span>
    </button>
  {:else}
    <div class="msg-quote__body">
      {#if name}<span class="msg-quote__name" style={ink}>{oncancel ? t(dict, 'chat.replyingTo').replace('{name}', name) : name}</span>{/if}
      <span class="msg-quote__text">{text}</span>
    </div>
  {/if}
  {#if oncancel}
    <button type="button" class="btn-ghost btn-sm btn-icon" onclick={oncancel} aria-label={t(dict, 'chat.replyCancel')} title={t(dict, 'chat.replyCancel')}>
      <Icon name="x" />
    </button>
  {/if}
</div>

<style>
  .msg-quote {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    min-width: 0;
    margin: 0.125rem 0 0.375rem;
    border-inline-start: 2px solid var(--accent-line);
  }
  .msg-quote--composer,
  .msg-quote--two { margin: 0; }
  .msg-quote__body {
    display: grid;
    flex: 1;
    gap: 0;
    align-content: center;
    justify-content: start;
    min-width: 0;
    padding: 0.125rem 0.5rem;
    font-size: 0.75rem;
    font-weight: 400;
    line-height: 1rem;
    text-align: left;
  }
  button.msg-quote__body { border-radius: 0 var(--radius-md) var(--radius-md) 0; }
  @media (hover: hover) and (pointer: fine) {
    button.msg-quote__body:hover .msg-quote__text { color: var(--text); }
  }
  .msg-quote__name {
    overflow: hidden;
    font-weight: 500;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .msg-quote__text {
    overflow: hidden;
    color: var(--muted);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .msg-quote--two .msg-quote__body { font-size: 0.875rem; line-height: 1.25rem; }
  .msg-quote--two .msg-quote__text {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow-wrap: anywhere;
    white-space: normal;
  }
</style>
