<script lang="ts">
  import MorphIcon from '../ui/MorphIcon.svelte';
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import Icon from '../Icon.svelte';
  import TwoStepCopy from './TwoStepCopy.svelte';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import { copyText } from '../../lib/clipboard';
  import { QR_COLORS } from '../../lib/qrColors';
  import { playFrames, sealFrame } from '../../lib/scramble';
  import { t } from '../../lib/t';

  interface Props {
    dict: Record<string, string>;
    id: string;
    /** Opens with one click: the password travels after `#`. */
    one: string;
    /** Asks for the password. Equal to `one` when there is none. */
    plain: string;
    password?: string;
    separate?: boolean;
    copyLabel: string;
    note?: string;
    /** Words that go above the link when it is copied or shared. With them, the raw link stays out of sight. */
    intro?: (passwordFollows: boolean) => string;
    /** What the link was made from; it turns into the link once, on arrival. */
    sealFrom?: string;
    appMode?: boolean;
    startQr?: boolean;
  }

  let { dict, id, one, plain, password = '', separate = $bindable(false), copyLabel, note = '', intro, sealFrom = '', appMode = false, startQr = false }: Props = $props();

  const SEAL_MS = 350;
  const SEAL_HOLD = 0.17;
  const SEAL_CHARS = 64;

  let copied = $state(false);
  let canShare = $state(false);
  let touch = $state(false);
  let copyFailed = $state(false);
  let qrOpen = $state(untrack(() => startQr));
  let qrSvg = $state('');
  let qrBack = $state<HTMLButtonElement>();
  let qrButton = $state<HTMLButtonElement>();
  let sealText = $state('');
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let cancelSeal = () => {};

  const url = $derived(separate ? plain : one);
  const words = $derived(intro?.(separate && !!password) ?? '');
  const withWords = $derived(words && url ? `${words}\n\n${url}` : url);
  const compact = $derived(!!intro);

  onMount(() => {
    touch = matchMedia('(pointer: coarse)').matches;
    try {
      canShare = typeof navigator.share === 'function' && (!navigator.canShare || navigator.canShare({ url: one || location.href }));
    } catch {}
    const from = sealFrom.trim().split('\n')[0].slice(0, SEAL_CHARS);
    if (!from || separate || prefersReducedMotion()) return;
    const target = one.slice(0, SEAL_CHARS);
    cancelSeal = playFrames(SEAL_MS, (p) => { sealText = sealFrame(from, target, (p - SEAL_HOLD) / (1 - SEAL_HOLD)); }, () => { sealText = ''; });
  });

  onDestroy(() => {
    clearTimeout(copyTimer);
    cancelSeal();
  });

  $effect(() => {
    const text = url;
    qrSvg = '';
    if (!qrOpen || !text) return;
    void import('qrcode').then(async ({ default: QRCode }) => {
      for (const errorCorrectionLevel of ['M', 'L'] as const) {
        try {
          const svg = await QRCode.toString(text, { type: 'svg', errorCorrectionLevel, margin: 1, width: 320, color: QR_COLORS });
          if (text === url) qrSvg = svg;
          return;
        } catch {}
      }
    });
  });

  async function toggleQr(next: boolean) {
    qrOpen = next;
    await tick();
    (next ? qrBack : qrButton)?.focus();
  }

  async function copy() {
    if (!url) return;
    copyFailed = !(await copyText(withWords));
    if (copyFailed) return;
    clearTimeout(copyTimer);
    copied = true;
    copyTimer = setTimeout(() => { copied = false; }, 1500);
  }

  async function share() {
    try {
      await navigator.share(words ? { url, text: words } : { url });
    } catch {}
  }
</script>

<div class="handoff">
  {#if qrOpen}
    <div class="share-qr handoff__qr" role="img" aria-label={t(dict, 'common.send.qrAlt')}>{@html qrSvg}</div>
    <button type="button" class={appMode ? 'app-sheet-btn app-sheet-btn--tonal w-full' : 'btn-secondary btn-block'} bind:this={qrBack} onclick={() => toggleQr(false)}><Icon name="chevron-left" />{t(dict, 'common.send.backToLink')}</button>
  {:else}
  {#if !compact || copyFailed}
  <div class="share-seal">
    <input {id} class="input input--mono" class:share-seal__input--busy={!!sealText} type="text" readonly value={url} aria-label={t(dict, 'common.send.link')} />
    {#if sealText}<span class="share-seal__text" aria-hidden="true">{sealText}</span>{/if}
  </div>
  {/if}

  {#if separate && password}
    <TwoStepCopy {dict} {appMode} link={withWords} {password} />
  {:else}
    <div class:handoff__main={compact}>
      <button type="button" class={appMode ? 'app-sheet-btn w-full' : 'btn btn-block'} data-handoff-copy disabled={!url} onclick={copy}>
        <MorphIcon done={copied} />{#key copied}<span class="swap-in">{copied ? t(dict, 'common.copied') : copyLabel}</span>{/key}
      </button>
      {#if compact}
        {#if canShare && touch}
          <button type="button" class={appMode ? 'app-sheet-btn app-sheet-btn--tonal' : 'btn-secondary btn-icon'} disabled={!url} onclick={share} aria-label={t(dict, 'common.shareLink')} title={t(dict, 'common.shareLink')}><Icon name="share-2" size={20} /></button>
        {/if}
        <button type="button" class={appMode ? 'app-sheet-btn app-sheet-btn--tonal' : 'btn-secondary btn-icon'} bind:this={qrButton} disabled={!url} onclick={() => toggleQr(true)} aria-label={t(dict, 'common.send.qr')} title={t(dict, 'common.send.qr')}><Icon name="qr-code" size={20} /></button>
      {/if}
    </div>
  {/if}
  <span class="sr-only" role="status">{copied ? t(dict, 'common.copied') : ''}</span>

  {#if !compact}
  <div class="handoff__row">
    {#if canShare}
      <button type="button" class={appMode ? 'app-sheet-btn app-sheet-btn--tonal' : 'btn-secondary'} disabled={!url} onclick={share}><Icon name="share-2" />{t(dict, 'common.shareLink')}</button>
    {/if}
    <button type="button" class={appMode ? 'app-sheet-btn app-sheet-btn--tonal' : 'btn-secondary'} bind:this={qrButton} disabled={!url} onclick={() => toggleQr(true)}><Icon name="qr-code" />{t(dict, 'common.send.qr')}</button>
  </div>
  {/if}

  {#if password}
    <p class="hint handoff__note">
      {separate ? t(dict, 'common.send.separateNote') : note || t(dict, 'common.send.oneNote')}
      <button type="button" class="btn-link" onclick={() => { separate = !separate; }}>{t(dict, separate ? 'common.send.backToOne' : 'common.send.preferSeparate')}</button>
    </p>
  {:else if note}
    <p class="hint handoff__note">{note}</p>
  {/if}
  {/if}
</div>
