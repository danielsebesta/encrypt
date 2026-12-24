<script lang="ts">
  import { onMount } from 'svelte';
  import MyKey from './MyKey.svelte';
  import Contacts from './Contacts.svelte';
  import { t } from '../../lib/t';
  import type { Card } from '../../lib/identity';
  import { dropIdentityCache } from '../../lib/identityVault';
  import { watchDeviceWipe } from '../../lib/appWipe';

  export let dict: Record<string, string>;

  let ownCard: Card | null = null;
  let incoming = '';
  let wiped = false;

  function takeHash() {
    const hash = location.hash.slice(1);
    if (!hash) return;
    incoming = hash;
    history.replaceState(null, '', location.pathname + location.search);
  }

  function dropKeys() {
    dropIdentityCache();
    ownCard = null;
    incoming = '';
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

<div class="stack gap-8">
  {#if !wiped}
    <MyKey {dict} on:change={(event) => { ownCard = event.detail; }} />
    <Contacts {dict} {ownCard} {incoming} />
  {/if}
  <p class="hint">{t(dict, 'keys.storageNote')}</p>
</div>
