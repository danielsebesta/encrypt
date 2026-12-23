<script lang="ts">
  import { onDestroy } from 'svelte';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import Steps from '../ui/Steps.svelte';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import { playFrames, sealFrame } from '../../lib/scramble';
  import { t } from '../../lib/t';

  let { dict }: { dict: Record<string, string> } = $props();

  let open = $state(false);
  let step = $state(0);
  let bytes = $state('');
  let locked = $state('');
  let cancel = () => {};

  const sample = $derived(t(dict, 'home.how.sample'));
  const steps = $derived(([1, 2, 3] as const).map((n) => ({ id: String(n) as '1' | '2' | '3', title: t(dict, `home.how.${n}.title`), sub: t(dict, `home.how.${n}.sub`), ready: true })));

  async function encryptSample(): Promise<Uint8Array> {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    return new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(sample)));
  }

  function show() {
    step = 0;
    bytes = '';
    open = true;
    void lockSample();
  }

  async function lockSample() {
    cancel();
    locked = sample;
    const sealed = btoa(String.fromCharCode(...(await encryptSample()))).slice(0, sample.length);
    if (prefersReducedMotion()) locked = sealed;
    else cancel = playFrames(350, (p) => { locked = sealFrame(sample, sealed, (p - 0.3) / 0.7); }, () => { locked = sealed; });
  }

  async function showBytes() {
    bytes = Array.from(await encryptSample(), (b) => b.toString(16).padStart(2, '0')).join(' ');
  }

  onDestroy(() => cancel());
</script>

<button type="button" class="btn-ghost flush-start how-open" onclick={show}><Icon name="play" />{t(dict, 'home.how.button')}</button>

<Modal bind:open {dict} title={t(dict, 'home.how.title')} initialFocus=".wizard__next">
  <Steps {dict} {steps} bind:step level={3} finishLabel={t(dict, 'common.done')} onfinish={() => { open = false; }}>
    {#snippet children(id)}
      <div class="how-visual">
        {#if id === '1'}
          <Icon name="lock" size={20} />
          <code>{locked}</code>
        {:else if id === '2'}
          {#if bytes}
            <code class="how-visual__bytes">{bytes}</code>
          {:else}
            <Icon name="eye-off" size={20} />
          {/if}
          <button type="button" class="btn-secondary btn-sm" onclick={showBytes}>{t(dict, bytes ? 'home.how.2.again' : 'home.how.2.example')}</button>
        {:else}
          <Icon name="lock-keyhole-open" size={20} />
          <code>{sample}</code>
        {/if}
      </div>
      {#if id === '3'}
        <a class="btn-link justify-self-start" href="/security">{t(dict, 'home.safe.more')}<Icon name="arrow-right" /></a>
      {/if}
    {/snippet}
  </Steps>
</Modal>
