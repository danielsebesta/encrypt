<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Icon from '../Icon.svelte';
  import PassphraseField from '../PassphraseField.svelte';
  import LinkWithQr from '../share/LinkWithQr.svelte';
  import Disclosure from '../ui/Disclosure.svelte';
  import Field from '../ui/Field.svelte';
  import FileField from '../ui/FileField.svelte';
  import FormActions from '../ui/FormActions.svelte';
  import Menu from '../ui/Menu.svelte';
  import KeyCard from './KeyCard.svelte';
  import KeyDialog from './KeyDialog.svelte';
  import NewPassword from './NewPassword.svelte';
  import { focusFirstInvalid } from '../../lib/focusInvalid';
  import { cardLink, cleanName, fingerprint, forgetIdentityKeys, renameIdentity, type Card } from '../../lib/identity';
  import {
    createPasskeyIdentity, createPasswordIdentity, exportBackup, finishPasskeyIdentity, forgetIdentity, identityState, importBackup, looksLikeBackup,
    passkeyMaybe, renameStoredIdentity, restorePasskeyIdentity, unlockIdentity, updateIdentity, warmIdentity, type IdentityState,
  } from '../../lib/identityVault';
  import { pulse } from '../../lib/motion';
  import { t } from '../../lib/t';
  import { inAppShell, keyErrorText, refuseField, saveBytes, strongPassword } from './keysUi';

  let { dict, onchange }: { dict: Record<string, string>; onchange?: (card: Card | null) => void } = $props();

  type Dialog = '' | 'rename' | 'backup' | 'delete';
  const shell = inAppShell();

  let current = $state.raw<IdentityState | null>(null);
  let print = $state('');
  let link = $state('');
  let canPasskey = $state(false);
  let busy = $state('');
  let error = $state('');
  let dialog = $state<Dialog>('');
  let justMade = $state(false);
  let backupSaved = $state(false);
  let cardElement = $state<HTMLElement>();
  let setupForm = $state<HTMLFormElement>();
  let renameForm = $state<HTMLElement>();

  let name = $state('');
  let setup = $state<'choose' | 'password' | 'import'>('choose');
  let attempted = $state(false);
  let newPassword = $state('');
  let weakPasswordOk = $state(false);
  let importFile = $state<File | null>(null);
  let importPassword = $state('');
  let notBackup = $state.raw<File | null>(null);

  let renameValue = $state('');
  let unlockPassword = $state('');
  /** The password that has just been refused. The error leaves with the first letter that changes. */
  let refused = $state('');
  let backupPassword = $state('');
  let weakBackupOk = $state(false);

  const ready = $derived(current?.state === 'ready' ? current : null);
  const chosen = $derived(cleanName(name));
  const nameError = $derived(attempted && setup !== 'import' && !chosen ? t(dict, 'keys.error.nameRequired') : '');
  const fileError = $derived.by(() => {
    if (!attempted || setup !== 'import') return '';
    if (!importFile) return t(dict, 'keys.error.backupFile');
    return importFile === notBackup ? t(dict, 'keys.error.notBackup') : '';
  });
  const importError = $derived(passwordProblem(importPassword, 'keys.error.badBackup'));
  const unlockError = $derived(passwordProblem(unlockPassword, 'keys.error.wrongPassword'));
  const renameError = $derived(attempted && !cleanName(renameValue) ? t(dict, 'keys.error.nameRequired') : '');

  function passwordProblem(value: string, wrong: string): string {
    if (!attempted) return '';
    if (!value) return t(dict, 'common.error.password');
    return value === refused ? t(dict, wrong) : '';
  }

  async function refresh() {
    await warmIdentity();
    const next = await identityState();
    const card = next.state === 'ready' ? next.card : null;
    print = card ? await fingerprint(card) : '';
    link = card ? cardLink(card, location.origin) : '';
    current = next;
    onchange?.(card);
  }

  onMount(async () => {
    canPasskey = await passkeyMaybe();
    if (!canPasskey) setup = 'password';
    await refresh();
  });

  function begin(action: string) {
    busy = action;
    error = '';
  }

  function goTo(next: typeof setup) {
    setup = next;
    attempted = false;
    error = '';
    refused = '';
    notBackup = null;
    importFile = null;
    newPassword = importPassword = '';
  }

  async function showDialog(next: Dialog) {
    dialog = next;
    error = '';
    attempted = false;
    refused = '';
    unlockPassword = backupPassword = '';
    if (next === 'rename') renameValue = ready?.card.name ?? '';
  }

  function closed(which: Dialog) {
    if (dialog === which) dialog = '';
    unlockPassword = backupPassword = '';
    attempted = false;
    error = '';
  }

  async function arrived() {
    justMade = true;
    await refresh();
    goTo(canPasskey ? 'choose' : 'password');
    await tick();
    if (ready) document.getElementById('mk-card-name')?.focus();
  }

  async function createWithPasskey() {
    if (busy) return;
    attempted = true;
    if (!chosen) return focusFirstInvalid(setupForm);
    begin('passkey');
    try {
      const label = t(dict, 'keys.passkeyAccount').replace('{name}', chosen);
      const result = await createPasskeyIdentity(name, label);
      if (result === 'ok' || result === 'pending') await arrived();
      else error = keyErrorText(dict, result);
    } finally {
      busy = '';
    }
  }

  async function finishSetup() {
    if (busy) return;
    begin('finish');
    try {
      const result = await finishPasskeyIdentity();
      if (result === 'ok') await arrived();
      else error = keyErrorText(dict, result);
    } finally {
      busy = '';
    }
  }

  async function restore() {
    if (busy) return;
    begin('restore');
    try {
      const result = await restorePasskeyIdentity(chosen);
      if (result === 'ok') await arrived();
      else error = keyErrorText(dict, result);
    } finally {
      busy = '';
    }
  }

  async function createWithPassword() {
    if (busy) return;
    attempted = true;
    if (!chosen || (!strongPassword(newPassword) && !(weakPasswordOk && newPassword))) return focusFirstInvalid(setupForm);
    begin('password');
    try {
      await createPasswordIdentity(name, newPassword);
      await arrived();
    } catch {
      error = keyErrorText(dict, 'failed');
    } finally {
      busy = '';
    }
  }

  async function importKey() {
    if (busy) return;
    attempted = true;
    refused = '';
    notBackup = null;
    if (!importFile || !importPassword) return focusFirstInvalid(setupForm);
    begin('import');
    try {
      const bytes = new Uint8Array(await importFile.arrayBuffer());
      if (!looksLikeBackup(bytes)) {
        notBackup = importFile;
        return focusFirstInvalid(setupForm);
      }
      if (!(await importBackup(bytes, importPassword))) {
        refused = importPassword;
        await tick();
        return refuseField('mk-import-password');
      }
      await arrived();
    } catch {
      error = keyErrorText(dict, 'failed');
    } finally {
      busy = '';
    }
  }

  function submitSetup(event: SubmitEvent) {
    event.preventDefault();
    if (setup === 'choose') void createWithPasskey();
    else if (setup === 'password') void createWithPassword();
    else void importKey();
  }

  async function wrongUnlock(id: string) {
    refused = unlockPassword;
    await tick();
    refuseField(id);
  }

  async function saveRename() {
    if (busy || !ready) return;
    attempted = true;
    refused = '';
    if (!cleanName(renameValue) || (ready.kind === 'password' && !unlockPassword)) return focusFirstInvalid(renameForm);
    begin('rename');
    try {
      const unlocked = await unlockIdentity(unlockPassword || undefined);
      if ('error' in unlocked) {
        if (unlocked.error === 'none') await refresh();
        if (unlocked.error === 'wrong-password') await wrongUnlock('mk-unlock');
        else error = keyErrorText(dict, unlocked.error);
        return;
      }
      const renamed = await renameIdentity(unlocked.identity, renameValue);
      forgetIdentityKeys(unlocked.identity);
      if (!(await renameStoredIdentity(renamed.card.bytes))) {
        await refresh();
        error = keyErrorText(dict, 'none');
        return;
      }
      await refresh();
      dialog = '';
      await tick();
      pulse(cardElement);
    } catch {
      error = keyErrorText(dict, 'failed');
    } finally {
      busy = '';
    }
  }

  async function updateKey(event: SubmitEvent) {
    event.preventDefault();
    if (busy || current?.state !== 'outdated') return;
    const { kind } = current;
    attempted = true;
    refused = '';
    if (kind === 'password' && !unlockPassword) return focusFirstInvalid(setupForm);
    begin('update');
    try {
      const result = await updateIdentity(kind === 'password' ? unlockPassword : undefined);
      if ('error' in result) {
        if (result.error === 'none') await refresh();
        if (result.error === 'wrong-password') await wrongUnlock('mk-update-password');
        else error = keyErrorText(dict, result.error);
        return;
      }
      unlockPassword = '';
      await arrived();
    } catch {
      error = keyErrorText(dict, 'failed');
    } finally {
      busy = '';
    }
  }

  async function downloadBackup() {
    if (busy || !ready) return;
    if (ready.kind === 'passkey') {
      attempted = true;
      if (!strongPassword(backupPassword) && !(weakBackupOk && backupPassword)) {
        document.getElementById('mk-backup-password')?.focus();
        return;
      }
    }
    begin('backup');
    try {
      const result = await exportBackup(ready.kind === 'passkey' ? backupPassword : undefined);
      if (!(result instanceof Uint8Array)) {
        if (result.error === 'none') await refresh();
        error = keyErrorText(dict, result.error);
        return;
      }
      saveBytes(result, 'encrypt-click-key.encryptkey');
      backupSaved = true;
      if (dialog === 'backup') dialog = '';
    } catch {
      error = keyErrorText(dict, 'failed');
    } finally {
      busy = '';
    }
  }

  // A key behind a password already is its own backup file; one behind a passkey first needs a password for the file.
  function askForBackup() {
    if (ready?.kind === 'passkey') void showDialog('backup');
    else void downloadBackup();
  }

  async function deleteKey() {
    if (busy) return;
    begin('delete');
    try {
      if (!(await forgetIdentity()).ok) {
        error = t(dict, 'keys.error.deleteUnconfirmed');
        return;
      }
      dialog = '';
      justMade = backupSaved = false;
      await refresh();
    } catch {
      error = keyErrorText(dict, 'failed');
    } finally {
      busy = '';
    }
  }
</script>

{#snippet problem()}
  {#if error}<p class="status status--error" role="alert">{error}</p>{/if}
{/snippet}

{#snippet alreadyHave()}
  <Disclosure title={t(dict, 'keys.me.have')}>
    <div class="flex flex-wrap gap-2 *:flex-auto *:whitespace-nowrap">
      {#if canPasskey}
        <button type="button" class="btn-secondary" aria-busy={busy === 'restore'} disabled={!!busy && busy !== 'restore'} onclick={restore}><Icon name="rotate-ccw-key" />{t(dict, 'keys.me.restore')}</button>
      {/if}
      <button type="button" class="btn-secondary" disabled={!!busy} onclick={() => goTo('import')}><Icon name="upload" />{t(dict, 'keys.me.import')}</button>
    </div>
  </Disclosure>
{/snippet}

<section class="panel stack" aria-labelledby="mk-title" aria-busy={current === null}>
  {#if !shell || !dialog}
    <div class="-my-1 flex min-h-8 items-center justify-between gap-2">
      <h2 class="section-title" id="mk-title">{t(dict, 'keys.me.title')}</h2>
      {#if ready}
        <Menu class="key-card-menu" label={t(dict, 'keys.options').replace('{name}', t(dict, 'keys.me.title'))}>
          {#snippet children(close)}
            <button type="button" role="menuitem" class="menu__item" onclick={() => { close(); void showDialog('rename'); }}><Icon name="pencil" />{t(dict, 'keys.me.rename')}</button>
            <button type="button" role="menuitem" class="menu__item" onclick={() => { close(); askForBackup(); }}><Icon name="download" />{t(dict, 'keys.me.backup')}</button>
            <div class="menu__sep" role="separator"></div>
            <button type="button" role="menuitem" class="menu__item menu__item--danger" onclick={() => { close(); void showDialog('delete'); }}><Icon name="trash" />{t(dict, 'keys.me.delete')}</button>
          {/snippet}
        </Menu>
      {/if}
    </div>

    {#if current?.state === 'outdated'}
      <p class="status status--warn">{t(dict, 'keys.me.outdated')}</p>
      <form class="stack" novalidate bind:this={setupForm} onsubmit={updateKey}>
        {#if current.kind === 'password'}
          <Field label={t(dict, 'keys.me.passwordLabel')} error={unlockError} id="mk-update-password" required>
            {#snippet children(control)}
              <PassphraseField {dict} mode="enter" id={control.id} bind:value={unlockPassword} describedby={control['aria-describedby']} invalid={!!unlockError} required />
            {/snippet}
          </Field>
        {/if}
        <FormActions back={t(dict, 'keys.me.delete')} onback={() => showDialog('delete')} disabled={!!busy}>
          <button type="submit" class="btn" aria-busy={busy === 'update'}><Icon name={current.kind === 'passkey' ? 'fingerprint-pattern' : 'key'} />{t(dict, 'keys.me.update')}</button>
        </FormActions>
        {#if !dialog}{@render problem()}{/if}
      </form>
    {:else}
      <div class="key-card-setting">
        <KeyCard {dict} name={ready ? ready.card.name || '–' : current?.state === 'pending' ? current.name : chosen} {print} kind={ready?.kind} reveal={justMade} bind:element={cardElement} />

        {#if current === null}
          <div class="key-card-setting__wait"><span class="sr-only" role="status">{t(dict, 'common.working')}</span></div>
        {:else if current.state === 'none'}
          <form class="stack content-start" novalidate bind:this={setupForm} onsubmit={submitSetup}>
            {#if setup === 'import'}
              <FileField {dict} id="mk-import-file" label={t(dict, 'keys.me.importFile')} accept=".encryptkey" bind:file={importFile} error={fileError} />
              <Field label={t(dict, 'keys.me.importPassword')} error={importError} id="mk-import-password" required>
                {#snippet children(control)}
                  <PassphraseField {dict} mode="enter" id={control.id} bind:value={importPassword} describedby={control['aria-describedby']} invalid={!!importError} required />
                {/snippet}
              </Field>
              <FormActions back={t(dict, 'common.back')} onback={() => goTo(canPasskey ? 'choose' : 'password')} disabled={!!busy}>
                <button type="submit" class="btn" aria-busy={busy === 'import'}>{t(dict, 'keys.me.import')}</button>
              </FormActions>
            {:else}
              <p class="hint">{t(dict, 'keys.me.makeLead')}</p>
              <Field label={t(dict, 'keys.me.name')} error={nameError} id="mk-name" required>
                {#snippet children(control)}
                  <input class="input" type="text" maxlength="40" autocomplete="nickname" bind:value={name} {...control} />
                {/snippet}
              </Field>
              {#if setup === 'password'}
                <NewPassword {dict} id="mk-password" label={t(dict, 'keys.me.passwordLabel')} hint={t(dict, 'keys.me.passwordHint')} bind:value={newPassword} {attempted} bind:weakOk={weakPasswordOk} />
                <FormActions back={canPasskey ? t(dict, 'common.back') : ''} onback={() => goTo('choose')} disabled={!!busy}>
                  <button type="submit" class="btn" aria-busy={busy === 'password'}><Icon name="key" />{t(dict, 'keys.me.createWithPassword')}</button>
                </FormActions>
                {#if !canPasskey}{@render alreadyHave()}{/if}
              {:else}
                <div class="grid gap-2">
                  <div class="form-actions">
                    <button type="button" class="btn-secondary" disabled={!!busy} onclick={() => goTo('password')}>{t(dict, 'keys.me.createPassword')}</button>
                    <button type="submit" class="btn" aria-busy={busy === 'passkey'} disabled={!!busy && busy !== 'passkey'}><Icon name="fingerprint-pattern" />{t(dict, 'keys.me.createPasskey')}</button>
                  </div>
                  <p class="hint">{t(dict, 'keys.me.passkeyHint')}</p>
                </div>
                {@render alreadyHave()}
              {/if}
            {/if}
            {@render problem()}
          </form>
        {:else if current.state === 'pending'}
          <div class="stack content-start">
            <p class="text-sm">{t(dict, 'keys.me.pending')}</p>
            <FormActions back={t(dict, 'keys.me.startOver')} onback={deleteKey} disabled={!!busy}>
              <button type="button" class="btn" aria-busy={busy === 'finish'} onclick={finishSetup}><Icon name="fingerprint-pattern" />{t(dict, 'keys.me.finish')}</button>
            </FormActions>
            {@render problem()}
          </div>
        {:else}
          <div class="stack content-start">
            <div class="grid gap-3">
              <p class="hint" role="status">{#if justMade}<strong class="font-medium text-text">{t(dict, 'keys.me.made')}</strong>{' '}{/if}{t(dict, 'keys.me.cardHint')}</p>
              <LinkWithQr {dict} url={link} />
            </div>
            {#if backupSaved}
              <p class="facts border-t border-line-soft pt-4" role="status"><span><Icon name="check" class="text-accent" />{t(dict, ready?.kind === 'passkey' ? 'keys.me.backupSavedOwn' : 'keys.me.backupSaved')}</span></p>
            {:else if ready?.kind === 'password'}
              <div class="grid gap-3 border-t border-line-soft pt-4">
                <p class="hint">{t(dict, 'keys.me.backupWarn')}</p>
                <button type="button" class="btn-secondary justify-self-start max-sm:justify-self-stretch" aria-busy={busy === 'backup'} onclick={askForBackup}><Icon name="download" />{t(dict, 'keys.me.backup')}</button>
              </div>
            {/if}
            {#if !dialog}{@render problem()}{/if}
          </div>
        {/if}
      </div>
    {/if}
  {/if}

  <KeyDialog open={dialog === 'rename'} {dict} title={t(dict, 'keys.me.renameTitle')} busy={busy === 'rename'} onsubmit={saveRename} onclose={() => closed('rename')}>
    <div class="stack" bind:this={renameForm}>
      <Field label={t(dict, 'keys.me.name')} error={renameError} id="mk-rename" required>
        {#snippet children(control)}
          <input class="input" type="text" maxlength="40" autocomplete="nickname" bind:value={renameValue} {...control} />
        {/snippet}
      </Field>
      {#if ready?.kind === 'password'}
        <Field label={t(dict, 'keys.me.passwordLabel')} error={unlockError} id="mk-unlock" required>
          {#snippet children(control)}
            <PassphraseField {dict} mode="enter" id={control.id} bind:value={unlockPassword} describedby={control['aria-describedby']} invalid={!!unlockError} required />
          {/snippet}
        </Field>
      {/if}
      {@render problem()}
    </div>
    {#snippet actions()}
      <button type="submit" class="btn" aria-busy={busy === 'rename'}>{t(dict, 'keys.me.renameSave')}</button>
    {/snippet}
  </KeyDialog>

  <KeyDialog open={dialog === 'backup'} {dict} title={t(dict, 'keys.me.backup')} description={t(dict, 'keys.me.backupHint')} busy={busy === 'backup'} onsubmit={downloadBackup} onclose={() => closed('backup')}>
    <NewPassword {dict} id="mk-backup-password" label={t(dict, 'keys.me.backupPassword')} bind:value={backupPassword} attempted={attempted && dialog === 'backup'} bind:weakOk={weakBackupOk} />
    {@render problem()}
    {#snippet actions()}
      <button type="submit" class="btn" aria-busy={busy === 'backup'}><Icon name="download" />{t(dict, 'keys.me.backup')}</button>
    {/snippet}
  </KeyDialog>

  <KeyDialog
    open={dialog === 'delete'}
    {dict}
    role="alertdialog"
    tone="danger"
    icon="trash"
    title={t(dict, 'keys.me.deleteTitle')}
    description={t(dict, 'keys.me.deleteText')}
    busy={busy === 'delete'}
    initialFocus="[data-cancel]"
    onclose={() => closed('delete')}
  >
    {#if current && current.state !== 'none' && current.state !== 'pending' && current.kind === 'passkey'}<p class="hint">{t(dict, 'keys.me.deletePasskeyNote')}</p>{/if}
    {#if backupSaved}
      <p class="facts" role="status"><span><Icon name="check" class="text-accent" />{t(dict, ready?.kind === 'passkey' ? 'keys.me.backupSavedOwn' : 'keys.me.backupSaved')}</span></p>
    {:else if ready}
      <button type="button" class="btn-secondary justify-self-start max-sm:justify-self-stretch" aria-busy={busy === 'backup'} onclick={askForBackup}><Icon name="download" />{t(dict, 'keys.me.backup')}</button>
    {/if}
    {@render problem()}
    {#snippet actions()}
      <button type="button" class="btn-secondary" data-cancel disabled={busy === 'delete'} onclick={() => { dialog = ''; }}>{t(dict, 'keys.me.keep')}</button>
      <button type="button" class={shell ? 'btn-secondary text-danger!' : 'btn-danger'} aria-busy={busy === 'delete'} onclick={deleteKey}><Icon name="trash" />{t(dict, 'keys.me.delete')}</button>
    {/snippet}
  </KeyDialog>
</section>
