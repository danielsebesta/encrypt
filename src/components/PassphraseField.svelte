<script lang="ts">
  import MorphIcon from './ui/MorphIcon.svelte';
  import Reel from './ui/Reel.svelte';
  import { t } from '../lib/t';
  import Icon from './Icon.svelte';
  import { copyText } from '../lib/clipboard';
  import { onDestroy, onMount } from 'svelte';

  export let dict: Record<string, string>;
  export let id: string;
  export let value = '';
  export let placeholder = '';
  export let describedby: string | undefined = undefined;
  export let invalid = false;
  export let required = false;
  export let generate: () => string;

  /** Stays readable, also while someone types their own. The eye still hides it. */
  export let plain = false;
  export let revealed = plain;

  let shownByUser = false;
  let copied = false;
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;

  const SPIN_MS = 280;
  let decoding = false;
  let decodeTimer: ReturnType<typeof setTimeout> | undefined;
  let seen = value;

  function stopDecode() {
    clearTimeout(decodeTimer);
    decoding = false;
  }

  function motionAllowed() {
    return !matchMedia('(prefers-reduced-motion: reduce)').matches && document.documentElement.dataset.appReduceMotion !== '1';
  }

  function decodeAll() {
    stopDecode();
    if (!motionAllowed()) return;
    decoding = true;
    decodeTimer = setTimeout(stopDecode, SPIN_MS);
  }

  $: if (typeof window !== 'undefined' && value !== seen) {
    const appeared = value && !typed;
    seen = value;
    typed = false;
    if (appeared) {
      revealed = true;
      shownByUser = false;
      decodeAll();
    } else if (!value) stopDecode();
  }

  let typed = false;

  function useGenerated() {
    value = generate();
  }

  function hideWhileEditing() {
    typed = true;
    stopDecode();
    if (!shownByUser && !plain) revealed = false;
  }

  onMount(() => {
    if (value) decodeAll();
  });

  onDestroy(stopDecode);

  async function copyValue() {
    if (!value) return;
    copied = await copyText(value);
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => { copied = false; }, 1500);
  }
</script>

<div class="passphrase">
  <div class="passphrase__field">
    <input
      {id}
      class="input"
      class:passphrase__input--decoding={decoding}
      type={revealed ? 'text' : 'password'}
      bind:value
      on:input
      on:input={hideWhileEditing}
      {placeholder}
      autocomplete="off"
      autocapitalize="off"
      spellcheck="false"
      data-lpignore="true"
      data-1p-ignore
      data-bwignore="true"
      aria-describedby={describedby}
      aria-invalid={invalid ? 'true' : undefined}
      aria-required={required || undefined}
    />
    {#if decoding}
      {#key value}<span class="passphrase__decode" aria-hidden="true"><Reel text={value} onmount /></span>{/key}
    {/if}
  </div>
  <button
    type="button"
    class="btn-ghost btn-sm btn-icon"
    on:click={() => { revealed = !revealed; shownByUser = revealed; }}
    aria-label={t(dict, 'common.showPassword')}
    aria-pressed={revealed}
    aria-controls={id}
    title={t(dict, revealed ? 'common.hidePassword' : 'common.showPassword')}
  >
    <Icon name={revealed ? 'eye-off' : 'eye'} />
  </button>
  <button
    type="button"
    class="btn-ghost btn-sm btn-icon"
    disabled={!value}
    on:click={copyValue}
    aria-label={t(dict, 'common.copy')}
    title={t(dict, copied ? 'common.copied' : 'common.copy')}
  >
    <MorphIcon done={copied} />
  </button>
  <span class="sr-only" role="status">{copied ? t(dict, 'common.copied') : ''}</span>
  <button
    type="button"
    class="btn-ghost btn-sm btn-icon"
    on:click={useGenerated}
    aria-label={t(dict, 'common.generatePassphrase')}
    title={t(dict, 'common.generatePassphrase')}
  >
    <Icon name="dices" />
  </button>
</div>

<style>
  .passphrase__field { position: relative; flex: 1; min-width: 0; display: flex; }
  .passphrase__field :global(.input) { flex: 1; }
  .passphrase__input--decoding { color: transparent !important; -webkit-text-fill-color: transparent; }
  .passphrase__decode :global(.reel__strip) { color: var(--accent); }
  .passphrase__decode { position: absolute; inset: 0; display: flex; align-items: center; padding: 0 0.75rem; font-family: var(--font-mono, monospace); font-size: 1rem; color: var(--accent); white-space: nowrap; overflow: hidden; pointer-events: none; }
</style>
