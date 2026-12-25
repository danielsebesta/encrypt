<script lang="ts">
  import { t } from '../../lib/t';
  import { copyText } from '../../lib/clipboard';
  import { REACTION_EMOJI, type ReactionEmoji } from '../../lib/chatReactions';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import { menu } from '../ui/menu';
  import MorphIcon from '../ui/MorphIcon.svelte';
  import ChatQuote from './ChatQuote.svelte';

  interface Props {
    dict: Record<string, string>;
    open: boolean;
    align?: 'start' | 'end';
    mine?: ReactionEmoji[];
    canBurn?: boolean;
    /** What can be copied. Empty for a file and for a sealed message. */
    text?: string;
    quote: { name: string; color: string; text: string };
    /** The room is hidden while nobody is there. */
    away?: boolean;
    ontoggle: (open: boolean) => void;
    onreply: () => void;
    onreact: (emoji: ReactionEmoji) => void;
    onmore?: (anchor: HTMLElement) => void;
    onburn?: () => void;
  }

  let { dict, open, align = 'start', mine = [], canBurn = false, text = '', quote, away = false, ontoggle, onreply, onreact, onmore, onburn }: Props = $props();

  const COPIED_MS = 700;
  const EDGE = 8;
  const GAP = 6;
  let triggerEl: HTMLButtonElement | undefined = $state();
  let sheet = $state(false);
  let sheetOpen = $state(false);
  let copied = $state<'' | 'copied' | 'failed'>('');
  let after: (() => void) | undefined;
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  const label = $derived(t(dict, 'chat.messageActions'));

  $effect(() => {
    if (!open) {
      sheetOpen = false;
      return;
    }
    copied = '';
    sheet = window.matchMedia('(max-width: 639px)').matches;
    sheetOpen = sheet;
    return () => clearTimeout(copyTimer);
  });

  /** In a sheet the action waits until the sheet has given the focus back. */
  function choose(action: () => void, refocus = false) {
    if (sheet) {
      after = action;
      sheetOpen = false;
      return;
    }
    ontoggle(false);
    action();
    if (refocus) triggerEl?.focus({ preventScroll: true });
  }

  function sheetClosed() {
    const action = after;
    after = undefined;
    ontoggle(false);
    action?.();
  }

  async function copy() {
    clearTimeout(copyTimer);
    copied = (await copyText(text)) ? 'copied' : 'failed';
    copyTimer = setTimeout(() => choose(() => {}, true), COPIED_MS);
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    const items = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role^="menuitem"]')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    event.preventDefault();
    items[(at + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length]?.focus();
  }

  /** The menu stands in the top layer, so the thread cannot cut it off, and follows its bubble. */
  function place(node: HTMLElement) {
    const bubble = triggerEl?.closest('.chat-row')?.querySelector('.chat-bubble');
    const thread = triggerEl?.closest('.chat-messages');
    if (!bubble || !thread) return;
    node.showPopover();
    const fit = () => {
      const box = bubble.getBoundingClientRect();
      const view = thread.getBoundingClientRect();
      if (box.bottom < view.top || box.top > view.bottom) return ontoggle(false);
      const [width, height] = [node.offsetWidth, node.offsetHeight];
      const left = align === 'end' ? box.right - width : box.left;
      const below = box.bottom + GAP;
      const up = below + height > window.innerHeight - EDGE && box.top - GAP - height >= EDGE;
      node.style.setProperty('--menu-from', up ? '0.25rem' : '-0.25rem');
      node.style.left = `${Math.max(EDGE, Math.min(left, window.innerWidth - width - EDGE))}px`;
      node.style.top = `${Math.max(EDGE, up ? box.top - GAP - height : Math.min(below, window.innerHeight - height - EDGE))}px`;
    };
    fit();
    thread.addEventListener('scroll', fit, { passive: true });
    window.addEventListener('resize', fit);
    return () => {
      thread.removeEventListener('scroll', fit);
      window.removeEventListener('resize', fit);
    };
  }
</script>

{#snippet choices(role?: 'menuitem')}
  <div class="msg-actions__emoji">
    {#each REACTION_EMOJI as emoji}
      {@const words = t(dict, 'chat.reactWith').replace('{emoji}', emoji)}
      <button
        type="button"
        role={role ? 'menuitemcheckbox' : undefined}
        class="btn-ghost btn-icon msg-actions__react"
        aria-checked={role ? mine.includes(emoji) : undefined}
        aria-pressed={role ? undefined : mine.includes(emoji)}
        aria-label={words}
        title={words}
        onclick={() => choose(() => onreact(emoji), true)}
      ><span aria-hidden="true">{emoji}</span></button>
    {/each}
    {#if onmore}
      <button
        type="button"
        {role}
        class="btn-ghost btn-icon msg-actions__react chat-emoji-btn"
        aria-label={t(dict, 'chat.reactMore')}
        title={t(dict, 'chat.reactMore')}
        onclick={() => choose(() => { if (triggerEl) onmore(triggerEl); })}
      ><Icon name="smile-plus" size={20} /></button>
    {/if}
  </div>
  <div class="menu__sep" role="separator"></div>
  <button type="button" {role} class="menu__item" onclick={() => choose(onreply)}>
    <Icon name="reply" />
    <span>{t(dict, 'chat.reply')}</span>
  </button>
  {#if text}
    <button type="button" {role} class="menu__item" onclick={copy}>
      <MorphIcon done={Boolean(copied)} to={copied === 'failed' ? 'x' : 'check'} />
      <span aria-live="polite">{copied === 'copied' ? t(dict, 'common.copied') : copied ? t(dict, 'common.uploadChallenge.retry') : t(dict, 'chat.copyMessage')}</span>
    </button>
  {/if}
  {#if canBurn && onburn}
    <button type="button" {role} class="menu__item menu__item--danger" onclick={() => choose(onburn)}>
      <Icon name="trash" />
      <span>{t(dict, 'chat.burnForEveryone')}</span>
    </button>
  {/if}
{/snippet}

<div class="msg-actions" class:msg-actions--open={open}>
  <button
    type="button"
    class="btn-ghost btn-sm btn-icon msg-actions__trigger"
    bind:this={triggerEl}
    aria-haspopup="menu"
    aria-expanded={open}
    aria-label={label}
    title={label}
    onclick={() => ontoggle(!open)}
  >
    <Icon name="ellipsis" />
  </button>
  {#if open && !sheet}
    <div class="menu menu--open msg-actions__menu" role="menu" tabindex="-1" popover="manual" aria-label={label} use:menu={{ open, onclose: () => ontoggle(false), trigger: triggerEl }} {@attach place} {onkeydown}>
      {@render choices('menuitem')}
    </div>
  {/if}
</div>

{#if sheet}
  <Modal bind:open={sheetOpen} {dict} size="sm" title={label} class={away ? 'msg-sheet chat-away' : 'msg-sheet'} initialFocus=".modal__panel" onclose={sheetClosed}>
    <div class="msg-peek"><ChatQuote {dict} name={quote.name} color={quote.color} text={quote.text} lines={2} /></div>
    <div class="msg-actions__sheet">{@render choices()}</div>
  </Modal>
{/if}

<style>
  .msg-actions { display: flex; }
  .msg-actions__trigger { opacity: 0; }
  .msg-actions--open .msg-actions__trigger,
  .msg-actions__trigger:focus-visible { opacity: 1; }
  @media (hover: hover) and (pointer: fine) {
    :global(.chat-row:hover) .msg-actions__trigger { opacity: 1; }
  }
  /* A finger holds the message instead. The button stays for a keyboard and a screen reader. */
  @media (hover: none) {
    .msg-actions { position: absolute; inset: auto 0 0 auto; }
    .msg-actions__trigger:not(:focus-visible) { pointer-events: none; }
  }
  .msg-actions__menu {
    position: fixed;
    inset: auto;
    width: max-content;
    max-width: calc(100vw - 1rem);
    max-height: calc(100dvh - 1rem);
    margin: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .msg-actions__emoji {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 2px;
  }
  .msg-actions__sheet {
    display: grid;
    gap: 2px;
    margin-inline: -0.75rem;
    padding-bottom: calc(0.75rem + env(safe-area-inset-bottom));
  }
  .msg-actions__sheet .msg-actions__react { width: 100%; height: 2.75rem; }
  .msg-actions__react {
    font-size: 1.25rem;
    line-height: 1;
  }
  .msg-actions__react span { transition: transform var(--duration-spring) var(--ease-spring); }
  @media (hover: hover) and (pointer: fine) {
    .msg-actions__react:hover span { transform: translateY(-3px); }
  }
</style>
