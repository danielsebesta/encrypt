<script lang="ts">
  import { t } from '../../../lib/t';
  import { arrive } from '../../../lib/motion';
  import Icon from '../../Icon.svelte';

  /** Why no call has started. */
  let { dict, text, onclose }: { dict: Record<string, string>; text: string; onclose: () => void } = $props();
</script>

<div class="room-strip trouble" {@attach (node) => arrive(node, { y: -8 })}>
  <Icon name="circle-exclamation-point" size={20} class="trouble__icon" />
  <p class="trouble__text" role="alert">{text}</p>
  <button type="button" class="btn-ghost btn-sm btn-icon trouble__close" aria-label={t(dict, 'common.close')} title={t(dict, 'common.close')} onclick={onclose}><Icon name="x" /></button>
</div>

<style>
  .trouble { flex: none; }
  .trouble :global(.trouble__icon) { color: var(--danger); }
  .trouble__text {
    flex: 1;
    min-width: 0;
    margin: 0;
    text-wrap: pretty;
  }
  .trouble__close {
    flex: none;
    margin-inline-end: -0.5rem;
  }
</style>
