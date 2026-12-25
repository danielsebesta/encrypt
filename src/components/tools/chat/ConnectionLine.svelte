<script lang="ts">
  import { t } from '../../../lib/t';
  import type { LinkState } from '../../../lib/roomLink';
  import { arrive } from '../../../lib/motion';
  import Icon from '../../Icon.svelte';

  let { dict, link }: { dict: Record<string, string>; link: LinkState } = $props();
</script>

{#if link !== 'on'}
  <p class="link-line" class:link-line--back={link === 'back'} role="status" {@attach (node) => arrive(node, { y: 4 })}>
    <Icon name={link === 'back' ? 'check' : 'clock'} />
    <span>{t(dict, link === 'back' ? 'chat.linkBack' : link === 'offline' ? 'chat.linkOfflineHint' : 'chat.linkLostHint')}</span>
  </p>
{/if}

<style>
  .link-line {
    flex: none;
    margin: 0;
    display: flex;
    gap: 0.5rem;
    padding: 0.5rem var(--chat-pad);
    border-top: 1px solid var(--line-soft);
    font-size: 0.875rem;
    line-height: 1.25rem;
    color: var(--muted);
  }
  .link-line :global(.icon) {
    flex: none;
    margin-block-start: 2px;
  }
  .link-line--back { color: var(--accent-strong); }
</style>
