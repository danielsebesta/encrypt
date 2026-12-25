<script lang="ts">
  import { t } from '../../../lib/t';
  import Icon from '../../Icon.svelte';
  import LockIcon from '../../ui/LockIcon.svelte';

  /** Says what happens to a file that is let go over the talk. */
  let { dict, once, limits }: { dict: Record<string, string>; once: boolean; limits: string } = $props();
</script>

<div class="drop-panel" role="status">
  <span class="icon-tile icon-tile--accent">{#if once}<LockIcon locked={false} size={20} />{:else}<Icon name="file-lock" size={20} />{/if}</span>
  <p class="drop-panel__title">{t(dict, once ? 'chat.dropToSendOnce' : 'chat.dropToSend')}</p>
  <p class="hint">{limits}</p>
</div>

<style>
  .drop-panel {
    position: absolute;
    inset: 0.75rem;
    z-index: 6;
    display: grid;
    place-content: center;
    justify-items: center;
    gap: 0.25rem;
    padding: 1rem;
    border: 1px dashed var(--accent);
    border-radius: var(--radius-lg);
    background: color-mix(in srgb, var(--surface) 96%, transparent);
    text-align: center;
    pointer-events: none;
    animation: drop-in var(--duration-fast) var(--ease-out);
  }
  .drop-panel p { margin: 0; }
  .drop-panel .drop-panel__title {
    margin-block-start: 0.5rem;
    font-size: 1.125rem;
    font-weight: 600;
    line-height: 1.75rem;
  }
  @keyframes drop-in {
    from { opacity: 0; }
  }
</style>
