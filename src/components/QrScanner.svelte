<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import { t } from '../lib/t';
  import { prefersReducedMotion } from '../lib/appPrefs';
  import { haptic } from '../lib/haptics';
  import { classifyQrText, readQr } from '../lib/qrScan';
  import { dropFiles } from './tools/dropFiles';
  import Button from './ui/Button.svelte';
  import Icon from './Icon.svelte';

  export let dict: Record<string, string>;
  /** The address of a share on this site, read from a code. */
  export let onfound: (href: string) => void;
  export let onclose: () => void;

  type Camera = 'starting' | 'on' | 'found' | 'none' | 'off';

  const key = (name: string) => `tools.decryptForm.scan.${name}`;
  const SNAP_MS = 180;

  let camera: Camera = 'starting';
  let reading = false;
  let error = '';
  let notice = '';
  let otherLink = '';
  let video: HTMLVideoElement | undefined;
  let fileInput: HTMLInputElement;
  let sideEl: HTMLElement;
  let stream: MediaStream | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gone = false;

  $: seeing = camera === 'starting' || camera === 'on' || camera === 'found';
  $: liveText = reading ? t(dict, key('reading')) : camera === 'found' ? t(dict, key('opening')) : camera === 'starting' ? t(dict, key('starting')) : notice ? t(dict, key(notice)) : '';

  function release() {
    clearTimeout(timer);
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    if (video) video.srcObject = null;
  }

  /** Without a camera there is nothing to be sorry for, there is just another way. Only a refusal and a fault are errors. */
  function giveUp(why: string, bad: boolean) {
    release();
    camera = bad ? 'off' : 'none';
    notice = bad ? '' : why;
    error = bad ? why : '';
    void tick().then(() => { if (document.activeElement === document.body) sideEl?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true }); });
  }

  function accept(text: string): boolean {
    const target = classifyQrText(text, location);
    if (target.kind === 'text') return false;
    if (target.kind === 'link') {
      release();
      camera = 'off';
      otherLink = target.url;
      return true;
    }
    clearTimeout(timer);
    const live = camera === 'on';
    if (live) {
      video?.pause();
      camera = 'found';
    }
    haptic('success');
    timer = setTimeout(() => { release(); onfound(target.href); }, live && !prefersReducedMotion() ? SNAP_MS : 0);
    return true;
  }

  async function openCamera() {
    error = notice = otherLink = '';
    if (!navigator.mediaDevices?.getUserMedia) return giveUp('unsupported', false);
    camera = 'starting';
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    } catch (e) {
      if (gone) return;
      const name = (e as DOMException | undefined)?.name;
      if (name === 'NotFoundError' || name === 'OverconstrainedError') giveUp('noCamera', false);
      else giveUp(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'cameraError', true);
      return;
    }
    if (gone || camera !== 'starting' || !video) {
      media.getTracks().forEach((track) => track.stop());
      return;
    }
    stream = media;
    video.srcObject = media;
    try {
      await video.play();
    } catch {}
    if (gone || !stream) return;
    camera = 'on';
    timer = setTimeout(scanFrame, 250);
  }

  async function scanFrame() {
    if (camera !== 'on' || !video) return;
    if (video.readyState >= 2) {
      try {
        const text = await readQr(video);
        if (text && camera === 'on') {
          if (accept(text)) return;
          notice = 'noLink';
        }
      } catch {
        if (!gone) giveUp('failed', true);
        return;
      }
    }
    if (camera === 'on' && !gone) timer = setTimeout(scanFrame, 200);
  }

  async function scanImage(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file || reading) return;
    error = otherLink = '';
    if (camera === 'on') notice = '';
    reading = true;
    let text: string | null = null;
    try {
      const bitmap = await createImageBitmap(file);
      try {
        text = await readQr(bitmap, 1600);
      } finally {
        bitmap.close();
      }
      if (gone) return;
      if (!text) error = 'notFound';
      else if (!accept(text)) error = 'noLink';
    } catch {
      error = 'failed';
    } finally {
      reading = false;
    }
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.preventDefault();
    onclose();
  }

  onMount(() => { void openCamera(); });
  onDestroy(() => { gone = true; release(); });
</script>

<svelte:window on:keydown={onKeydown} on:pagehide={() => { if (seeing) giveUp('paused', false); }} />

<div class="qr-scan" class:qr-scan--blind={!seeing} use:dropFiles={{ page: true }}>
  {#if seeing}
    <div class="qr-scan__view" class:qr-scan__view--found={camera === 'found'}>
      <video bind:this={video} playsinline muted aria-label={t(dict, key('preview'))}></video>
      {#if camera === 'starting'}<p class="qr-scan__wait"><span class="spinner" aria-hidden="true"></span>{t(dict, key('starting'))}</p>{/if}
      {#each ['nw', 'ne', 'se', 'sw'] as corner (corner)}<span class="qr-scan__corner qr-scan__corner--{corner}" aria-hidden="true"></span>{/each}
    </div>
  {/if}
  <div class="qr-scan__side" bind:this={sideEl}>
    <div>
      <h2 class="section-title">{t(dict, key(seeing ? 'aim' : 'image'))}</h2>
      <p class="hint">{t(dict, key('stays'))}{#if seeing}<span class="qr-scan__esc">{` ${t(dict, key('esc'))}`}</span>{/if}</p>
    </div>
    {#if notice}<p class="status">{t(dict, key(notice))}</p>{/if}
    {#if error}<p class="status status--error" role="alert">{t(dict, key(error))}</p>{/if}
    {#if otherLink}
      <div class="status status--warn" role="alert">
        <div class="min-w-0">
          <p>{t(dict, key('otherLink'))}</p>
          <a href={otherLink} rel="noopener noreferrer" class="link break-all font-medium text-current">{otherLink}</a>
        </div>
      </div>
    {/if}
    <div class="qr-scan__ways">
      <Button variant={seeing ? 'secondary' : 'primary'} icon="image" busy={reading} onclick={() => fileInput.click()}>{t(dict, key(seeing ? 'instead' : 'choose'))}</Button>
      {#if camera === 'off'}<Button variant="secondary" icon="scan" onclick={openCamera}>{t(dict, key(otherLink ? 'another' : 'retry'))}</Button>{/if}
    </div>
  </div>
  <p class="sr-only" role="status">{liveText}</p>
  <input bind:this={fileInput} type="file" accept="image/*" class="sr-only" tabindex="-1" aria-hidden="true" on:change={scanImage} />
</div>
