<script lang="ts">
  import MorphIcon from '../ui/MorphIcon.svelte';
  import Settle from '../ui/Settle.svelte';
  import { onDestroy, onMount, untrack } from 'svelte';
  import Icon from '../Icon.svelte';
  import Check from '../ui/Check.svelte';
  import TwoStepCopy from './TwoStepCopy.svelte';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import { copyText } from '../../lib/clipboard';
  import { QR_COLORS } from '../../lib/qrColors';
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
    /** Who can open it. Without it the place around the link has said so already. */
    note?: string;
    /** Words that go above the link when it is copied or shared. With them, the raw link stays out of sight. */
    intro?: (passwordFollows: boolean) => string;
    /** What the link was made from; it turns into the link once, on arrival. */
    sealFrom?: string;
    /** The last letter of the link has settled. */
    onsealed?: () => void;
    /** The link is on the clipboard, with the password in it or without. */
    oncopied?: () => void;
    /** The link that opens without asking was copied, shared or shown as a code. */
    onhanded?: () => void;
    appMode?: boolean;
    startQr?: boolean;
  }

  let { dict, id, one, plain, password = '', separate = $bindable(false), copyLabel, note = '', intro, sealFrom = '', onsealed, oncopied, onhanded, appMode = false, startQr = false }: Props = $props();

  // Bytes a code holds with 57 modules at level M, and with 113 at level L. Anything finer is hard to read from a screen.
  const QR_EASY = 213;
  const QR_MOST = 1171;

  let copied = $state(false);
  let canShare = $state(false);
  let touch = $state(false);
  let copyFailed = $state(false);
  let qrOpen = $state(untrack(() => startQr));
  let qrSvg = $state('');
  let sealing = $state(untrack(() => !!sealFrom.trim() && !separate));
  const settles = untrack(() => sealing);
  let copyTimer: ReturnType<typeof setTimeout> | undefined;

  const url = $derived(separate ? plain : one);
  const words = $derived(intro?.(separate && !!password) ?? '');
  const withWords = $derived(words && url ? `${words}\n\n${url}` : url);
  const compact = $derived(!!intro);
  // A row of an invitation has no room for a switch, and the sheets of the app have their own.
  const roomy = $derived(!compact && !appMode);
  const qrFits = $derived(url.length <= QR_MOST);
  const twoSteps = $derived(separate && !!password);
  const qrShown = $derived(qrOpen && qrFits && !!url && !(compact && twoSteps));
  const loadQr = () => import('qrcode');

  function sealed() {
    sealing = false;
    onsealed?.();
  }

  onMount(() => {
    touch = matchMedia('(pointer: coarse)').matches;
    try {
      canShare = typeof navigator.share === 'function' && (!navigator.canShare || navigator.canShare({ url: one || location.href }));
    } catch {}
    if (!settles || prefersReducedMotion()) sealed();
    void loadQr().catch(() => {});
  });

  onDestroy(() => clearTimeout(copyTimer));

  $effect(() => {
    const text = url;
    if (!qrShown) return;
    if (!separate) onhanded?.();
    qrSvg = '';
    void loadQr().then(async ({ default: QRCode }) => {
      const svg = await QRCode.toString(text, { type: 'svg', errorCorrectionLevel: text.length <= QR_EASY ? 'M' : 'L', margin: 1, width: 320, color: QR_COLORS });
      if (text === url) qrSvg = svg;
    }).catch(() => {});
  });

  async function copy() {
    if (!url) return;
    copyFailed = !(await copyText(withWords));
    if (copyFailed) return;
    clearTimeout(copyTimer);
    copied = true;
    copyTimer = setTimeout(() => { copied = false; }, 1500);
    if (!separate) onhanded?.();
    oncopied?.();
  }

  async function share() {
    try {
      const whole = !separate;
      await navigator.share(words ? { url, text: words } : { url });
      if (whole) onhanded?.();
    } catch {}
  }
</script>

{#snippet field()}
  <input {id} class="input input--mono" type="text" readonly value={url} aria-label={t(dict, 'common.send.link')} onfocus={(e) => e.currentTarget.select()} oncopy={() => { if (!separate) onhanded?.(); }} />
{/snippet}

{#snippet qrButton()}
  <button
    type="button"
    class={appMode ? 'app-sheet-btn app-sheet-btn--tonal' : compact ? 'btn-secondary btn-icon' : 'btn-ghost'}
    disabled={!url || !qrFits}
    aria-pressed={qrShown}
    aria-controls={qrShown ? `${id}-qr` : undefined}
    aria-describedby={qrFits ? undefined : `${id}-qr-long`}
    aria-label={compact ? t(dict, 'common.send.qr') : undefined}
    title={compact ? t(dict, 'common.send.qr') : undefined}
    onclick={() => { qrOpen = !qrOpen; }}
  ><Icon name="qr-code" size={compact ? 20 : 16} />{#if !compact}{t(dict, 'common.send.qr')}{/if}</button>
{/snippet}

<div class="handoff">
  {#if !compact || copyFailed}
    <div class="share-seal" class:share-seal--busy={sealing}>
      {#if settles}
        <Settle from={sealFrom} to={one} run ondone={sealed} children={field} />
      {:else}
        {@render field()}
      {/if}
    </div>
  {/if}

  {#if twoSteps}
    <TwoStepCopy {dict} {appMode} link={withWords} {password} startNote={roomy ? '' : t(dict, 'common.send.separateNote')} {oncopied} />
  {:else}
    <div class:handoff__main={compact}>
      <button type="button" class={appMode ? 'app-sheet-btn w-full' : 'btn btn-block'} data-handoff-copy disabled={!url} onclick={copy}>
        <MorphIcon done={copied} />{#key copied}<span class="swap-in">{copied ? t(dict, 'common.copied') : copyLabel}</span>{/key}
      </button>
      {#if compact}
        {#if canShare && touch}
          <button type="button" class={appMode ? 'app-sheet-btn app-sheet-btn--tonal' : 'btn-secondary btn-icon'} disabled={!url} onclick={share} aria-label={t(dict, 'common.shareLink')} title={t(dict, 'common.shareLink')}><Icon name="share-2" size={20} /></button>
        {/if}
        {@render qrButton()}
      {/if}
    </div>
  {/if}
  <span class="sr-only" role="status">{copied ? t(dict, 'common.copied') : ''}</span>

  {#if !compact}
    <div class="handoff__row" class:handoff__row--quiet={roomy}>
      {#if canShare}
        <button type="button" class={appMode ? 'app-sheet-btn app-sheet-btn--tonal' : 'btn-ghost'} disabled={!url} onclick={share}><Icon name="share-2" />{t(dict, 'common.send.share')}</button>
      {/if}
      {@render qrButton()}
    </div>
  {/if}
  {#if !qrFits && !(compact && twoSteps)}<p id="{id}-qr-long" class="hint">{t(dict, 'common.send.qrTooLong')}</p>{/if}

  {#if qrShown}
    <figure class="handoff__scan" id="{id}-qr">
      <div class="share-qr handoff__qr" role="img" aria-label={t(dict, 'common.send.qrAlt')}>{@html qrSvg}</div>
      <figcaption class="hint">{t(dict, 'common.send.qrScan')}</figcaption>
    </figure>
  {/if}

  {#if password && roomy}
    <div class="handoff__apart">
      {#if note && !separate}<p class="hint">{note}</p>{/if}
      <Check role="switch" label={t(dict, 'common.send.preferSeparate')} hint={t(dict, 'common.send.separateHint')} bind:checked={separate} />
    </div>
  {:else if password}
    <p class="hint handoff__note">
      {#if !separate}<span>{note || t(dict, 'common.send.oneNote')}</span>{/if}
      <button type="button" class="btn-link" onclick={() => { separate = !separate; }}>{t(dict, separate ? 'common.send.backToOne' : 'common.send.preferSeparate')}</button>
    </p>
  {:else if note}
    <p class="hint handoff__note">{note}</p>
  {/if}
</div>
