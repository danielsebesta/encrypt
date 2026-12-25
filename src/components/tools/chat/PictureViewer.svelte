<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from '../../../lib/t';
  import { zoomPan } from '../../../lib/zoomPan';
  import Icon from '../../Icon.svelte';
  import MorphIcon from '../../ui/MorphIcon.svelte';

  /** A picture from the talk at its full size. It grows out of the place it was pressed at. */
  let { dict, url, name, size, from, away, onsave, onclose }: {
    dict: Record<string, string>;
    url: string;
    name: string;
    size: string;
    /** The middle of the small picture on the screen. */
    from?: { x: number; y: number };
    /** The room is blurred, so nothing here may be readable either. */
    away: boolean;
    onsave: () => void;
    onclose: () => void;
  } = $props();

  let dialog = $state<HTMLDialogElement>();
  let saved = $state(false);

  onMount(() => {
    dialog?.showModal();
    dialog?.focus();
    return () => dialog?.close();
  });
</script>

<dialog
  bind:this={dialog}
  class="viewer"
  class:chat-away={away}
  aria-label={t(dict, 'app.lightbox.image')}
  tabindex="-1"
  oncancel={(event) => { event.preventDefault(); onclose(); }}
>
  <div class="viewer__grow" style:transform-origin={from ? `${from.x}px ${from.y}px` : undefined}>
    <div class="viewer__stage" use:zoomPan={{ onDismiss: onclose }}>
      <img src={url} alt={name} class="viewer__img" draggable="false" />
    </div>
  </div>
  <div class="viewer__bar">
    <p class="viewer__facts">{#if !away}<span class="viewer__name">{name}</span>{size}{/if}</p>
    <button type="button" class="btn-secondary viewer__save" aria-label={t(dict, 'chat.downloadFile')} onclick={() => { onsave(); saved = true; }}><MorphIcon done={saved} name="download" /><span class="viewer__label">{t(dict, 'chat.downloadFile')}</span></button>
    <button type="button" class="btn-secondary btn-icon" onclick={onclose} aria-label={t(dict, 'app.lightbox.close')} title={t(dict, 'app.lightbox.close')}><Icon name="x" size={20} /></button>
  </div>
</dialog>

<style>
  .viewer {
    position: fixed;
    inset: 0;
    width: 100vw;
    max-width: none;
    height: 100dvh;
    max-height: none;
    margin: 0;
    padding: 0;
    border: 0;
    outline: none;
    overflow: hidden;
    background: var(--bg);
    color: var(--text);
    animation: viewer-in var(--duration-base) var(--ease-out);
  }
  .viewer[open] {
    display: flex;
    flex-direction: column;
  }
  .viewer::backdrop { background: transparent; }
  .viewer__grow {
    flex: 1;
    min-height: 0;
    display: flex;
    animation: viewer-grow var(--duration-base) var(--ease-out);
  }
  .viewer__stage {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 1rem 1rem 0;
    overflow: hidden;
    cursor: zoom-in;
    touch-action: none;
  }
  .viewer__img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    user-select: none;
    -webkit-user-drag: none;
  }
  .viewer__bar {
    flex: none;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.75rem 1rem calc(0.75rem + env(safe-area-inset-bottom, 0px));
  }
  .viewer__facts {
    flex: 1;
    min-width: 0;
    display: flex;
    gap: 0.75rem;
    margin: 0;
    font-family: var(--font-mono);
    font-size: 0.875rem;
    line-height: 1.25rem;
    white-space: nowrap;
    color: var(--muted);
  }
  .viewer__name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--text);
  }
  @media (max-width: 479px) {
    .viewer__facts { display: grid; gap: 0; font-size: 0.75rem; line-height: 1rem; }
    .viewer__save { width: 2.75rem; padding-inline: 0; }
    .viewer__label { display: none; }
  }
  @keyframes viewer-in {
    from { opacity: 0; }
  }
  @keyframes viewer-grow {
    from { transform: scale(0.96); }
  }
</style>
