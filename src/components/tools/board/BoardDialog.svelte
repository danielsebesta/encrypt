<script lang="ts">
  import { onDestroy, tick, untrack, type Snippet } from 'svelte';
  import { Sheet } from 'konsta/svelte';
  import Icon from '../../Icon.svelte';
  import Modal from '../../Modal.svelte';
  import { prefersReducedMotion } from '../../../lib/appPrefs';
  import { t } from '../../../lib/t';

  interface Props {
    dict: Record<string, string>;
    /** The site gets the dialog every page has, the app a sheet of its platform. */
    appMode?: boolean;
    open: boolean;
    title: string;
    description?: string;
    busy?: boolean;
    initialFocus?: string;
    onsubmit?: () => void;
    onclose?: () => void;
    children: Snippet;
    actions?: Snippet;
  }

  let { dict, appMode = false, open = $bindable(), title, description = '', busy = false, initialFocus, onsubmit, onclose, children, actions }: Props = $props();

  const SHEET_OUT_MS = 420;
  const uid = $props.id();
  let host = $state<HTMLDialogElement>();
  let raised = $state(false);
  let opener: HTMLElement | null = null;
  let lowering: ReturnType<typeof setTimeout> | undefined;

  function onBody(node: HTMLElement) {
    document.body.appendChild(node);
    return { destroy() { node.remove(); } };
  }

  async function raise() {
    clearTimeout(lowering);
    if (!host || host.open) { raised = true; return; }
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    host.showModal();
    await tick();
    host.querySelector<HTMLElement>(initialFocus ?? '.app-sheet-bar__title')?.focus({ preventScroll: true });
    requestAnimationFrame(() => { raised = open; });
  }

  function lower() {
    raised = false;
    clearTimeout(lowering);
    lowering = setTimeout(() => {
      host?.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      opener = null;
      onclose?.();
    }, prefersReducedMotion() ? 0 : SHEET_OUT_MS);
  }

  $effect(() => {
    if (!appMode || !host) return;
    if (open) untrack(() => void raise());
    else if (host.open) untrack(lower);
  });
  onDestroy(() => clearTimeout(lowering));

  function dismiss() {
    if (!busy) open = false;
  }
</script>

{#if appMode}
  <dialog class="board-sheet" aria-labelledby="{uid}-title" aria-busy={busy || undefined} bind:this={host} use:onBody oncancel={(event) => { event.preventDefault(); dismiss(); }}>
    <Sheet opened={raised} onBackdropClick={dismiss} class="app-sheet pb-safe">
      <div class="app-sheet__handle"></div>
      <form class="app-sheet-body board-sheet__body" novalidate onsubmit={(event) => { event.preventDefault(); if (!busy) onsubmit?.(); }}>
        <div class="app-sheet-bar">
          <span class="app-sheet-bar__btn app-sheet-bar__btn--spacer" aria-hidden="true"></span>
          <h2 id="{uid}-title" class="app-sheet-bar__title" tabindex="-1">{title}</h2>
          <button type="button" class="btn-ghost app-sheet-bar__btn" disabled={busy} onclick={dismiss} aria-label={t(dict, 'common.close')}><Icon name="x" size={20} /></button>
        </div>
        {#if description}<p class="board-sheet__about">{description}</p>{/if}
        {@render children()}
        {#if actions}<div class="form-actions">{@render actions()}</div>{/if}
      </form>
    </Sheet>
  </dialog>
{:else}
  <Modal bind:open {dict} size="sm" {title} {description} {busy} {initialFocus} {onclose} onsubmit={onsubmit && (() => onsubmit())} {actions}>
    {@render children()}
  </Modal>
{/if}

<style>
  .board-sheet {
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
  .board-sheet::backdrop { background: none; }
  .board-sheet__body {
    gap: 0.75rem;
    max-height: calc(100dvh - 2.5rem);
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .board-sheet__about {
    margin: 0;
    color: var(--app-label-2);
    font-size: var(--app-type-subhead);
  }
  .app-sheet-bar__title:focus { outline: none; }
</style>
