<script lang="ts">
  import { t } from '../../lib/t';
  import CopyButton from '../CopyButton.svelte';
  import Icon from '../Icon.svelte';
  import Fingerprint from '../ui/Fingerprint.svelte';

  interface Props {
    dict: Record<string, string>;
    name: string;
    /** Empty until there is a key: the card then shows forty dots where its digits will be. */
    print?: string;
    kind?: 'passkey' | 'password';
    /** The key has just arrived, so the dots become its digits. */
    reveal?: boolean;
    element?: HTMLElement;
  }

  let { dict, name, print = '', kind = 'password', reveal = false, element = $bindable() }: Props = $props();

  const DOTS = Array(8).fill('·····').join(' ');
</script>

<div class="key-card" class:key-card--empty={!print} bind:this={element}>
  <div>
    <p class="key-card__name" class:key-card__name--empty={!name} id="mk-card-name" tabindex="-1">{name || t(dict, 'keys.me.name')}</p>
    <p class="key-card__kind">
      {#if print}<Icon name={kind === 'passkey' ? 'fingerprint-pattern' : 'key'} />{t(dict, kind === 'passkey' ? 'keys.me.protectedPasskey' : 'keys.me.protectedPassword')}{:else}{t(dict, 'keys.me.noKeyYet')}{/if}
    </p>
  </div>
  {#if print}
    {#key print}<Fingerprint {dict} value={print} {reveal} />{/key}
  {:else}
    <div aria-hidden="true"><Fingerprint {dict} value={DOTS} /></div>
  {/if}
  <div class="key-card__foot">
    {#if print}
      <CopyButton text={print} label={t(dict, 'keys.me.copyPrint')} copiedLabel={t(dict, 'common.copied')} />
    {:else}
      {t(dict, 'keys.me.digitsLater')}
    {/if}
  </div>
</div>
