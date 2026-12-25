<script lang="ts">
  import { tick, untrack, type Snippet } from 'svelte';
  import type { IconName } from '../../lib/iconManifest';
  import { t } from '../../lib/t';
  import Modal from '../Modal.svelte';
  import Button from '../ui/Button.svelte';
  import { holdView, inAppShell } from './keysUi';

  /** A question about a key: a dialog on the site, and in /app, which has its own sheets, a view inside the open one. */
  interface Props {
    open: boolean;
    dict: Record<string, string>;
    title: string;
    description?: string;
    icon?: IconName;
    tone?: 'default' | 'danger' | 'warn';
    role?: 'dialog' | 'alertdialog';
    size?: 'sm' | 'md';
    busy?: boolean;
    initialFocus?: string;
    onsubmit?: () => void;
    onclose: () => void;
    children?: Snippet;
    actions?: Snippet;
  }

  let { open, dict, title, description = '', icon, tone = 'default', role = 'dialog', size = 'sm', busy = false, initialFocus, onsubmit, onclose, children, actions }: Props = $props();

  const uid = $props.id();
  const shell = inAppShell();
  let view = $state<HTMLElement>();
  let shown = false;

  $effect(() => {
    if (!shell || open === shown) return;
    shown = open;
    untrack(() => {
      if (!open) return onclose();
      void tick().then(() => {
        view?.scrollIntoView({ block: 'nearest' });
        ((initialFocus && view?.querySelector<HTMLElement>(initialFocus)) || view?.querySelector<HTMLElement>('input, textarea, .tick') || view)?.focus({ preventScroll: true });
      });
    });
  });

  $effect(() => {
    if (shell && open) return holdView(() => { if (!busy) onclose(); });
  });

  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!busy) onsubmit?.();
  }
</script>

{#snippet inline()}
  <div class="grid gap-1">
    <div class="flex items-center gap-1">
      <Button class="flush-start" variant="ghost" size="sm" icon="chevron-left" label={t(dict, 'common.back')} disabled={busy} onclick={onclose} />
      <h3 class="section-title min-w-0 wrap-anywhere" id="{uid}-title">{title}</h3>
    </div>
    {#if description}<p class="hint" id="{uid}-text">{description}</p>{/if}
  </div>
  {@render children?.()}
  {#if actions}<div class="form-actions">{@render actions()}</div>{/if}
{/snippet}

{#if !shell}
  <Modal {open} {dict} {title} {description} {icon} {tone} {role} {size} {busy} {initialFocus} {onclose} onsubmit={onsubmit && submit} {children} {actions} />
{:else if open}
  {#if onsubmit}
    <form class="stack outline-none" tabindex="-1" novalidate aria-labelledby="{uid}-title" aria-describedby={description ? `${uid}-text` : undefined} bind:this={view} onsubmit={submit}>{@render inline()}</form>
  {:else}
    <div class="stack outline-none" role="group" tabindex="-1" aria-labelledby="{uid}-title" aria-describedby={description ? `${uid}-text` : undefined} bind:this={view}>{@render inline()}</div>
  {/if}
{/if}
