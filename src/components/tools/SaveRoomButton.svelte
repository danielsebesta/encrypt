<script lang="ts">
  import { MenuListItem } from 'konsta/svelte';
  import { t, tApp } from '../../lib/t';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import PasskeyExplain from './PasskeyExplain.svelte';
  import {
    LABEL_MAX, forgetRoom, saveRoom, touchRoom, validMode, validRoomId, validSecret, vaultState, getRoom,
    type RoomEntry, type RoomKind, type RoomSecret, type SaveResult, type VaultState,
  } from '../../lib/roomVault';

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

  const usable = $derived(validRoomId(roomId) && validMode(kind, mode));
  const secret = $derived.by((): RoomSecret | null => {
    const candidate: RoomSecret = { type: 'password', value: password.trim() };
    return validSecret(candidate) ? candidate : null;
  });
  const withPasskey = $derived(vault !== 'names' && Boolean(secret));
  const title = $derived(t(dict, entry ? 'rooms.savedButton' : 'rooms.saveTitle'));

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
    host = location.hostname;
    entry = await getRoom(kind, roomId);
    label = entry?.label ?? roomId;
    vault = await vaultState();
    open = true;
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
        <Icon name="bookmark" size={20} class={entry ? 'app-saved-icon' : ''} />
      {/snippet}
    </MenuListItem>
  {:else if variant === 'menu'}
    <button type="button" class="menu__item" role="menuitem" aria-haspopup="dialog" onclick={openDialog}>
      <Icon name="bookmark" />{title}
    </button>
  {:else}
    <button type="button" class="btn-ghost btn-sm btn-icon" class:text-accent={Boolean(entry)} title={title} aria-label={title} aria-haspopup="dialog" onclick={openDialog}>
      <Icon name="bookmark" />
    </button>
  {/if}

  <Modal
    bind:open
    {dict}
    {title}
    class={away ? 'chat-away' : ''}
    description={tApp(dict, withPasskey ? 'rooms.saveIntro' : secret ? 'rooms.saveNamesOnly' : 'rooms.saveNoPassword', variant === 'konsta')}
    {busy}
    footer={entry ? forgetAction : undefined}
    onsubmit={() => { void save(withPasskey); }}
  >
    <div class="field">
      <label class="label" for="save-room-label">{t(dict, 'rooms.renameLabel')}</label>
      <input id="save-room-label" class="input save-room__name" type="text" maxlength={LABEL_MAX} bind:value={label} autocomplete="off" spellcheck="false" />
      <div class:mt-3={Boolean(message)} aria-live="polite">
        {#if message}
          <p class="status status--{tone}">{message}</p>
        {/if}
      </div>
    </div>
    {#if withPasskey && vault === 'new'}
      <p class="hint">{tApp(dict, 'rooms.saveNewPasskey', variant === 'konsta').replace('{host}', host)}</p>
    {/if}
    {#if withPasskey}
      <PasskeyExplain {dict} collapsible />
    {/if}
    {#snippet actions()}
      {#if withPasskey}
        <button type="button" class="btn-secondary" disabled={busy} onclick={() => save(false)}>{t(dict, 'rooms.saveNameOnly')}</button>
      {/if}
      <button type="submit" class="btn" aria-busy={busy ? 'true' : undefined}>
        {t(dict, !withPasskey ? 'rooms.saveNameOnly' : vault === 'new' ? 'rooms.createAndSave' : 'rooms.saveWithPasskey')}
      </button>
    {/snippet}
  </Modal>
{/if}
