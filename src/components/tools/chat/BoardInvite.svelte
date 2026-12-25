<script lang="ts">
  import { t } from '../../../lib/t';
  import Icon from '../../Icon.svelte';

  let { dict, appMode = false, onopen }: { dict: Record<string, string>; appMode?: boolean; onopen: () => void } = $props();
</script>

<div class="chat-whiteboard-card">
  <span class="chat-whiteboard-card__icon" aria-hidden="true"><Icon name="presentation" size={20} /></span>
  <span class="chat-whiteboard-card__title">{t(dict, 'chat.whiteboardTitle')}</span>
  <button type="button" class={appMode ? 'chat-whiteboard-card__btn chat-whiteboard-card__btn--primary' : 'btn-secondary btn-sm'} onclick={onopen}>
    {t(dict, 'chat.whiteboardOpen')}{#if !appMode}<Icon name="external-link" />{/if}
  </button>
</div>

<style>
  .chat-whiteboard-card {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    width: min(20rem, 100%);
    min-width: 0;
    padding-block: 0.5rem;
  }
  .chat-whiteboard-card__icon {
    flex: none;
    display: grid;
    place-items: center;
    width: 2.5rem;
    height: 2.5rem;
    border-radius: var(--radius-md);
    background: color-mix(in srgb, currentColor 10%, transparent);
  }
  .chat-whiteboard-card__title {
    flex: 1;
    min-width: 0;
    font-size: 0.875rem;
    font-weight: 500;
    line-height: 1.25rem;
  }
  .chat-whiteboard-card__btn {
    min-height: 2.75rem;
    padding-inline: 1rem;
    font-size: 0.875rem;
    font-weight: 500;
  }
  @media (forced-colors: active) {
    .chat-whiteboard-card__icon { border: 1px solid CanvasText; }
  }
</style>
