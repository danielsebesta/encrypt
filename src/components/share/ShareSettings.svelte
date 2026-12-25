<script lang="ts">
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import PassphraseField from '../PassphraseField.svelte';
  import PasswordChecklist from '../PasswordChecklist.svelte';
  import Disclosure from '../ui/Disclosure.svelte';
  import Tabs from '../ui/Tabs.svelte';
  import RecipientPicker from './RecipientPicker.svelte';
  import ShareOptions from './ShareOptions.svelte';
  import { t } from '../../lib/t';
  import { generatePassphrase } from '../../lib/passphrase';
  import type { Contact } from '../../lib/contacts';
  import type { Card } from '../../lib/identity';
  import type { IdentityKind } from '../../lib/identityVault';
  import type { Retention } from '../../lib/retention';

  interface Props {
    dict: Record<string, string>;
    appMode?: boolean;
    /** `row` is the line under the Encrypt button, `dialog` what it opens. In the app the row unfolds instead and there is no dialog. */
    part: 'row' | 'dialog';
    summary: string;
    open?: boolean;
    moreOpen?: boolean;
    mode: 'link' | 'upload' | 'local';
    short: boolean;
    burnUnavailable: boolean;
    retention: Retention;
    effectiveRetention: Retention | null;
    burn: boolean;
    deadMan: boolean;
    unlockAt: string;
    unlockError: string;
    separate: boolean;
    protection: 'password' | 'contacts';
    password: string;
    passwordRevealed: boolean;
    passwordRules: { ok: boolean; label: string }[];
    passwordError: string;
    weakOk: boolean;
    recipientIds: string[];
    includeSelf: boolean;
    sign: boolean;
    keyPassword: string;
    contacts: Contact[];
    own: { kind: IdentityKind; card: Card } | null;
    recipientError: string;
  }

  let {
    dict,
    appMode = false,
    part,
    summary,
    open = $bindable(false),
    moreOpen = $bindable(false),
    mode,
    short,
    burnUnavailable,
    retention = $bindable(),
    effectiveRetention,
    burn = $bindable(),
    deadMan = $bindable(),
    unlockAt = $bindable(),
    unlockError,
    separate = $bindable(),
    protection = $bindable(),
    password = $bindable(),
    passwordRevealed = $bindable(),
    passwordRules,
    passwordError,
    weakOk = $bindable(),
    recipientIds = $bindable(),
    includeSelf = $bindable(),
    sign = $bindable(),
    keyPassword = $bindable(),
    contacts = $bindable(),
    own = $bindable(),
    recipientError,
  }: Props = $props();

  const forContacts = $derived(protection === 'contacts');
</script>

{#snippet settings()}
  <ShareOptions {dict} {mode} {short} {burnUnavailable} {unlockError} recipients={forContacts} bind:retention bind:burn bind:deadMan bind:unlockAt {effectiveRetention} />
  {#if !forContacts}
    <label class="check">
      <input type="checkbox" bind:checked={separate} />
      <span>{t(dict, 'common.send.preferSeparate')}</span>
    </label>
  {/if}
  <Disclosure title={t(dict, 'tools.shareForm.options.more')} bind:open={moreOpen}>
    <Tabs
      items={[{ id: 'password', label: t(dict, 'tools.shareForm.protection.password'), icon: 'key' }, { id: 'contacts', label: t(dict, 'tools.shareForm.protection.contacts'), icon: 'users' }]}
      bind:value={protection}
      label={t(dict, 'tools.shareForm.protection.label')}
      idBase="share-protection"
      variant="segmented"
    >
      {#if forContacts}
        <div class="rp-list">
          <RecipientPicker {dict} bind:selected={recipientIds} bind:includeSelf bind:sign bind:keyPassword bind:contacts bind:own error={recipientError} />
        </div>
      {:else}
        <div class="field">
          <label class="label" for="share-pass">{t(dict, 'tools.shareForm.passwordLabel')}<span class="label__required" aria-hidden="true">*</span></label>
          <PassphraseField
            {dict}
            id="share-pass"
            bind:value={password}
            bind:revealed={passwordRevealed}
            placeholder={t(dict, 'tools.shareForm.passwordPlaceholder')}
            describedby={passwordError ? 'share-pass-error share-pass-rules' : 'share-pass-rules'}
            invalid={!!passwordError}
            required
            generate={generatePassphrase}
          />
          {#if passwordError}
            <p id="share-pass-error" class="field-error" role="alert">{passwordError}</p>
          {/if}
          <PasswordChecklist id="share-pass-rules" label={t(dict, 'common.passwordRules')} rules={passwordRules} {dict} invalid={!!passwordError} filled={!!password} {password} bind:weakOk />
        </div>
      {/if}
    </Tabs>
    <ShareOptions part="more" {dict} {mode} {short} {burnUnavailable} {unlockError} recipients={forContacts} bind:retention bind:burn bind:deadMan bind:unlockAt {effectiveRetention} />
  </Disclosure>
{/snippet}

{#if part === 'dialog'}
  <Modal bind:open {dict} title={t(dict, 'tools.shareForm.options.title')} initialFocus="[data-share-done]">
    {@render settings()}
    {#snippet actions()}
      <button type="button" class="btn" data-share-done onclick={() => (open = false)}>{t(dict, 'common.done')}</button>
    {/snippet}
  </Modal>
{:else if appMode}
  <Disclosure title={summary} bind:open>
    {@render settings()}
  </Disclosure>
{:else}
  <button type="button" class="chip share-chip" aria-haspopup="dialog" aria-label="{t(dict, 'tools.shareForm.options.title')}: {summary}" onclick={() => (open = true)}>
    <Icon name="settings" /><span>{summary}</span>
  </button>
{/if}
