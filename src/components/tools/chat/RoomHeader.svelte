<script lang="ts">
  import { onDestroy, onMount, untrack, type Snippet } from 'svelte';
  import { t } from '../../../lib/t';
  import { aliasGradient, gradientFor, type Alias } from '../../../lib/alias';
  import { hop } from '../../../lib/motion';
  import { prefersReducedMotion } from '../../../lib/appPrefs';
  import { getRoom, watchRoomForgotten } from '../../../lib/roomVault';
  import type { LinkState } from '../../../lib/roomLink';
  import Icon from '../../Icon.svelte';
  import Modal from '../../Modal.svelte';
  import LockIcon from '../../ui/LockIcon.svelte';
  import Odometer from '../../ui/Odometer.svelte';

  type Person = { key: string; name: string; alias?: Alias };

  interface Props {
    dict: Record<string, string>;
    roomId: string;
    /** What happens to messages, when they disappear. */
    mode?: string;
    link: LinkState;
    connected: boolean;
    me: { name: string; alias: Alias };
    others: Person[];
    count: number;
    /** Somebody's key is new, or was found to differ. */
    alarm?: '' | 'warn' | 'danger';
    locked: boolean;
    ready: boolean;
    calling?: boolean;
    inCall?: boolean;
    away?: boolean;
    peopleOpen?: boolean;
    onpeople: () => void;
    oninvite: () => void;
    oncall: () => void;
    onunlock: () => void;
    menu: Snippet;
  }

  let {
    dict, roomId, mode = '', link, connected, me, others, count, alarm = '', locked, ready, calling = false, inCall = false,
    away = false, peopleOpen = false, onpeople, oninvite, oncall, onunlock, menu,
  }: Props = $props();

  let label = $state('');
  const name = $derived(label || roomId);
  const gone = $derived(link === 'lost' || link === 'offline');
  const line = $derived(
    link === 'offline' ? t(dict, 'chat.linkOffline') : link === 'lost' ? t(dict, 'chat.linkLost') : link === 'back' ? t(dict, 'chat.linkBack') : mode,
  );

  let known: Person[] = [];
  const faces = $derived.by(() => {
    if (connected) known = others;
    return gone ? [] : known.slice(-2);
  });
  const alone = $derived(count <= 1);
  const online = $derived(alone ? t(dict, 'chat.onlyYou') : t(dict, 'chat.chip.online').replace('{n}', String(count)));

  let settled = false;
  function arriving(node: HTMLElement) {
    if (settled) hop(node, 0).update(1);
  }

  let chip = $state(untrack(() => locked));
  let shut = $state(untrack(() => locked));
  let leaving = $state(false);
  let unlockOpen = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = (ms: number, then: () => void) => { timer = setTimeout(then, prefersReducedMotion() ? 0 : ms); };

  $effect(() => {
    const now = locked;
    untrack(() => {
      if (now === shut) return;
      clearTimeout(timer);
      if (now) {
        chip = true;
        leaving = false;
        wait(140, () => { shut = true; });
        return;
      }
      shut = false;
      unlockOpen = false;
      wait(260, () => {
        leaving = true;
        wait(100, () => { chip = false; leaving = false; });
      });
    });
  });

  const readLabel = () => { void getRoom('chat', roomId).then((room) => { label = room && room.label !== roomId ? room.label : ''; }).catch(() => {}); };
  let stopWatching: (() => void) | undefined;

  onMount(() => {
    settled = true;
    readLabel();
    stopWatching = watchRoomForgotten('chat', roomId, () => { label = ''; }, readLabel);
  });

  onDestroy(() => {
    clearTimeout(timer);
    stopWatching?.();
  });
</script>

<header class="room-head" class:room-head--locked={chip}>
  <span class="room-head__state chat-status" class:chat-status--connected={!gone} aria-hidden="true"></span>
  <div class="room-head__title">
    <h2 class="section-title room-head__name" title={name} dir="auto">{name}</h2>
    {#if line}<p class="room-head__line" class:room-head__line--warn={gone} class:room-head__line--back={link === 'back'}>{#if link === 'lost'}<span class="spinner room-head__spin"></span>{/if}{line}</p>{/if}
  </div>
  {#if chip}
    <button type="button" class="chip room-head__lock" class:room-head__lock--leaving={leaving} title={t(dict, 'common.roomLock.on')} aria-label={t(dict, 'common.roomLock.badge')} aria-haspopup="dialog" disabled={!ready} onclick={() => { unlockOpen = true; }}>
      <LockIcon locked={shut} /><span class="room-head__lock-word">{t(dict, 'common.roomLock.badge')}</span>
    </button>
  {/if}
  <span class="sr-only" role="status">{link === 'on' ? '' : line}</span>
  <div class="room-head__actions">
    <button type="button" class="btn-ghost room-head__people" class:room-head__people--alarm={alarm} aria-haspopup="dialog" aria-expanded={peopleOpen} title={t(dict, 'chat.members')} aria-label={[t(dict, 'chat.members'), gone ? '' : online, alarm ? t(dict, alarm === 'danger' ? 'chat.verifyMismatchShort' : 'chat.keyNew') : ''].filter(Boolean).join(', ')} onclick={onpeople}>
      <span class="room-head__faces" aria-hidden="true">
        {#each faces as user (user.key)}
          <span class="avatar chat-avatar room-head__face" use:arriving style="background: {gradientFor(user.alias, user.name)}; background-color: var(--surface)"></span>
        {/each}
        <span class="avatar chat-avatar room-head__face" style="background: {aliasGradient(me.alias, me.name)}; background-color: var(--surface)"></span>
      </span>
      {#if !gone}
        {#if alone}<span class="room-head__alone" aria-hidden="true">{online}</span>{/if}
        <span class="room-head__count" class:room-head__count--alone={alone} aria-hidden="true"><Odometer text={String(Math.max(1, count))} /></span>
      {/if}
      {#if alarm}<Icon name="shield" class="room-head__alarm room-head__alarm--{alarm}" />{/if}
    </button>
    <button type="button" class="btn-secondary btn-sm room-head__invite" onclick={oninvite}><Icon name="users" />{t(dict, 'chat.inviteShort')}</button>
    <button type="button" class="btn-ghost btn-icon" title={t(dict, 'chat.callStart')} aria-label={t(dict, 'chat.callStart')} aria-busy={calling || undefined} disabled={!ready || inCall} onclick={() => { if (!calling) oncall(); }}><Icon name="phone" size={20} /></button>
    {@render menu()}
  </div>
</header>

<Modal
  bind:open={unlockOpen}
  {dict}
  size="sm"
  icon="lock"
  class={away ? 'chat-away' : ''}
  title={t(dict, 'common.roomLock.unlock')}
  description={t(dict, 'common.roomLock.on')}
>
  {#snippet actions()}
    <button type="button" class="btn-secondary" onclick={() => { unlockOpen = false; }}>{t(dict, 'chat.cancel')}</button>
    <button type="button" class="btn" disabled={!ready} onclick={onunlock}>{t(dict, 'common.roomLock.unlock')}</button>
  {/snippet}
</Modal>

<style>
  .room-head {
    position: relative;
    flex: none;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 3.5rem;
    padding-inline: var(--chat-pad);
    border-bottom: 1px solid var(--line);
  }
  .room-head__title {
    min-width: 0;
    display: grid;
  }
  .room-head__name {
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .room-head__line {
    margin: 0;
    display: flex;
    align-items: center;
    gap: 0.25rem;
    overflow: hidden;
    font-size: 0.75rem;
    line-height: 1rem;
    white-space: nowrap;
    color: var(--muted);
  }
  .room-head__line--warn { color: var(--warn); }
  .room-head__line--back { color: var(--accent-strong); }
  .room-head__spin {
    width: 0.75rem;
    height: 0.75rem;
  }
  .room-head__state {
    flex: none;
    width: 0.5rem;
    height: 0.5rem;
    margin-inline-end: 0.25rem;
    border: 1.5px solid var(--muted);
    border-radius: 50%;
    transition: background-color var(--duration-base) var(--ease-out), border-color var(--duration-base) var(--ease-out);
  }
  .chat-status--connected {
    border-color: var(--accent);
    background: var(--accent);
  }
  .room-head__lock {
    margin-inline-start: 0.25rem;
    border-color: var(--accent-line);
    background: var(--accent-weak);
    color: var(--accent-strong);
    transition: opacity var(--duration-base) var(--ease-out), scale var(--duration-base) var(--ease-out), border-color var(--tint-out) var(--ease-out);
  }
  @starting-style {
    .room-head__lock { opacity: 0; scale: 0.96; }
  }
  .room-head__lock--leaving {
    opacity: 0;
    scale: 0.96;
    transition-duration: var(--duration-fast);
  }
  @media (hover: hover) and (pointer: fine) {
    .room-head__lock:not(:disabled):hover { border-color: var(--accent); }
  }
  .room-head__actions {
    flex: none;
    margin-inline: auto -0.625rem;
    display: flex;
    align-items: center;
    gap: 0.25rem;
  }
  .room-head__people {
    gap: 0.375rem;
    padding-inline: 0.5rem;
  }
  .room-head__faces { display: flex; }
  .room-head__face {
    --avatar-size: 1.5rem;
    outline: 2px solid var(--surface);
  }
  .room-head__face + .room-head__face { margin-inline-start: -0.375rem; }
  .room-head__people[aria-expanded="true"] .room-head__face { outline-color: var(--hover); }
  @media (hover: hover) and (pointer: fine) {
    .room-head__people:hover .room-head__face { outline-color: var(--hover); }
  }
  .room-head__count {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    color: var(--text);
  }
  .room-head__alone { color: var(--muted); }
  @container chat-body (min-width: 480px) {
    .room-head__count--alone { display: none; }
  }
  .room-head :global(.room-head__alarm--warn) { color: var(--warn); }
  .room-head :global(.room-head__alarm--danger) { color: var(--danger); }
  .room-head__invite { margin-inline: 0.25rem; }

  @media (pointer: coarse) {
    .room-head__actions { margin-inline-end: -0.75rem; }
  }
  @container chat-body (max-width: 639px) {
    .room-head__invite { display: none; }
    .room-head__actions { gap: 0; }
    .room-head__face:nth-last-child(3) { display: none; }
    .room-head__people--alarm .room-head__face:nth-last-child(2) { display: none; }
  }
  /* The narrowest phones: the whole name of the room before a second face. */
  @container chat-body (max-width: 359px) {
    .room-head__name { font-size: 0.875rem; line-height: 1.25rem; }
    .room-head__people:not(.room-head__people--alarm) .room-head__face:last-child:not(:first-child) { display: none; }
  }
  /* The lock takes the place of the dot, and its touch area reaches the edge of the room. */
  @container chat-body (max-width: 479px) {
    .room-head--locked .room-head__state,
    .room-head__alone,
    .room-head__lock-word { display: none; }
    .room-head__lock {
      order: -1;
      justify-content: flex-start;
      width: 1.75rem;
      min-height: 2.75rem;
      margin-inline: calc(-1 * var(--chat-pad)) 0;
      padding: 0 0 0 var(--chat-pad);
      border-color: transparent;
      background: none;
      color: var(--accent);
    }
  }
</style>
