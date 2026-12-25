<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import Icon from '../Icon.svelte';
  import PassphraseField from '../PassphraseField.svelte';
  import Field from '../ui/Field.svelte';
  import FileField from '../ui/FileField.svelte';
  import Fingerprint from '../ui/Fingerprint.svelte';
  import Menu from '../ui/Menu.svelte';
  import MorphIcon from '../ui/MorphIcon.svelte';
  import KeyDialog from './KeyDialog.svelte';
  import NewPassword from './NewPassword.svelte';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import {
    addContact, deleteContact, exportContacts, findContact, importContacts, listContacts, looksLikeContactsFile, MAX_CONTACTS, updateContact, type Contact,
  } from '../../lib/contacts';
  import { focusFirstInvalid } from '../../lib/focusInvalid';
  import { cardFromInput, cleanName, fingerprint, sameKeys, type Card } from '../../lib/identity';
  import { pulse } from '../../lib/motion';
  import { t } from '../../lib/t';
  import { inAppShell, refuseField, saveBytes, strongPassword } from './keysUi';

  interface Props {
    dict: Record<string, string>;
    ownCard?: Card | null;
    /** What stood behind # in the address, a new object every time. */
    incoming?: { text: string } | null;
  }

  let { dict, ownCard, incoming = null }: Props = $props();

  type Dialog = '' | 'card' | 'rename' | 'delete' | 'export' | 'import';
  type Opened = { card: Card; print: string; contact: Contact | null; own: boolean; clash: Contact | null };
  const shell = inAppShell();

  let contacts = $state.raw<Contact[]>([]);
  let loaded = $state(false);
  let dialog = $state<Dialog>('');
  let busy = $state('');
  let error = $state('');
  let notice = $state<{ text: string; ok: boolean } | null>(null);
  let host = $state('');

  let draft = $state('');
  let draftError = $state('');

  let opened = $state.raw<Opened | null>(null);
  let step = $state<'look' | 'compare' | 'differ'>('look');
  let visit = $state(0);
  let allTicked = $state(false);
  let openedName = $state('');
  let settled = '';

  let subject = $state.raw<Contact | null>(null);
  let attempted = $state(false);
  let editName = $state('');

  let exportPassword = $state('');
  let weakOk = $state(false);
  let importFile = $state<File | null>(null);
  let importPassword = $state('');
  let importForm = $state<HTMLElement>();
  let notContacts = $state.raw<File | null>(null);
  let refused = $state('');

  const nameOf = (name: string) => name || t(dict, 'keys.card.unnamed');
  const named = (key: string, name: string) => t(dict, key).replace('{name}', () => nameOf(name));

  const openedAs = $derived(opened?.contact?.name ?? opened?.card.name ?? '');
  const cardTitle = $derived.by(() => {
    if (!opened) return '';
    if (step === 'compare') return named('keys.card.compareTitle', openedAs);
    if (step === 'differ') return t(dict, 'keys.card.differTitle');
    if (opened.own) return t(dict, 'keys.card.own');
    return opened.contact ? nameOf(openedAs) : named('keys.card.saveTitle', openedAs);
  });
  const cardText = $derived(step === 'compare' ? t(dict, 'keys.card.compareText') : step === 'differ' ? t(dict, opened?.contact ? 'keys.card.differSaved' : 'keys.card.differNew') : '');
  const nameError = $derived(attempted && !cleanName(openedName) && !opened?.card.name ? t(dict, 'keys.error.nameRequired') : '');
  const editError = $derived(attempted && !cleanName(editName) ? t(dict, 'keys.error.nameRequired') : '');
  const fileError = $derived.by(() => {
    if (!attempted) return '';
    if (!importFile) return t(dict, 'keys.contacts.fileMissing');
    return importFile === notContacts ? t(dict, 'keys.contacts.notFile') : '';
  });
  const importError = $derived.by(() => {
    if (!attempted) return '';
    if (!importPassword) return t(dict, 'common.error.password');
    return importPassword === refused ? t(dict, 'keys.contacts.badFile') : '';
  });

  async function load() {
    contacts = await listContacts();
    loaded = true;
  }

  onMount(() => {
    host = location.host;
    void load();
  });

  function show(next: Dialog) {
    dialog = next;
    attempted = false;
    error = '';
    notice = null;
    refused = '';
    notContacts = null;
    importFile = null;
    exportPassword = importPassword = '';
  }

  function closed(which: Dialog) {
    if (dialog === which) dialog = '';
    attempted = false;
    error = '';
    exportPassword = importPassword = '';
    if (settled) void showRow(settled);
    settled = '';
  }

  /** What has just been settled is a row in the list, so the list says it. */
  async function showRow(id: string) {
    await tick();
    const row = document.getElementById(`kc-${id}`);
    if (!row) return;
    row.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    row.querySelector<HTMLElement>('.person__main')?.focus({ preventScroll: true });
    pulse(row);
  }

  async function look(card: Card, compare = false) {
    const contact = await findContact(card);
    const print = await fingerprint(card);
    show('card');
    opened = { card, print, contact, own: !!ownCard && sameKeys(card, ownCard), clash: null };
    openedName = card.name;
    step = 'look';
    if (compare) startComparing();
  }

  async function openCard(input: string): Promise<boolean> {
    const card = await cardFromInput(input);
    if (!card) return false;
    await look(card);
    return true;
  }

  $effect(() => {
    const next = incoming;
    if (!loaded || ownCard === undefined || !next) return;
    untrack(() => void openIncoming(next));
  });
  let taken: object | null = null;
  async function openIncoming(next: { text: string }) {
    if (next === taken) return;
    taken = next;
    if (!(await openCard(next.text)) && next.text.length > 100) draftError = t(dict, 'keys.contacts.invalid');
  }

  async function submitDraft(event?: SubmitEvent) {
    event?.preventDefault();
    draftError = '';
    if (await openCard(draft)) {
      draft = '';
      return;
    }
    if (!event) return;
    draftError = t(dict, 'keys.contacts.invalid');
    document.getElementById('kc-add')?.focus();
  }

  async function startComparing() {
    step = 'compare';
    visit++;
    allTicked = false;
    await tick();
    document.querySelector<HTMLElement>('.contact-check .tick')?.focus();
  }

  async function theyDiffer() {
    step = 'differ';
    await tick();
    document.querySelector<HTMLElement>('[data-differ]')?.focus();
  }

  async function theyMatch() {
    if (!opened || busy) return;
    if (!opened.contact) return save(true);
    busy = 'match';
    error = '';
    try {
      await updateContact(opened.contact, { verified: true });
      settled = opened.contact.id;
      await load();
      dialog = '';
    } catch {
      error = t(dict, 'keys.error.failed');
    } finally {
      busy = '';
    }
  }

  async function save(verified: boolean, allowSameName = false) {
    if (!opened || busy) return;
    attempted = true;
    if (!cleanName(openedName) && !opened.card.name) {
      step = 'look';
      await tick();
      document.getElementById('kc-opened-name')?.focus();
      return;
    }
    busy = verified ? 'match' : 'save';
    error = '';
    try {
      const result = await addContact(opened.card, openedName || opened.card.name, { verified, allowSameName });
      if (result.status === 'name-taken') {
        opened = { ...opened, clash: result.existing };
        step = 'look';
        return;
      }
      if (result.status === 'full') {
        error = t(dict, 'keys.contacts.full');
        return;
      }
      if (result.status === 'exists' && verified && !result.contact.verified) await updateContact(result.contact, { verified: true });
      settled = result.contact.id;
      await load();
      dialog = '';
    } catch {
      error = t(dict, 'keys.error.failed');
    } finally {
      busy = '';
    }
  }

  async function unverify(contact: Contact) {
    await updateContact(contact, { verified: false });
    await load();
    await showRow(contact.id);
  }

  function ask(next: 'rename' | 'delete', contact: Contact) {
    subject = contact;
    editName = contact.name;
    show(next);
  }

  async function saveName() {
    attempted = true;
    if (!subject || !cleanName(editName)) {
      document.getElementById('kc-rename')?.focus();
      return;
    }
    await updateContact(subject, { name: editName });
    settled = subject.id;
    await load();
    dialog = '';
  }

  async function remove() {
    if (!subject) return;
    await deleteContact(subject);
    await load();
    dialog = '';
    await tick();
    document.getElementById('kc-add')?.focus();
  }

  async function runExport() {
    if (busy) return;
    attempted = true;
    if (!strongPassword(exportPassword) && !(weakOk && exportPassword)) {
      document.getElementById('kc-export-password')?.focus();
      return;
    }
    busy = 'export';
    error = '';
    try {
      saveBytes(await exportContacts(exportPassword), 'encrypt-click-contacts.encryptcontacts');
      dialog = '';
      notice = { text: t(dict, 'keys.contacts.exported'), ok: true };
    } catch {
      error = t(dict, 'keys.error.failed');
    } finally {
      busy = '';
    }
  }

  async function runImport() {
    if (busy) return;
    attempted = true;
    refused = '';
    notContacts = null;
    if (!importFile || !importPassword) return focusFirstInvalid(importForm);
    busy = 'import';
    error = '';
    try {
      const bytes = new Uint8Array(await importFile.arrayBuffer());
      if (!looksLikeContactsFile(bytes)) {
        notContacts = importFile;
        return focusFirstInvalid(importForm);
      }
      const result = await importContacts(bytes, importPassword);
      if (!result) {
        refused = importPassword;
        await tick();
        return refuseField('kc-import-password');
      }
      await load();
      dialog = '';
      const { added, skipped } = result;
      const text = t(dict, !added ? 'keys.contacts.importedNone' : skipped ? 'keys.contacts.importedSome' : 'keys.contacts.importedAll').replace('{added}', String(added)).replace('{skipped}', String(skipped));
      notice = { text: skipped && contacts.length >= MAX_CONTACTS ? `${text} ${t(dict, 'keys.contacts.full')}` : text, ok: added > 0 };
    } catch {
      error = t(dict, 'keys.error.failed');
    } finally {
      busy = '';
    }
  }
</script>

{#snippet problem()}
  {#if error}<p class="status status--error" role="alert">{error}</p>{/if}
{/snippet}

<section class="panel stack" aria-labelledby="kc-title">
  {#if !shell || !dialog}
    <div class="-my-1 flex min-h-8 items-center justify-between gap-2">
      <h2 class="section-title" id="kc-title">{t(dict, 'keys.contacts.title')}</h2>
      <Menu class="key-card-menu" label={t(dict, 'keys.options').replace('{name}', t(dict, 'keys.contacts.title'))}>
        {#snippet children(close)}
          {#if contacts.length}
            <button type="button" role="menuitem" class="menu__item" onclick={() => { close(); show('export'); }}><Icon name="download" />{t(dict, 'keys.contacts.export')}</button>
          {/if}
          <button type="button" role="menuitem" class="menu__item" onclick={() => { close(); show('import'); }}><Icon name="upload" />{t(dict, 'keys.contacts.import')}</button>
        {/snippet}
      </Menu>
    </div>

    <form class="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]" novalidate onsubmit={submitDraft}>
      <Field label={t(dict, 'keys.contacts.addLabel')} error={draftError} id="kc-add" required>
        {#snippet children(control)}
          <input
            class="input input--mono"
            type="text"
            autocomplete="off"
            spellcheck="false"
            placeholder={host ? `${host}/keys#…` : ''}
            bind:value={draft}
            oninput={() => { draftError = ''; }}
            onpaste={() => { void tick().then(() => submitDraft()); }}
            {...control}
          />
        {/snippet}
      </Field>
      <button type="submit" class="btn-secondary self-start sm:mt-[1.625rem]"><Icon name="user-key" />{t(dict, 'keys.contacts.add')}</button>
    </form>

    {#if notice}<p class="status" class:status--ok={notice.ok} role="status">{notice.text}</p>{/if}

    {#if contacts.length}
      <ul class="contact-list" aria-label={t(dict, 'keys.contacts.title')}>
        {#each contacts as contact (contact.id)}
          <li id="kc-{contact.id}">
            <div class="person">
              <span class="contact-list__mark" class:contact-list__mark--verified={contact.verified}><MorphIcon done={contact.verified} name="shield" to="shield-check" /></span>
              <button type="button" class="person__main" onclick={() => look(contact.card)}>
                <span class="person__text">
                  <span class="person__name">{nameOf(contact.name)}</span>
                  <span class="person__sub">{t(dict, contact.verified ? 'keys.contact.verified' : 'keys.contact.unverified')}<span class="contact-list__print"><span class="sr-only">, {t(dict, 'keys.fingerprint')}: </span>{contact.fingerprint}</span></span>
                </span>
              </button>
              {#if !contact.verified}
                <button type="button" class="btn-secondary btn-sm" onclick={() => look(contact.card, true)}>{t(dict, 'keys.contact.compare')}<span class="sr-only">: {contact.name}</span></button>
              {/if}
              <Menu class="contact-list__menu" label={named('keys.options', contact.name)}>
                {#snippet children(close)}
                  <button type="button" role="menuitem" class="menu__item" onclick={() => { close(); ask('rename', contact); }}><Icon name="pencil" />{t(dict, 'keys.me.rename')}</button>
                  {#if contact.verified}
                    <button type="button" role="menuitem" class="menu__item" onclick={() => { close(); void unverify(contact); }}><Icon name="shield" />{t(dict, 'keys.contact.unverify')}</button>
                  {/if}
                  <div class="menu__sep" role="separator"></div>
                  <button type="button" role="menuitem" class="menu__item menu__item--danger" onclick={() => { close(); ask('delete', contact); }}><Icon name="trash" />{t(dict, 'keys.contact.delete')}</button>
                {/snippet}
              </Menu>
            </div>
          </li>
        {/each}
      </ul>
      {#if !shell}
        <a class="btn-secondary justify-self-start max-sm:justify-self-stretch" href="/share"><Icon name="send" />{t(dict, 'keys.contacts.share')}</a>
      {/if}
    {:else}
      <div class="contact-list">
        <div class="person">
          <span class="contact-list__mark"><Icon name="user-round" size={20} /></span>
          <p class="person__text" class:invisible={!loaded}>
            <span class="person__name">{t(dict, 'keys.contacts.empty')}</span>
            <span class="text-xs text-muted">{t(dict, 'keys.contacts.emptyHint')}</span>
          </p>
        </div>
      </div>
    {/if}
  {/if}

  <KeyDialog open={dialog === 'card'} {dict} title={cardTitle} description={cardText} size="sm" busy={busy === 'match' || busy === 'save'} initialFocus="[data-main], .tick" onclose={() => closed('card')}>
    {#if opened}
      {#if step === 'compare'}
        <div class="contact-check">{#key visit}<Fingerprint {dict} value={opened.print} tick onconfirm={() => { allTicked = true; }} />{/key}</div>
        <p class="hint">{t(dict, 'keys.card.compareWhere')}</p>
      {:else}
        {#if opened.contact}
          <p class="contact-state" class:contact-state--verified={opened.contact.verified}><Icon name={opened.contact.verified ? 'shield-check' : 'shield'} />{t(dict, opened.contact.verified ? 'keys.contact.verified' : 'keys.contact.unverified')}</p>
        {/if}
        <Fingerprint {dict} value={opened.print} />
        {#if step === 'look' && !opened.own && !opened.contact}
          {#if opened.clash}
            <div class="status status--warn" role="alert">
              <div>
                <p class="status__title">{named('keys.card.nameTakenTitle', opened.clash.name)}</p>
                <p>{t(dict, 'keys.card.nameTaken')}</p>
              </div>
            </div>
          {:else}
            <p class="hint">{t(dict, 'keys.card.saveHint')}</p>
          {/if}
          <Field label={t(dict, 'keys.card.nameLabel')} error={nameError} id="kc-opened-name" required={!opened.card.name}>
            {#snippet children(control)}
              <input class="input" type="text" maxlength="40" autocomplete="off" placeholder={opened?.card.name ? t(dict, 'common.ifEmpty').replace('{name}', () => opened?.card.name ?? '') : ''} bind:value={openedName} {...control} />
            {/snippet}
          </Field>
        {/if}
      {/if}
      {@render problem()}
    {/if}
    {#snippet actions()}
      {#if step === 'compare'}
        <button type="button" class="btn-secondary" disabled={!!busy} onclick={theyDiffer}>{t(dict, 'keys.card.differ')}</button>
        <button type="button" class={shell && !allTicked ? 'btn-secondary grow-[999]' : 'btn grow-[999]'} data-waiting={allTicked ? undefined : ''} aria-busy={busy === 'match'} onclick={theyMatch}><Icon name="shield-check" />{t(dict, 'keys.card.match')}</button>
      {:else if step === 'look' && opened && !opened.own && !opened.contact}
        {#if opened.clash}
          <button type="button" class="btn-secondary" disabled={!!busy} onclick={() => { dialog = ''; }}>{t(dict, 'keys.card.dontSave')}</button>
          <button type="button" class="btn" data-main aria-busy={busy === 'save'} onclick={() => save(false, true)}>{t(dict, 'keys.card.saveAnyway')}</button>
        {:else}
          <button type="button" class="btn-secondary" disabled={!!busy} onclick={startComparing}>{t(dict, 'keys.card.compareNow')}</button>
          <button type="button" class="btn" data-main aria-busy={busy === 'save'} onclick={() => save(false)}>{t(dict, 'keys.card.save')}</button>
        {/if}
      {:else if step === 'look' && opened?.contact && !opened.contact.verified && !opened.own}
        <button type="button" class="btn" data-main onclick={startComparing}><Icon name="shield-check" />{t(dict, 'keys.contact.compareLong')}</button>
      {:else}
        <button type="button" class="btn-secondary" data-main data-differ disabled={!!busy} onclick={() => { dialog = ''; }}>{t(dict, 'common.close')}</button>
        {#if step === 'differ' && opened?.contact}
          <button type="button" class={shell ? 'btn-secondary text-danger!' : 'btn-danger'} onclick={() => { if (opened?.contact) ask('delete', opened.contact); }}><Icon name="trash" />{t(dict, 'keys.contact.deleteLong')}</button>
        {/if}
      {/if}
    {/snippet}
  </KeyDialog>

  <KeyDialog open={dialog === 'rename'} {dict} title={t(dict, 'keys.contact.renameTitle')} onsubmit={saveName} onclose={() => closed('rename')}>
    <Field label={t(dict, 'keys.card.nameLabel')} error={editError} id="kc-rename" required>
      {#snippet children(control)}
        <input class="input" type="text" maxlength="40" autocomplete="off" bind:value={editName} {...control} />
      {/snippet}
    </Field>
    {#snippet actions()}
      <button type="submit" class="btn">{t(dict, 'keys.me.renameSave')}</button>
    {/snippet}
  </KeyDialog>

  <KeyDialog open={dialog === 'delete'} {dict} role="alertdialog" tone="danger" icon="trash" title={named('keys.contact.deleteTitle', subject?.name ?? '')} description={t(dict, 'keys.contact.deleteText')} initialFocus="[data-cancel]" onclose={() => closed('delete')}>
    {#snippet actions()}
      <button type="button" class="btn-secondary" data-cancel onclick={() => { dialog = ''; }}>{t(dict, 'keys.contact.keep')}</button>
      <button type="button" class={shell ? 'btn-secondary text-danger!' : 'btn-danger'} onclick={remove}><Icon name="trash" />{t(dict, 'keys.contact.deleteLong')}</button>
    {/snippet}
  </KeyDialog>

  <KeyDialog open={dialog === 'export'} {dict} title={t(dict, 'keys.contacts.export')} description={t(dict, 'keys.contacts.exportHint')} busy={busy === 'export'} onsubmit={runExport} onclose={() => closed('export')}>
    <NewPassword {dict} id="kc-export-password" label={t(dict, 'keys.contacts.filePassword')} bind:value={exportPassword} attempted={attempted && dialog === 'export'} bind:weakOk />
    {@render problem()}
    {#snippet actions()}
      <button type="submit" class="btn" aria-busy={busy === 'export'}><Icon name="download" />{t(dict, 'keys.contacts.export')}</button>
    {/snippet}
  </KeyDialog>

  <KeyDialog open={dialog === 'import'} {dict} title={t(dict, 'keys.contacts.import')} busy={busy === 'import'} onsubmit={runImport} onclose={() => closed('import')}>
    <div class="stack" bind:this={importForm}>
      <FileField {dict} id="kc-import-file" label={t(dict, 'keys.contacts.importFile')} accept=".encryptcontacts" bind:file={importFile} error={fileError} />
      <Field label={t(dict, 'keys.contacts.filePassword')} error={importError} id="kc-import-password" required>
        {#snippet children(control)}
          <PassphraseField {dict} mode="enter" id={control.id} bind:value={importPassword} describedby={control['aria-describedby']} invalid={!!importError} required />
        {/snippet}
      </Field>
      {@render problem()}
    </div>
    {#snippet actions()}
      <button type="submit" class="btn" aria-busy={busy === 'import'}><Icon name="upload" />{t(dict, 'keys.contacts.import')}</button>
    {/snippet}
  </KeyDialog>
</section>
