<script lang="ts">
  import { onDestroy, untrack, type Snippet } from 'svelte';
  import { t } from '../../../lib/t';
  import { menu } from '../../ui/menu';
  import Icon from '../../Icon.svelte';
  import LockIcon from '../../ui/LockIcon.svelte';
  import MorphIcon from '../../ui/MorphIcon.svelte';

  interface Props {
    dict: Record<string, string>;
    open: boolean;
    ready: boolean;
    locked: boolean;
    blur: boolean;
    /** Left out where the browser has no notifications. */
    notify?: boolean;
    copied: boolean;
    exported: boolean;
    /** Left out where messages disappear, because then nothing may be kept. */
    exportable?: boolean;
    ontoggle: () => void;
    oninvite: () => void;
    oncopy: () => void;
    onlock: () => void;
    onblur: () => void;
    onnotify: () => void;
    onexport: () => void;
    /** The row that saves the room. The chat draws it, so the password never comes here. */
    save: Snippet;
  }

  let {
    dict, open = $bindable(), ready, locked, blur, notify, copied, exported, exportable,
    ontoggle, oninvite, oncopy, onlock, onblur, onnotify, onexport, save,
  }: Props = $props();

  const ANSWER_MS = 900;
  let trigger = $state<HTMLButtonElement>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  $effect(() => {
    const answered = copied || exported;
    untrack(() => {
      if (!answered || !open) return;
      clearTimeout(timer);
      timer = setTimeout(() => { open = false; }, ANSWER_MS);
    });
  });
  $effect(() => { if (!open) clearTimeout(timer); });
  onDestroy(() => clearTimeout(timer));
</script>

<div class="menu-anchor" data-chat-menu>
  <button
    id="chat-room-menu-trigger"
    bind:this={trigger}
    type="button"
    class="btn-ghost btn-icon"
    title={t(dict, 'chat.roomMenu')}
    aria-label={t(dict, 'chat.roomMenu')}
    aria-haspopup="menu"
    aria-expanded={open}
    aria-controls="chat-room-menu"
    onclick={ontoggle}
  ><Icon name="ellipsis-vertical" size={20} /></button>
  <div id="chat-room-menu" class="menu menu--end room-menu" class:menu--open={open} role="menu" tabindex="-1" aria-label={t(dict, 'chat.roomMenu')} use:menu={{ open, onclose: () => { open = false; }, trigger, autofocus: false }}>
    <button type="button" class="menu__item room-menu__invite" role="menuitem" data-item="invite" onclick={oninvite}><Icon name="users" />{t(dict, 'chat.invite')}</button>
    <button type="button" class="menu__item" role="menuitem" data-item="copy" onclick={oncopy}><MorphIcon done={copied} name="link" />{t(dict, copied ? 'chat.inviteCard.copiedInvite' : 'chat.inviteCard.copyInvite')}</button>
    <div class="menu__sep" role="separator"></div>
    <button type="button" class="menu__item" role="menuitemcheckbox" data-item="lock" aria-checked={locked} disabled={!ready} onclick={onlock}>
      <LockIcon {locked} />
      <span class="room-menu__text">{t(dict, 'common.roomLock.lock')}<span class="room-menu__sub">{t(dict, 'common.roomLock.lockShort')}</span></span>
      <span class="room-menu__switch rounded-full" aria-hidden="true"></span>
    </button>
    <button type="button" class="menu__item" role="menuitemcheckbox" data-item="blur" aria-checked={blur} onclick={onblur}><Icon name="eye" /><span class="room-menu__text">{t(dict, 'chat.blurWhenAway')}</span><span class="room-menu__switch rounded-full" aria-hidden="true"></span></button>
    {#if notify !== undefined}
      <button type="button" class="menu__item" role="menuitemcheckbox" data-item="notify" aria-checked={notify} onclick={onnotify}><Icon name="bell" /><span class="room-menu__text">{t(dict, 'chat.notifications')}</span><span class="room-menu__switch rounded-full" aria-hidden="true"></span></button>
    {/if}
    <div class="menu__sep" role="separator"></div>
    {@render save()}
    {#if exportable !== undefined}
      <button type="button" class="menu__item" role="menuitem" data-item="export" disabled={!exportable} title={exportable ? undefined : t(dict, 'chat.exportEmpty')} onclick={onexport}>
        <MorphIcon done={exported} name="download" />
        <span class="room-menu__text">{t(dict, exported ? 'chat.exportDownloaded' : 'chat.exportHistory')}{#if !exportable}<span class="room-menu__sub">{t(dict, 'chat.exportEmpty')}</span>{/if}</span>
      </button>
    {/if}
  </div>
</div>
<span class="sr-only" role="status">{copied ? t(dict, 'chat.inviteCard.copiedInvite') : exported ? t(dict, 'chat.exportDownloaded') : ''}</span>

<style>
  .room-menu {
    min-width: min(17rem, calc(100cqi - 1.5rem));
    max-width: min(22rem, calc(100cqi - 1.5rem));
    max-height: min(calc(100dvh - 9rem), 30rem);
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .room-menu__text {
    flex: 1;
    min-width: 0;
    display: grid;
  }
  .room-menu__sub {
    font-size: 0.75rem;
    font-weight: 400;
    line-height: 1rem;
    color: var(--muted);
  }
  .room-menu__switch {
    flex: none;
    position: relative;
    width: 2.25rem;
    height: 1.25rem;
    margin-inline-start: 0.5rem;
    background: var(--control-line);
    transition: background-color var(--duration-fast) var(--ease-out);
  }
  .room-menu__switch::before {
    content: "";
    position: absolute;
    inset: 3px auto 3px 3px;
    width: 14px;
    border-radius: 50%;
    background: var(--bg);
    transition: translate var(--duration-base) var(--ease-spring);
  }
  [aria-checked="true"] > .room-menu__switch { background: var(--accent); }
  [aria-checked="true"] > .room-menu__switch::before { translate: 1rem 0; }
  @media (forced-colors: active) {
    .room-menu__switch { border: 1px solid ButtonText; }
    .room-menu__switch::before { inset-block: 2px; background: ButtonText; }
  }
  @container chat-body (min-width: 640px) {
    .room-menu__invite { display: none; }
  }
</style>
