<script lang="ts">
  import { onMount } from 'svelte';
  import { QR_COLORS } from '../../lib/qrColors';
  import { t } from '../../lib/t';
  import CopyButton from '../CopyButton.svelte';
  import Icon from '../Icon.svelte';
  import KeyDialog from '../keys/KeyDialog.svelte';
  import { inAppShell } from '../keys/keysUi';

  interface Props {
    dict: Record<string, string>;
    /** A card link is far too long to read, so it is copied, shared or scanned, never shown. */
    url: string;
  }

  let { dict, url }: Props = $props();

  const shell = inAppShell();
  let qrOpen = $state(false);
  let qrSvg = $state('');
  let canShare = $state(false);

  onMount(() => {
    try {
      canShare = matchMedia('(pointer: coarse)').matches && typeof navigator.share === 'function' && (!navigator.canShare || navigator.canShare({ url }));
    } catch {}
  });

  $effect(() => {
    const text = url;
    qrSvg = '';
    if (!qrOpen || !text) return;
    void import('qrcode').then(async ({ default: QRCode }) => {
      try {
        const svg = await QRCode.toString(text, { type: 'svg', errorCorrectionLevel: 'L', margin: 1, width: 400, color: QR_COLORS });
        if (text === url) qrSvg = svg;
      } catch {}
    });
  });

  async function share() {
    try {
      await navigator.share({ url });
    } catch {}
  }
</script>

{#if !shell || !qrOpen}
  <div class="grid gap-2">
    <CopyButton text={url} variant="primary" block label={t(dict, 'keys.me.copyCard')} copiedLabel={t(dict, 'common.copied')} />
    <div class="flex gap-2 *:flex-1">
      <button type="button" class="btn-secondary" onclick={() => { qrOpen = true; }}><Icon name="qr-code" />{t(dict, 'keys.qr')}</button>
      {#if canShare}
        <button type="button" class="btn-secondary" onclick={share}><Icon name="share-2" />{t(dict, 'keys.me.share')}</button>
      {/if}
    </div>
  </div>
{/if}
<KeyDialog open={qrOpen} {dict} size="md" title={t(dict, 'keys.qrTitle')} description={t(dict, 'keys.qrHint')} onclose={() => { qrOpen = false; }}>
  <div class="share-qr key-card-qr" role="img" aria-label={t(dict, 'keys.qrAlt')}>{@html qrSvg}</div>
</KeyDialog>
