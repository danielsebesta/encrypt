<script lang="ts">
  import { t } from '../../../lib/t';
  import type { LinkState } from '../../../lib/roomLink';
  import { arrive } from '../../../lib/motion';
  import Icon from '../../Icon.svelte';

  let { dict, link }: { dict: Record<string, string>; link: LinkState } = $props();
</script>

{#if link === 'lost' || link === 'offline'}
  <p class="link-line" role="status" {@attach (node) => arrive(node, { y: 4 })}>
    <Icon name="clock" />
    <span>{t(dict, 'chat.linkLostHint')}</span>
  </p>
{/if}

<style>
  .link-line {
    flex: none;
    margin: 0;
    display: flex;
    gap: 0.5rem;
    padding: 0.5rem calc(var(--chat-pad) + 0.75rem) 0;
    font-size: 0.875rem;
    line-height: 1.25rem;
    color: var(--muted);
  }
  .link-line :global(.icon) {
    flex: none;
    margin-block-start: 2px;
  }
</style>
