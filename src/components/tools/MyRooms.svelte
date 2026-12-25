<script lang="ts">
  import Disclosure from '../ui/Disclosure.svelte';
  import { onMount, tick } from 'svelte';
  import { t } from '../../lib/t';
  import PasskeyExplain from './PasskeyExplain.svelte';
  import Modal from '../Modal.svelte';
  import Menu from '../ui/Menu.svelte';
  import {
    LABEL_MAX, compareRooms, forgetEverything, forgetRoom, listRooms, lockVaultSession, openRoom, relativeTime, renameRoom, setRoomPinned, unlockVault, vaultState,
    type RoomEntry, type VaultState,
  } from '../../lib/roomVault';
  import { getWipeEpoch, watchDeviceWipe, wipedSince } from '../../lib/appWipe';
  import Icon from '../Icon.svelte';
  import LockIcon from '../ui/LockIcon.svelte';

  let { dict, locale = 'en', kind }: { dict: Record<string, string>; locale?: string; kind: RoomEntry['kind'] } = $props();

  let rooms = $state<RoomEntry[]>([]);
  let vault = $state<VaultState>('names');
  let loaded = $state(false);
  let busy = $state(false);
  let opening = $state<string | null>(null);
  let error = $state('');
  let notice = $state('');
  let query = $state('');
  let renaming = $state<string | null>(null);
  let renameValue = $state('');
  let confirming = $state<string | null>(null);
  let confirmAll = $state(false);
  let now = $state(Date.now());
  /** On its own page the list is whole, anywhere else it shows the way back to the last rooms. */
  let brief = $state(false);
  let headingEl = $state<HTMLHeadingElement>();
  let retry: ReturnType<typeof setTimeout> | undefined;

  const locked = $derived(vault === 'locked' && rooms.some((room) => room.secret));
  const relative = $derived(new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' }));
  const needle = $derived(query.trim().toLocaleLowerCase(locale));
  const SEARCH_FROM = 8;
  const BRIEF_ROWS = 2;
  const searchable = $derived(!brief && rooms.length >= SEARCH_FROM);
  const filtered = $derived(
    brief ? rooms.slice(0, BRIEF_ROWS)
      : searchable && needle ? rooms.filter((room) => room.label.toLocaleLowerCase(locale).includes(needle))
      : rooms,
  );
  const leaving = $derived(rooms.find((room) => room.id === confirming));
  let leavingShown = $state<RoomEntry | null>(null);
  $effect(() => { if (leaving) leavingShown = leaving; });

  async function refresh() {
    const epoch = getWipeEpoch();
    const stored = (await listRooms()).filter((room) => room.kind === kind);
    const state = await vaultState();
    clearTimeout(retry);
    if (wipedSince(epoch)) {
      // Either the page is about to reload, or the wipe was cut off and its flag expires while the page stays open.
      retry = setTimeout(() => void refresh(), 5000);
      return;
    }
    rooms = stored;
    vault = state;
    now = Date.now();
    loaded = true;
  }

  function dropRooms() {
    lockVaultSession();
    rooms = [];
    query = '';
    renaming = null;
    renameValue = '';
    confirming = null;
    leavingShown = null;
    error = '';
    notice = '';
  }

  onMount(() => {
    const stopWatching = watchDeviceWipe(dropRooms);
    brief = !location.pathname.replace(/\/$/, '').endsWith(`/${kind}`);
    void refresh();
    const onShow = (event: PageTransitionEvent) => { if (event.persisted) void refresh(); };
    const onVisible = () => { if (document.visibilityState === 'visible' && !busy) void refresh(); };
    window.addEventListener('pageshow', onShow);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopWatching();
      clearTimeout(retry);
      window.removeEventListener('pageshow', onShow);
      document.removeEventListener('visibilitychange', onVisible);
    };
  });

  function modeLabel(room: RoomEntry): string {
    if (room.kind === 'whiteboard') return t(dict, 'rooms.mode.board');
    return t(dict, room.mode === 'live' ? 'rooms.mode.live' : 'rooms.mode.ttl');
  }

  function secretLabel(room: RoomEntry): string {
    return t(dict, room.secret ? 'rooms.passwordSaved' : 'rooms.needsPassword');
  }

  function visited(room: RoomEntry): string {
    const { value, unit } = relativeTime(room.lastSeen, now);
    return relative.format(value, unit);
  }

  async function unlock() {
    if (busy) return;
    error = '';
    busy = true;
    const ok = await unlockVault();
    busy = false;
    if (ok) vault = 'unlocked';
    else error = t(dict, 'rooms.unlockFailed');
  }

  async function open(room: RoomEntry) {
    if (busy) return;
    error = '';
    busy = true;
    opening = room.id;
    const result = await openRoom(room);
    busy = false;
    opening = null;
    if (result === 'gone') dropMissing(room);
    else if (result === 'locked') error = t(dict, 'rooms.unlockFailed');
  }

  function dropMissing(room: RoomEntry) {
    rooms = rooms.filter((r) => r.id !== room.id);
    notice = '';
    error = t(dict, 'rooms.gone');
  }

  async function togglePin(room: RoomEntry) {
    error = '';
    try {
      const next = await setRoomPinned(room, !room.pinned);
      if (!next) dropMissing(room);
      else rooms = rooms.map((r) => (r.id === next.id ? next : r)).sort(compareRooms);
    } catch {
      error = t(dict, 'rooms.saveFailed');
    }
  }

  async function startRename(room: RoomEntry, index: number) {
    confirming = null;
    renaming = room.id;
    renameValue = room.label;
    await tick();
    document.getElementById(`my-room-${index}-input`)?.focus();
  }

  async function finishRename(room: RoomEntry, index: number, save: boolean) {
    if (save) {
      try {
        const next = await renameRoom(room, renameValue);
        if (!next) dropMissing(room);
        else rooms = rooms.map((r) => (r.id === next.id ? next : r));
      } catch {
        error = t(dict, 'rooms.saveFailed');
      }
    }
    renaming = null;
    await tick();
    document.getElementById(`my-room-${index}`)?.querySelector<HTMLElement>('[aria-haspopup]')?.focus();
  }

  async function forget(room: RoomEntry) {
    error = '';
    try {
      const { pushEnded, cleared } = await forgetRoom(room);
      await cleared;
      rooms = rooms.filter((r) => r.id !== room.id);
      notice = t(dict, 'rooms.forgotten');
      void pushEnded.then((ended) => {
        if (ended) return;
        notice = '';
        error = t(dict, 'rooms.forgottenPushLeft');
      });
    } catch {
      error = t(dict, 'rooms.saveFailed');
    }
    confirming = null;
    await tick();
    headingEl?.focus();
  }

  async function forgetAll() {
    error = '';
    notice = '';
    try {
      const result = await forgetEverything();
      if (result.ok) {
        rooms = [];
        query = '';
        if (result.pushRevoked) notice = t(dict, 'rooms.forgotAll');
        else error = t(dict, 'rooms.forgetPushIncomplete');
        vault = await vaultState();
      } else {
        error = t(dict, 'rooms.forgetIncomplete');
        if (vault === 'unlocked') vault = 'locked';
      }
    } catch {
      error = t(dict, 'rooms.saveFailed');
    }
    confirmAll = false;
    await tick();
    headingEl?.focus();
  }
</script>

{#snippet row(room: RoomEntry, i: number)}
  <li id="my-room-{i}">
    {#if renaming === room.id}
      <form class="my-rooms__rename" onsubmit={(event) => { event.preventDefault(); void finishRename(room, i, true); }}>
        <label class="label" for="my-room-{i}-input">{t(dict, 'rooms.renameLabel')}</label>
        <input id="my-room-{i}-input" class="input" type="text" maxlength={LABEL_MAX} bind:value={renameValue} autocomplete="off" spellcheck="false" onkeydown={(event) => { if (event.key === 'Escape') { event.preventDefault(); void finishRename(room, i, false); } }} />
        <div class="form-actions">
          <button type="button" class="btn-secondary" onclick={() => finishRename(room, i, false)}>{t(dict, 'rooms.cancel')}</button>
          <button type="submit" class="btn">{t(dict, 'rooms.save')}</button>
        </div>
      </form>
    {:else}
      <div class="person my-rooms__row">
        <button type="button" class="person__main" onclick={() => open(room)} aria-disabled={busy || undefined} aria-busy={opening === room.id || undefined}>
          <span class="person__text">
            <span class="person__name">{#if room.pinned}<span class="my-rooms__pin" title={t(dict, 'rooms.pinned')}><Icon name="pin" /><span class="sr-only">{t(dict, 'rooms.pinned')}</span></span>{/if}{room.label}</span>
            <span class="person__sub my-rooms__facts">{visited(room)} · {secretLabel(room)}<span class="max-sm:hidden">{' · '}{modeLabel(room)}</span></span>
          </span>
        </button>
        {#if opening === room.id}<span class="spinner" aria-hidden="true"></span>{:else}<Icon name="chevron-right" class="my-rooms__go" />{/if}
        {#if !brief}
          <Menu label={t(dict, 'rooms.options').replace('{name}', room.label)}>
            {#snippet children(close)}
              <button type="button" class="menu__item" role="menuitem" onclick={() => { close(); void togglePin(room); }}><Icon name={room.pinned ? 'pin-off' : 'pin'} />{t(dict, room.pinned ? 'rooms.unpin' : 'rooms.pin')}</button>
              <button type="button" class="menu__item" role="menuitem" onclick={() => { close(); void startRename(room, i); }}><Icon name="pencil" />{t(dict, 'rooms.rename')}</button>
              <div class="menu__sep" role="separator"></div>
              <button type="button" class="menu__item menu__item--danger" role="menuitem" onclick={() => { close(); renaming = null; confirming = room.id; }}><Icon name="trash" />{t(dict, 'rooms.forget')}</button>
            {/snippet}
          </Menu>
        {/if}
      </div>
    {/if}
  </li>
{/snippet}

{#if loaded && (rooms.length || (!brief && (notice || error)))}
  <section class="my-rooms" aria-labelledby="my-rooms-title">
    <div>
    <div class="my-rooms__head">
      <h2 id="my-rooms-title" class="section-title" tabindex="-1" bind:this={headingEl}>{t(dict, 'rooms.title')}</h2>
      {#if brief && rooms.length > BRIEF_ROWS}
        <a class="btn-link" href="/{kind}">{t(dict, 'rooms.all')}</a>
      {:else}
        <p class="my-rooms__where">{t(dict, 'rooms.onDevice')}</p>
      {/if}
    </div>
    <div class="grid gap-3" class:mt-4={Boolean(notice || error)} aria-live="polite">{#if notice}<p class="status">{notice}</p>{/if}{#if error}<p class="status status--error">{error}</p>{/if}</div>
    </div>

    {#if rooms.length === 0}
      <div class="empty">
        <Icon name="bookmark" size={20} class="empty__icon" />
        <p class="empty__title">{t(dict, 'rooms.empty')}</p>
        <p>{t(dict, 'rooms.emptyHint')}</p>
      </div>
    {:else}
      {#if searchable}
        <div class="my-rooms__search">
          <Icon name="search" />
          <input class="input" type="search" aria-label={t(dict, 'rooms.search')} placeholder={t(dict, 'rooms.search')} bind:value={query} autocomplete="off" spellcheck="false" enterkeyhint="search" />
        </div>
      {/if}

      {#if filtered.length === 0}
        <div class="empty" role="status">
          <Icon name="search" size={20} class="empty__icon" />
          <p class="empty__title">{t(dict, 'rooms.searchEmpty')}</p>
          <p>{t(dict, 'rooms.searchEmptyHint')}</p>
        </div>
      {:else}
        <ul class="my-rooms__list">
          {#each filtered as room, i (room.id)}{@render row(room, i)}{/each}
        </ul>
      {/if}

      {#if !brief}
        {#if vault === 'names'}
          <p class="hint">{t(dict, 'rooms.namesOnly')}</p>
        {:else if locked}
          <div class="my-rooms__vault">
            <p><LockIcon locked />{t(dict, 'rooms.locked')}</p>
            <button type="button" class="btn-secondary" onclick={unlock} aria-busy={busy && !opening ? 'true' : undefined}>{t(dict, 'rooms.unlockShort')}</button>
          </div>
        {/if}

        <Disclosure title={t(dict, 'rooms.aboutTitle')}>
          {#if vault !== 'names'}
            <PasskeyExplain {dict} />
          {/if}
          <ul class="grid gap-2 text-sm text-muted">
            <li>{t(dict, 'rooms.about1')}</li>
            <li>{t(dict, 'rooms.about2')}</li>
          </ul>
          <button type="button" class="btn-ghost btn-sm flush-start justify-self-start text-danger" onclick={() => { confirmAll = true; }}>{t(dict, 'rooms.forgetAll')}</button>
        </Disclosure>
      {/if}
    {/if}
  </section>

  <Modal
    bind:open={() => Boolean(leaving), (next) => { if (!next) confirming = null; }}
    {dict}
    role="alertdialog"
    tone="danger"
    icon="trash"
    size="sm"
    title={t(dict, 'rooms.forgetConfirm').replace('{name}', leavingShown?.label ?? '')}
    description={t(dict, leavingShown?.kind === 'whiteboard' ? 'rooms.forgetBoardNote' : 'rooms.forgetNote')}
    onsubmit={() => { if (leaving) void forget(leaving); }}
    onclose={() => { leavingShown = null; }}
  >
    {#snippet actions()}
      <button type="button" class="btn-secondary" onclick={() => { confirming = null; }}>{t(dict, 'rooms.cancel')}</button>
      <button type="submit" class="btn-danger">{t(dict, 'rooms.forget')}</button>
    {/snippet}
  </Modal>

  <Modal bind:open={confirmAll} {dict} role="alertdialog" tone="danger" icon="trash" size="sm" title={t(dict, 'rooms.forgetAllConfirm')} onsubmit={() => { void forgetAll(); }}>
    {#snippet actions()}
      <button type="button" class="btn-secondary" onclick={() => { confirmAll = false; }}>{t(dict, 'rooms.cancel')}</button>
      <button type="submit" class="btn-danger">{t(dict, 'rooms.forgetAll')}</button>
    {/snippet}
  </Modal>
{/if}
