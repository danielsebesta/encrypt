<script lang="ts">
  import { tick } from 'svelte';
  import { Button, List, ListItem, MenuListItem, Sheet } from 'konsta/svelte';
  import { t, tApp } from '../../lib/t';
  import Icon from '../Icon.svelte';
  import LockIcon from '../ui/LockIcon.svelte';
  import Modal from '../Modal.svelte';
  import PasskeyExplain from './PasskeyExplain.svelte';
  import {
    LABEL_MAX, forgetRoom, renameRoom, saveRoom, touchRoom, validMode, validRoomId, validSecret, vaultState, getRoom,
    type RoomEntry, type RoomKind, type RoomSecret, type SaveResult, type VaultState,
  } from '../../lib/roomVault';
  import { prefersReducedMotion } from '../../lib/appPrefs';

  let {
    dict,
    kind,
    roomId,
    mode,
    password = '',
    ready = false,
    variant = 'icon',
    away = false,
    onopen,
    onforget,
    onsaved,
    onsheet,
  }: {
    dict: Record<string, string>;
    kind: RoomKind;
    roomId: string;
    mode: string;
    password?: string;
    ready?: boolean;
    variant?: 'icon' | 'menu' | 'konsta';
    /** The dialog leaves the chat for document.body, so it has to be told that nobody is looking. */
    away?: boolean;
    onopen?: () => void;
    /** Runs before a room is forgotten, so an open one can stop storing anything for it first. */
    onforget?: () => unknown;
    /** Runs when the room is saved, and when forgetting it failed, so an open one stores its data (again). */
    onsaved?: () => unknown;
    /** The sheet of the app is open and this closes it, or it is closed again. */
    onsheet?: (close: (() => void) | null) => void;
  } = $props();

  let entry = $state<RoomEntry | null>(null);
  let vault = $state<VaultState>('names');
  let label = $state('');
  let busy = $state(false);
  let message = $state('');
  let tone = $state<'ok' | 'warn' | 'error'>('ok');
  let open = $state(false);
  let host = $state('');
  let checked = false;
  /** Saved in this dialog a moment ago: it says what that gives, instead of asking again. */
  let justSaved = $state(false);
  let sheet = $state<HTMLDialogElement>();
  let raised = $state(false);

  const usable = $derived(validRoomId(roomId) && validMode(kind, mode));
  const secret = $derived.by((): RoomSecret | null => {
    const candidate: RoomSecret = { type: 'password', value: password.trim() };
    return validSecret(candidate) ? candidate : null;
  });
  const withPasskey = $derived(vault !== 'names' && Boolean(secret));
  const sheetTitle = $derived(t(dict, entry?.secret ? 'rooms.remember.on' : 'rooms.remember.title'));
  const title = $derived(variant === 'konsta' ? sheetTitle : t(dict, entry ? 'rooms.savedButton' : 'rooms.saveTitle'));
  const heading = $derived(!justSaved ? title : t(dict, entry?.secret ? 'rooms.savedWithSecret' : 'rooms.savedName'));
  const about = $derived(
    justSaved ? t(dict, entry?.secret ? 'rooms.savedNext' : 'rooms.savedNameNext')
      : entry && (entry.secret || !withPasskey) ? ''
      : t(dict, withPasskey ? 'rooms.saveIntro' : secret ? 'rooms.saveNamesOnly' : 'rooms.saveNoPassword'),
  );
  const renamed = $derived(Boolean(entry) && label.trim() !== '' && label.trim() !== entry?.label);

  $effect(() => {
    if (!ready || !usable || checked) return;
    checked = true;
    void touchRoom(kind, roomId).then((found) => { entry = found; });
  });

  const MESSAGES: Record<SaveResult, [string, 'ok' | 'warn' | 'error']> = {
    saved: ['rooms.savedWithSecret', 'ok'],
    'saved-name': ['rooms.savedName', 'ok'],
    'no-prf': ['rooms.savedNoPrf', 'warn'],
    cancelled: ['rooms.saveCancelled', 'warn'],
    failed: ['rooms.saveFailed', 'error'],
  };

  async function openDialog() {
    onopen?.();
    message = '';
    justSaved = false;
    host = location.hostname;
    entry = await getRoom(kind, roomId);
    label = entry?.label ?? roomId;
    vault = await vaultState();
    if (variant === 'konsta') await raise();
    else open = true;
  }

  async function raise() {
    sheet?.showModal();
    onsheet?.(lower);
    await tick();
    requestAnimationFrame(() => { raised = true; });
  }

  const SHEET_OUT_MS = 420;
  function lower() {
    if (busy || !raised) return;
    raised = false;
    onsheet?.(null);
    setTimeout(() => { if (!raised) sheet?.close(); }, prefersReducedMotion() ? 0 : SHEET_OUT_MS);
  }

  function onBody(node: HTMLElement) {
    document.body.appendChild(node);
    return { destroy() { node.remove(); } };
  }

  async function remember() {
    justSaved = false;
    await save(true);
    justSaved = Boolean(entry?.secret);
  }

  async function saveHere(includeSecret: boolean) {
    const before = entry;
    await save(includeSecret);
    justSaved = Boolean(entry) && tone !== 'error' && (Boolean(entry?.secret) || !includeSecret || !before);
  }

  async function saveName() {
    if (!entry || busy) return;
    if (!renamed) { open = false; return; }
    try {
      entry = await renameRoom(entry, label);
      open = false;
    } catch {
      [message, tone] = [t(dict, 'rooms.saveFailed'), 'error'];
    }
  }

  async function save(includeSecret: boolean) {
    if (busy) return;
    busy = true;
    message = '';
    const result = await saveRoom(
      { kind, roomId, mode, label },
      secret,
      { withSecret: includeSecret, passkeyName: t(dict, 'rooms.passkeyName').replace('{host}', host), preserveSecret: includeSecret },
    );
    entry = await getRoom(kind, roomId);
    if (entry) onsaved?.();
    vault = await vaultState();
    [message, tone] = [tApp(dict, MESSAGES[result][0], variant === 'konsta'), MESSAGES[result][1]];
    busy = false;
  }

  async function forget() {
    if (!entry || busy) return;
    busy = true;
    try {
      await onforget?.();
      const { pushEnded, cleared } = await forgetRoom(entry, password.trim());
      await cleared;
      entry = null;
      [message, tone] = [t(dict, 'rooms.forgotten'), 'ok'];
      void pushEnded.then((ended) => {
        if (!ended && !entry) [message, tone] = [t(dict, 'rooms.forgottenPushLeft'), 'warn'];
      });
    } catch {
      onsaved?.();
      [message, tone] = [tApp(dict, 'rooms.saveFailed', variant === 'konsta'), 'error'];
    }
    busy = false;
  }
</script>

{#snippet forgetAction()}
  <button type="button" class="btn-ghost btn-sm text-danger" disabled={busy} onclick={forget}>{t(dict, 'rooms.forget')}</button>
{/snippet}

{#if ready && usable}
  {#if variant === 'konsta'}
    <MenuListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button' }} title={title} onClick={openDialog}>
      {#snippet media()}
        <Icon name="bookmark" size={20} class={entry?.secret ? 'app-saved-icon' : ''} />
      {/snippet}
    </MenuListItem>
    <dialog class="save-room-host" class:chat-away={away} aria-label={sheetTitle} bind:this={sheet} use:onBody oncancel={(event) => { event.preventDefault(); lower(); }}>
      <Sheet opened={raised} onBackdropClick={lower} class="app-sheet pb-[env(safe-area-inset-bottom)]">
        <div class="app-sheet__handle"></div>
        <div class="app-sheet-body">
          <div class="app-sheet-bar save-room__bar">
            <span class="app-sheet-bar__btn app-sheet-bar__btn--spacer" aria-hidden="true"></span>
            <h3 class="app-sheet-bar__title">{sheetTitle}</h3>
            <button type="button" class="btn-ghost app-sheet-bar__btn" onclick={lower} disabled={busy} aria-label={t(dict, 'common.close')}><Icon name="x" size={20} /></button>
          </div>
          <div class="save-room__state">
            <LockIcon size={20} locked={Boolean(entry?.secret)} />
            <p>{entry?.secret ? t(dict, 'rooms.remember.onBody') : withPasskey ? t(dict, 'rooms.remember.body') : tApp(dict, secret ? 'rooms.saveNamesOnly' : 'rooms.saveNoPassword', true)}</p>
          </div>
          <div aria-live="polite">{#if message && !justSaved}<p class="status status--{tone}">{message}</p>{/if}</div>
          {#if entry?.secret}
            <List strong inset class="m-0!">
              <ListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button', disabled: busy }} onClick={() => { void save(false).then(() => { message = ''; }); }}>
                {#snippet title()}<span class="app-danger-text">{t(dict, 'rooms.remember.stop')}</span>{/snippet}
              </ListItem>
            </List>
          {:else if withPasskey}
            <Button large rounded class="w-full" disabled={busy} onClick={remember}>{t(dict, 'rooms.remember.enable')}</Button>
          {/if}
        </div>
      </Sheet>
    </dialog>
  {:else if variant === 'menu'}
    <button type="button" class="menu__item" role="menuitem" aria-haspopup="dialog" onclick={openDialog}>
      <Icon name="bookmark" />{title}
    </button>
  {:else}
    <button type="button" class="btn-ghost btn-sm btn-icon" class:text-accent={Boolean(entry)} title={title} aria-label={title} aria-haspopup="dialog" onclick={openDialog}>
      <Icon name="bookmark" />
    </button>
  {/if}

  {#if variant !== 'konsta'}
    <Modal
      bind:open
      {dict}
      title={heading}
      icon={justSaved ? 'check' : undefined}
      class="save-room {away ? 'chat-away' : ''}"
      description={about}
      {busy}
      footer={entry && !justSaved ? forgetAction : undefined}
      onsubmit={() => { if (justSaved) open = false; else if (entry && (entry.secret || !withPasskey)) void saveName(); else if (entry) void (renamed ? saveName() : saveHere(true)); else void saveHere(withPasskey); }}
    >
      {#if justSaved && entry}
        <div class="person save-room__row">
          <span class="person__text">
            <span class="person__name save-room__name">{entry.label}</span>
            <span class="person__sub">{t(dict, entry.secret ? 'rooms.passwordSaved' : 'rooms.needsPassword')}</span>
          </span>
          <LockIcon locked={Boolean(entry.secret)} class={entry.secret ? 'text-accent' : 'text-muted'} />
        </div>
        {#if tone === 'warn' && message}<p class="hint">{message}</p>{/if}
      {:else}
        <div class="field">
          <label class="label" for="save-room-label">{t(dict, 'rooms.renameLabel')}</label>
          <input id="save-room-label" class="input save-room__name" type="text" maxlength={LABEL_MAX} bind:value={label} autocomplete="off" spellcheck="false" />
        </div>
        <div class="empty:hidden" aria-live="polite">{#if message}<p class="status {tone === 'ok' ? '' : `status--${tone}`}">{message}</p>{/if}</div>
        {#if withPasskey && !entry?.secret}
          {#if vault === 'new'}<p class="hint">{t(dict, 'rooms.saveNewPasskey').replace('{host}', host)}</p>{/if}
          <PasskeyExplain {dict} collapsible />
        {/if}
      {/if}
      {#snippet actions()}
        {#if justSaved}
          <a class="btn-secondary" href="/{kind}">{t(dict, 'rooms.title')}</a>
          <button type="submit" class="btn">{t(dict, 'rooms.done')}</button>
        {:else if entry}
          {#if withPasskey && !entry.secret}
            <button type="button" class="btn-secondary" disabled={busy || !renamed} onclick={saveName}>{t(dict, 'rooms.saveName')}</button>
            <button type="button" class="btn" aria-busy={busy ? 'true' : undefined} onclick={() => saveHere(true)}>{t(dict, 'rooms.savePassword')}</button>
          {:else}
            <button type="submit" class="btn" disabled={!renamed} aria-busy={busy ? 'true' : undefined}>{t(dict, 'rooms.saveName')}</button>
          {/if}
        {:else}
          {#if withPasskey}
            <button type="button" class="btn-secondary" disabled={busy} onclick={() => saveHere(false)}>{t(dict, 'rooms.saveNameOnly')}</button>
          {/if}
          <button type="submit" class="btn" aria-busy={busy ? 'true' : undefined}>
            {t(dict, !withPasskey ? 'rooms.saveNameOnly' : vault === 'new' ? 'rooms.createAndSave' : 'rooms.saveWithPasskey')}
          </button>
        {/if}
      {/snippet}
    </Modal>
  {/if}
{/if}

<style>
  .save-room-host {
    position: fixed;
    inset: 0;
    width: 100%;
    max-width: none;
    height: 100%;
    max-height: none;
    margin: 0;
    padding: 0;
    border: 0;
    overflow: hidden;
    background: none;
  }
  .save-room-host::backdrop { background: none; }
  .save-room__state { display: flex; align-items: flex-start; gap: 0.75rem; }
  .save-room__state p { margin: 0; }
  .save-room__state :global(.icon) { flex: none; margin-top: 0.125rem; }
</style>
