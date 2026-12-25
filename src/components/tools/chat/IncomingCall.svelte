<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from '../../../lib/t';
  import { arrive, ring } from '../../../lib/motion';
  import Icon from '../../Icon.svelte';

  interface Props {
    dict: Record<string, string>;
    appMode?: boolean;
    name: string;
    face: string;
    onjoin: () => void;
    ondismiss: () => void;
  }

  let { dict, appMode = false, name, face, onjoin, ondismiss }: Props = $props();

  const CALLING_MS = 30_000;
  let calling = $state(true);
  onMount(() => {
    const timer = setTimeout(() => { calling = false; }, CALLING_MS);
    return () => clearTimeout(timer);
  });
  const title = $derived(t(dict, calling ? 'chat.callFrom' : 'chat.callWith').replace('{name}', name));
</script>

{#if appMode}
  <div class="app-incoming" role="alertdialog" aria-label={t(dict, 'chat.callIncoming')}>
    <div class="chat-avatar app-incoming__avatar" style="background: {face}" aria-hidden="true"></div>
    <p class="app-incoming__label">{t(dict, 'chat.callIncoming')}</p>
    <p class="app-incoming__name">{name}</p>
    <div class="app-incoming__actions">
      <div class="app-incoming__choice">
        <button type="button" class="btn-danger btn-icon app-incoming__btn app-incoming__btn--decline" onclick={ondismiss} aria-label={t(dict, 'chat.callDecline')}><Icon name="phone-off" size={20} /></button>
        <span aria-hidden="true">{t(dict, 'chat.callDecline')}</span>
      </div>
      <div class="app-incoming__choice">
        <button type="button" class="btn btn-icon app-incoming__btn app-incoming__btn--accept" onclick={onjoin} aria-label={t(dict, 'chat.callAccept')}><span class="incoming__phone" {@attach (node) => ring(node)}><Icon name="phone" size={20} /></span></button>
        <span aria-hidden="true">{t(dict, 'chat.callAccept')}</span>
      </div>
    </div>
  </div>
{:else}
  <section class="room-strip incoming" aria-label={t(dict, 'chat.callIncoming')} {@attach (node) => arrive(node, { y: -8 })}>
    <div class="incoming__who chat-call-banner__meta" role={calling ? 'alert' : undefined}>
      <span class="avatar incoming__face" style="background: {face}" aria-hidden="true"></span>
      <p class="room-strip__title incoming__title">{title}</p>
    </div>
    <button type="button" class="btn btn-sm incoming__join" onclick={onjoin}><span class="incoming__phone" {@attach (node) => ring(node)}><Icon name="phone" /></span>{t(dict, 'chat.callJoin')}</button>
    <button type="button" class="btn-ghost btn-sm btn-icon incoming__close" aria-label={t(dict, 'chat.callDismiss')} title={t(dict, 'chat.callDismiss')} onclick={ondismiss}><Icon name="x" /></button>
  </section>
{/if}

<style>
  .incoming { flex: none; }
  .incoming__who {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }
  .incoming__face { --avatar-size: 1.5rem; }
  .incoming__title {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .incoming__phone { display: grid; }
  .incoming__join { flex: none; }
  .incoming__close {
    flex: none;
    margin-inline-end: -0.5rem;
  }
</style>
