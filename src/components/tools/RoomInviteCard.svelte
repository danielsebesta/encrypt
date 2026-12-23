<script lang="ts">
  import { QR_COLORS } from '../../lib/qrColors';
  import { onMount, onDestroy } from 'svelte';
  import { t } from '../../lib/t';
  import Icon from '../Icon.svelte';
  import { copyText } from '../../lib/clipboard';
  import { withRoomKey } from '../../lib/roomLinkKey';
  import Tabs from '../ui/Tabs.svelte';
  import TwoStepCopy from '../share/TwoStepCopy.svelte';

  export let dict: Record<string, string>;
  export let title = '';
  export let url = '';
  export let password = '';
  export let onDismiss: (() => void) | null = null;
  export let appMode = false;
  export let plain = false;

  let qrSvg = '';
  let qrFor = '';
  let canShare = false;
  let qrOpen = false;
  let copiedInvite = false;
  let copyTimers: ReturnType<typeof setTimeout>[] = [];

  let mode: 'one' | 'separate' = 'one';
  $: inviteUrl = url && password && mode === 'one' ? withRoomKey(url, password) : url;

  function sharePayload(): ShareData {
    return { url: inviteUrl || url, text: t(dict, 'chat.inviteCard.shareText') };
  }

  onMount(() => {
    if (typeof navigator.share !== 'function') return;
    try {
      canShare = !navigator.canShare || navigator.canShare(sharePayload());
    } catch {
      canShare = false;
    }
  });

  async function renderQr(text: string) {
    qrFor = text;
    qrSvg = '';
    if (!text) return;
    try {
      const { default: QRCode } = await import('qrcode');
      for (const errorCorrectionLevel of ['M', 'L'] as const) {
        try {
          const svg = await QRCode.toString(text, {
            type: 'svg',
            errorCorrectionLevel,
            margin: 1,
            width: 220,
            color: QR_COLORS,
          });
          if (qrFor === text) qrSvg = svg;
          return;
        } catch {}
      }
    } catch {
      qrSvg = '';
    }
  }

  $: if (inviteUrl !== qrFor) void renderQr(inviteUrl);

  onDestroy(() => {
    for (const timer of copyTimers) clearTimeout(timer);
    copyTimers = [];
  });

  async function copyInvite() {
    if (!inviteUrl || !(await copyText(inviteUrl))) return;
    copiedInvite = true;
    copyTimers.push(setTimeout(() => { copiedInvite = false; }, 1500));
  }

  async function share() {
    if (!url || !canShare || typeof navigator.share !== 'function') return;
    try {
      await navigator.share(sharePayload());
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
    }
  }
</script>

<div class="invite-card" class:panel={!appMode && !plain} class:invite-card--web={!appMode} class:invite-card--plain={plain} class:invite-card--app={appMode}>
  {#if title || onDismiss}
  <div class="invite-card__head">
    <div class="min-w-0 flex-1">
      {#if title}
        <h2 class="invite-card__title">{title}</h2>
      {/if}
    </div>
    {#if onDismiss}
      <div class="invite-card__actions">
        <button type="button" class={appMode ? 'app-icon-btn' : 'btn-ghost btn-sm btn-icon'} on:click={() => onDismiss?.()} aria-label={t(dict, 'chat.inviteCard.dismiss')} title={t(dict, 'chat.inviteCard.dismiss')}>
          <Icon name="x" />
        </button>
      </div>
    {/if}
  </div>
  {/if}

  {#if qrSvg}
    {#if !appMode}
      <button type="button" class="btn-secondary btn-sm invite-card__qr-toggle" aria-expanded={qrOpen} aria-controls="invite-card-qr" on:click={() => { qrOpen = !qrOpen; }}>
        <Icon name="qr-code" />
        <span class="truncate">{t(dict, qrOpen ? 'chat.inviteCard.hideQr' : 'chat.inviteCard.showQr')}</span>
      </button>
    {/if}
    <div id="invite-card-qr" class="share-qr invite-card__qr" class:invite-card__qr--folded={!appMode && !qrOpen} role="img" aria-label={t(dict, 'chat.inviteCard.qrAlt')}>{@html qrSvg}</div>
  {/if}

  <div class="invite-card__body">
    {#if password}
      <Tabs
        items={[{ id: 'one', label: t(dict, 'common.send.one'), icon: 'link' }, { id: 'separate', label: t(dict, 'common.send.separate'), icon: 'key' }]}
        bind:value={mode}
        label={t(dict, 'common.send.how')}
        variant="segmented"
        panelClass="invite-card__panel"
      >
        <p class="invite-card__note">{t(dict, mode === 'one' ? 'chat.inviteCard.oneLink' : 'chat.inviteCard.separateHint')}</p>
      </Tabs>
    {:else}
      <p class="invite-card__note">{t(dict, 'chat.inviteNoPassword')}</p>
    {/if}

    {#if password && mode === 'separate'}
      <TwoStepCopy {dict} {appMode} link={url} {password} />
    {:else}
      <div class="invite-card__share">
        {#if canShare}
          <button type="button" class={appMode ? 'app-sheet-btn w-full' : 'btn btn-block'} on:click={share} disabled={!url}>
            <Icon name="share-2" />
            <span class="invite-card__share-label">{t(dict, 'chat.inviteCard.share')}</span>
          </button>
        {/if}
        <button type="button" class={appMode ? (canShare ? 'app-sheet-btn app-sheet-btn--tonal w-full' : 'app-sheet-btn w-full') : canShare ? 'btn-secondary btn-block' : 'btn btn-block'} on:click={() => copyInvite()} disabled={!url}>
          <Icon name={copiedInvite ? 'check' : 'copy'} />
          <span class="invite-card__share-label">{copiedInvite ? t(dict, 'common.copied') : t(dict, 'chat.inviteCard.copyInvite')}</span>
        </button>
      </div>
    {/if}
    <span class="sr-only" role="status">{copiedInvite ? t(dict, 'common.copied') : ''}</span>
  </div>
</div>

<style>
  .invite-card {
    min-width: 0;
    padding: 0.75rem;
    text-align: left;
  }
  .invite-card--plain {
    padding: 0 0 1.25rem;
  }
  .invite-card__head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 0.5rem;
    margin-bottom: 0.75rem;
  }
  .invite-card__title {
    font-size: 1rem;
    font-weight: 600;
    color: var(--text);
    word-break: break-word;
  }
  .invite-card__note {
    font-size: 0.875rem;
    line-height: 1.4;
    color: var(--muted);
    text-wrap: pretty;
  }
  .invite-card__body {
    display: grid;
    gap: 0.75rem;
    min-width: 0;
  }
  .invite-card__actions {
    display: flex;
    align-items: center;
    gap: 0.125rem;
    flex-shrink: 0;
  }
  .invite-card__qr {
    align-self: start;
    margin-bottom: 0.75rem;
  }
  .invite-card__share {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 0.5rem;
    min-width: 0;
  }
  .invite-card--web .invite-card__share-label {
    min-width: 0;
    overflow-wrap: anywhere;
    text-wrap: balance;
  }
  .invite-card__qr-toggle {
    display: none;
    margin-bottom: 0.5rem;
    max-width: 100%;
  }
  @media (min-width: 640px) and (min-height: 480px) {
    .invite-card--web {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      column-gap: 1.25rem;
      align-content: start;
    }
    .invite-card--web > * {
      grid-column: 1;
    }
    .invite-card--web > .invite-card__head {
      grid-column: 1 / -1;
    }
    .invite-card--web > .invite-card__qr {
      grid-column: 2;
      grid-row: 2 / span 4;
      margin: 0;
    }
    .invite-card--plain > .invite-card__qr {
      grid-row: 1 / span 4;
    }
  }
  @media (max-width: 399px), (max-height: 479px) {
    .invite-card--web {
      display: flex;
      flex-direction: column;
    }
    .invite-card--web .invite-card__qr-toggle {
      display: inline-flex;
      order: 1;
      align-self: flex-start;
      margin: 0.25rem 0 0;
    }
    .invite-card--web .invite-card__qr {
      order: 1;
      margin: 0.5rem 0 0;
    }
    .invite-card--web .invite-card__qr--folded {
      display: none;
    }
  }
</style>
