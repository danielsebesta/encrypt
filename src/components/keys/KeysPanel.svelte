<script lang="ts">
  import { onMount } from 'svelte';
  import MyKey from './MyKey.svelte';
  import Contacts from './Contacts.svelte';
  import Icon from '../Icon.svelte';
  import { inAppShell } from './keysUi';
  import { tApp } from '../../lib/t';
  import type { Card } from '../../lib/identity';
  import { dropIdentityCache } from '../../lib/identityVault';
  import { watchDeviceWipe } from '../../lib/appWipe';

  let { dict }: { dict: Record<string, string> } = $props();

  /** Undefined until the first look into the storage, so that a card is not judged before we know our own. */
  let ownCard = $state.raw<Card | null | undefined>();
  let incoming = $state.raw<{ text: string } | null>(null);
  let wiped = $state(false);

  function takeHash() {
    const hash = location.hash.slice(1);
    if (!hash) return;
    incoming = { text: hash };
    history.replaceState(null, '', location.pathname + location.search);
  }

  function dropKeys() {
    dropIdentityCache();
    ownCard = null;
    incoming = null;
    wiped = true;
  }

  onMount(() => {
    const stopWatching = watchDeviceWipe(dropKeys);
    takeHash();
    window.addEventListener('hashchange', takeHash);
    return () => {
      stopWatching();
      window.removeEventListener('hashchange', takeHash);
    };
  });
</script>

<div class="grid gap-6">
  {#if !wiped}
    <MyKey {dict} onchange={(card) => { if (!wiped) ownCard = card; }} />
    <Contacts {dict} {ownCard} {incoming} />
  {/if}
  <ul class="facts"><li class="items-start!"><Icon name="lock" class="mt-0.5" />{tApp(dict, 'keys.storageNote', inAppShell())}</li></ul>
</div>
