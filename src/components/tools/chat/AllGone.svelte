<script lang="ts">
  import Icon from '../../Icon.svelte';
  import { t } from '../../../lib/t';

  let { dict, files = false }: { dict: Record<string, string>; files?: boolean } = $props();
</script>

<div class="all-gone swap-in" role="status">
  <span class="icon-tile" aria-hidden="true"><Icon name="timer" size={20} /></span>
  <div>
    <p class="all-gone__title">{t(dict, 'chat.allGone')}</p>
    <p class="all-gone__text">{t(dict, 'chat.allGoneText')}{#if files}{' '}{t(dict, 'chat.allGoneFiles')}{/if}</p>
  </div>
</div>

<style>
  .all-gone {
    display: flex;
    align-items: flex-start;
    gap: 0.75rem;
    margin-top: 1rem;
  }
  .all-gone p { margin: 0; }
  .all-gone__title {
    font-size: 1rem;
    font-weight: 600;
    line-height: 1.5rem;
    color: var(--text);
  }
  .all-gone__text {
    font-size: 0.875rem;
    line-height: 1.25rem;
    color: var(--muted);
  }
</style>
