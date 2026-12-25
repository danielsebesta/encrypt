<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from '../Icon.svelte';
  import PassphraseField from '../PassphraseField.svelte';
  import Check from '../ui/Check.svelte';
  import Field from '../ui/Field.svelte';
  import { t } from '../../lib/t';
  import { listContacts, type Contact } from '../../lib/contacts';
  import { dropIdentityCache, identityState, warmIdentity, type IdentityKind } from '../../lib/identityVault';
  import { getWipeEpoch, watchDeviceWipe, wipedSince } from '../../lib/appWipe';
  import { RECIPIENT_SLOTS } from '../../lib/recipientEnvelope';
  import type { Card } from '../../lib/identity';

  export let dict: Record<string, string>;
  export let selected: string[] = [];
  export let includeSelf = true;
  export let sign = true;
  export let keyPassword = '';
  export let error = '';
  export let contacts: Contact[] = [];
  export let own: { kind: IdentityKind; card: Card } | null = null;

  /** The app has a sheet for keys and contacts; the site opens the page. */
  export let onkeys: (() => void) | undefined = undefined;
  export let keysOpen = false;

  let loaded = false;
  let wasOpen = false;

  $: {
    if (wasOpen && !keysOpen) void load();
    wasOpen = keysOpen;
  }

  async function load() {
    const epoch = getWipeEpoch();
    await warmIdentity();
    const [state, list] = await Promise.all([identityState(), listContacts()]);
    if (wipedSince(epoch)) return;
    own = state.state === 'ready' ? { kind: state.kind, card: state.card } : null;
    contacts = list;
    selected = selected.filter((id) => list.some((c) => c.id === id));
    loaded = true;
  }

  function dropKeys() {
    dropIdentityCache();
    contacts = [];
    own = null;
    selected = [];
    keyPassword = '';
  }

  onMount(() => {
    const stopWatching = watchDeviceWipe(dropKeys);
    void load();
    const onVisible = () => { if (document.visibilityState === 'visible') void load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopWatching();
      document.removeEventListener('visibilitychange', onVisible);
    };
  });

  $: count = selected.length + (own && includeSelf ? 1 : 0);
  $: full = count >= RECIPIENT_SLOTS;
  $: keyError = count ? error : '';
  $: unverified = contacts.filter((c) => selected.includes(c.id) && !c.verified);

  function toggle(id: string, on: boolean) {
    selected = on ? [...selected.filter((s) => s !== id), id] : selected.filter((s) => s !== id);
  }
</script>

{#snippet manage(quiet: boolean, text: string)}
  {#if onkeys}
    <button type="button" class={quiet ? 'btn-link justify-self-start' : 'btn-secondary justify-self-start'} on:click={onkeys}><Icon name="user-key" />{text}</button>
  {:else}
    <!-- In a tab of its own: what is written in the form stays, and the list is read again on the way back. -->
    <a href="/keys" target="_blank" rel="noopener" class={quiet ? 'btn-link justify-self-start' : 'btn-secondary justify-self-start'}><Icon name="user-key" />{text}</a>
  {/if}
{/snippet}

{#if !loaded}
  <p class="hint" role="status">{t(dict, 'common.working')}</p>
{:else if !contacts.length && !own}
  <div class="grid gap-3">
    <div>
      <p class="font-medium text-text">{t(dict, 'tools.shareForm.recipients.emptyTitle')}</p>
      <p class="hint">{t(dict, 'tools.shareForm.recipients.empty')}</p>
    </div>
    {@render manage(false, t(dict, 'tools.shareForm.recipients.add'))}
    {#if error}<p class="field-error" role="alert">{t(dict, 'tools.shareForm.recipients.addFirst')}</p>{/if}
  </div>
{:else}
  <div class="grid gap-3">
    <fieldset class="grid" aria-describedby={error && !count ? 'rp-error' : count ? 'rp-count' : undefined}>
      <legend class="sr-only">{t(dict, 'tools.shareForm.recipients.label')}</legend>
      <div class="rp-people">
        {#each contacts as contact (contact.id)}
          {@const on = selected.includes(contact.id)}
          <label class="person">
            <input type="checkbox" checked={on} disabled={!on && full} on:change={(event) => toggle(contact.id, event.currentTarget.checked)} />
            <span class="person__text">
              <span class="person__name">{contact.name}</span>
              <span class="person__sub" class:rp-unverified={!contact.verified}>{t(dict, contact.verified ? 'keys.contact.verified' : 'keys.contact.unverified')}</span>
            </span>
          </label>
        {/each}
        {#if own}
          <label class="person">
            <input type="checkbox" bind:checked={includeSelf} disabled={!includeSelf && full} />
            <span class="person__text"><span class="person__name">{t(dict, 'tools.shareForm.recipients.self')}</span></span>
          </label>
        {/if}
      </div>
    </fieldset>
    {#if error && !count}
      <p id="rp-error" class="field-error" role="alert">{error}</p>
    {:else if count && contacts.length > 1}
      <p id="rp-count" class="hint">{t(dict, 'tools.shareForm.recipients.count').replace('{count}', String(count)).replace('{max}', String(RECIPIENT_SLOTS))}</p>
    {/if}
    {#if unverified.length}
      <p class="status status--warn">{t(dict, 'tools.shareForm.recipients.unverified').replace('{names}', unverified.map((c) => c.name).join(', '))}</p>
    {/if}

    {#if own}
      <Check label={t(dict, 'tools.shareForm.recipients.sign').replace('{name}', own.card.name || '–')} hint={t(dict, sign ? 'tools.shareForm.recipients.signHint' : 'tools.shareForm.recipients.anonymousHint')} bind:checked={sign} />
      {#if sign && own.kind === 'password'}
        <Field id="rp-key-password" label={t(dict, 'keys.me.passwordLabel')} error={keyError} required>
          {#snippet children(control)}
            <PassphraseField {dict} mode="enter" id={control.id} bind:value={keyPassword} autocomplete="off" describedby={control['aria-describedby']} invalid={!!keyError} required />
          {/snippet}
        </Field>
      {:else if keyError}
        <p class="field-error" role="alert">{keyError}</p>
      {/if}
    {:else}
      <p class="hint">{t(dict, 'tools.shareForm.recipients.noKey')}</p>
    {/if}
    {@render manage(true, t(dict, contacts.length ? 'tools.shareForm.recipients.manage' : 'tools.shareForm.recipients.add'))}
  </div>
{/if}
