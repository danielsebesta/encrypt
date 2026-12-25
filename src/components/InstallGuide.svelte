<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { QR_COLORS } from '../lib/qrColors';
  import { pulse } from '../lib/motion';
  import type { IconName } from '../lib/iconManifest';
  import { t } from '../lib/t';
  import CopyButton from './CopyButton.svelte';
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';
  import Disclosure from './ui/Disclosure.svelte';

  type Device = 'iosSafari' | 'iosOther' | 'androidChrome' | 'androidSamsung' | 'androidFirefox' | 'desktop';
  type Platform = 'ios' | 'android';

  let { dict, appHref = '/app' }: { dict: Record<string, string>; appHref?: string } = $props();

  let device = $state<Device | null>(null);
  let installed = $state(false);
  /** Installed a moment ago from this browser tab, so the page itself does not run as the app. */
  let justInstalled = $state(false);
  let canInstall = $state(false);
  let installing = $state(false);
  let pageUrl = $state('');
  let qrSvg = $state('');
  let panel = $state<HTMLElement>();

  const steps: Record<Exclude<Device, 'desktop'>, string[]> = {
    iosSafari: ['install.guide.iosSafari.1', 'install.guide.iosSafari.2', 'install.guide.iosSafari.3'],
    iosOther: ['install.guide.iosOther.1', 'install.guide.iosOther.2', 'install.guide.iosOther.3'],
    androidChrome: ['install.guide.androidChrome.1', 'install.guide.androidChrome.2', 'install.guide.openFromIcon'],
    androidSamsung: ['install.guide.androidSamsung.1', 'install.guide.androidSamsung.2', 'install.guide.openFromIcon'],
    androidFirefox: ['install.guide.androidFirefox.1', 'install.guide.androidFirefox.2', 'install.guide.openFromIcon'],
  };
  const platforms: Record<Platform, { icon: IconName; steps: string[] }> = {
    ios: { icon: 'apple', steps: ['install.ios.1', 'install.ios.2', 'install.ios.3'] },
    android: { icon: 'android', steps: ['install.android.1', 'install.android.2', 'install.android.3'] },
  };
  const other = $derived<Platform>(device?.startsWith('ios') ? 'android' : 'ios');

  function detect(): Device {
    const ua = navigator.userAgent || '';
    const touchMac = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
    if (/iPhone|iPad|iPod/.test(ua) || touchMac) {
      return /CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(ua) ? 'iosOther' : 'iosSafari';
    }
    if (/Android/.test(ua)) {
      if (/SamsungBrowser/.test(ua)) return 'androidSamsung';
      if (/Firefox|Fennec/.test(ua)) return 'androidFirefox';
      return 'androidChrome';
    }
    return 'desktop';
  }

  function markInstallable() {
    canInstall = typeof (window as any).__pwaInstall === 'function';
  }

  async function settled() {
    if (installed) return;
    installed = justInstalled = true;
    canInstall = false;
    await tick();
    pulse(panel);
  }

  async function install() {
    const run = (window as any).__pwaInstall as (() => Promise<string>) | undefined;
    if (!run || installing) return;
    installing = true;
    const outcome = await run();
    installing = false;
    canInstall = false;
    if (outcome === 'accepted') await settled();
  }

  onMount(() => {
    installed = (navigator as { standalone?: boolean }).standalone === true || matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches;
    device = detect();
    pageUrl = location.origin + location.pathname;
    markInstallable();
    window.addEventListener('pwa-installable', markInstallable);
    window.addEventListener('appinstalled', settled);
    if (device === 'desktop') {
      import('qrcode')
        .then(({ default: QRCode }) => QRCode.toString(pageUrl, { type: 'svg', errorCorrectionLevel: 'M', margin: 1, width: 168, color: QR_COLORS }))
        .then((svg) => { qrSvg = svg; })
        .catch(() => {});
    }
    return () => {
      window.removeEventListener('pwa-installable', markInstallable);
      window.removeEventListener('appinstalled', settled);
    };
  });
</script>

{#snippet list(keys: string[])}
  <ol class="install-steps">
    {#each keys as key (key)}<li>{t(dict, key)}</li>{/each}
  </ol>
{/snippet}

{#snippet head(icon: IconName, title: string, text: string)}
  <div class="install-now__head">
    <span class="icon-tile icon-tile--accent"><Icon name={icon} size={20} /></span>
    <div>
      <h2 id="install-now-title" class="section-title">{title}</h2>
      <p class="hint">{text}</p>
    </div>
  </div>
{/snippet}

{#if !device}
  <section class="install-now panel install-now--pending" role="status" aria-busy="true" aria-label={t(dict, 'common.working')}>
    <div class="install-now__head">
      <span class="install-now-pending__tile" aria-hidden="true"></span>
      <div class="install-now-pending__copy">
        <span class="install-now-pending__line install-now-pending__line--title"></span>
        <span class="install-now-pending__line"></span>
      </div>
    </div>
    <div class="install-now-pending__steps" aria-hidden="true">
      <span class="install-now-pending__line"></span>
      <span class="install-now-pending__line"></span>
      <span class="install-now-pending__line install-now-pending__line--short"></span>
    </div>
  </section>
{:else if installed}
  <section bind:this={panel} class="install-now panel" aria-labelledby="install-now-title">
    {@render head('check', t(dict, justInstalled ? 'install.guide.doneTitle' : 'install.guide.installedTitle'), t(dict, justInstalled ? 'install.guide.openFromIcon' : 'install.guide.installedText'))}
    <div class="actions">
      <a class="btn" href={appHref}>{t(dict, 'install.guide.openApp')}</a>
    </div>
  </section>
{:else if device === 'desktop'}
  <section class="install-now install-now--qr panel" aria-labelledby="install-now-title">
    <div class="install-now__qr" role="img" aria-label={t(dict, 'install.guide.qrAlt')} aria-busy={!qrSvg}>{@html qrSvg}</div>
    <div>
      <h2 id="install-now-title" class="section-title">{t(dict, 'install.guide.desktop.title')}</h2>
      <p class="install-now__text">{t(dict, 'install.guide.desktop.text')}</p>
      {#if canInstall}
        <div class="install-now__here">
          <Button variant="secondary" icon="download" busy={installing} onclick={install}>{t(dict, 'install.guide.title')}</Button>
        </div>
      {/if}
    </div>
  </section>
{:else}
  <section class="install-now panel" aria-labelledby="install-now-title">
    {@render head('smartphone', t(dict, 'install.guide.title'), t(dict, 'install.guide.detected').replace('{device}', t(dict, `install.guide.device.${device}`)))}
    {#if canInstall}
      <div class="install-now__ready">
        <Button icon="download" busy={installing} onclick={install}>{t(dict, 'install.guide.button')}</Button>
        <p class="install-now__text">{t(dict, 'install.guide.ready')}</p>
      </div>
    {:else}
      {#if device === 'iosOther'}
        <div class="install-now__ready">
          <CopyButton variant="primary" text={pageUrl} label={t(dict, 'install.guide.copyForSafari')} copiedLabel={t(dict, 'common.copied')} errorLabel={t(dict, 'common.uploadChallenge.retry')} />
        </div>
      {/if}
      {@render list(steps[device])}
    {/if}
  </section>
{/if}

{#if !installed}
  {#if device && device !== 'desktop'}
    <Disclosure title={t(dict, `install.${other}.instead`)} class="install-other">
      {@render list(platforms[other].steps)}
    </Disclosure>
  {:else}
    <section class="install-manual" aria-labelledby="install-manual-title">
      <h2 id="install-manual-title" class="section-title">{t(dict, 'install.manual.title')}</h2>
      <div class="install-guides">
        {#each Object.entries(platforms) as [id, platform] (id)}
          <section class="install-guide panel" aria-labelledby="install-{id}">
            <h3 id="install-{id}" class="install-guide__title">
              <span class="icon-tile"><Icon name={platform.icon} size={20} /></span>
              {t(dict, `install.${id}.title`)}
            </h3>
            {@render list(platform.steps)}
          </section>
        {/each}
      </div>
    </section>
  {/if}
{/if}
