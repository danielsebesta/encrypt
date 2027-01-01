<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from '../../../lib/t';
  import { zoomPan, type ZoomController } from '../../../lib/zoomPan';
  import Icon from '../../Icon.svelte';
  import MorphIcon from '../../ui/MorphIcon.svelte';

  const MAX_ZOOM = 6;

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
  let zoom = $state(1);
  let controls = $state<ZoomController>();

  function onKey(event: KeyboardEvent) {
    if (event.altKey || !controls) return;
    const step = event.shiftKey ? 180 : 80;
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      controls.zoomIn();
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      controls.zoomOut();
    } else if (event.key === '0') {
      event.preventDefault();
      controls.reset();
    } else if (event.key === 'ArrowLeft' && zoom > 1) {
      event.preventDefault();
      controls.panBy(step, 0);
    } else if (event.key === 'ArrowRight' && zoom > 1) {
      event.preventDefault();
      controls.panBy(-step, 0);
    } else if (event.key === 'ArrowUp' && zoom > 1) {
      event.preventDefault();
      controls.panBy(0, step);
    } else if (event.key === 'ArrowDown' && zoom > 1) {
      event.preventDefault();
      controls.panBy(0, -step);
    }
  }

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
  onkeydown={onKey}
>
  <div class="viewer__grow" style:transform-origin={from ? `${from.x}px ${from.y}px` : undefined}>
    <div class="viewer__stage" use:zoomPan={{ max: MAX_ZOOM, onDismiss: onclose, onScale: (s) => { zoom = s; }, onReady: (c) => { controls = c; } }}>
      <img src={url} alt={name} class="viewer__img" draggable="false" />
    </div>
  </div>
  <div class="viewer__bar">
    <p class="viewer__facts">{#if !away}<span class="viewer__name">{name}</span>{size}{/if}</p>
    <div class="viewer__zoom" class:viewer__zoom--active={zoom > 1.001} role="group" aria-label={t(dict, 'whiteboard.zoom')}>
      <button type="button" class="btn-ghost btn-sm btn-icon viewer__zoom-btn" disabled={zoom <= 1.001} onclick={() => controls?.zoomOut()} aria-label={t(dict, 'whiteboard.zoomOut')} title={`${t(dict, 'whiteboard.zoomOut')} (−)`}><Icon name="zoom-out" size={16} /></button>
      <button type="button" class="btn-ghost btn-sm viewer__pct" onclick={() => controls?.reset()} aria-label={t(dict, 'whiteboard.zoomReset')} title={`${t(dict, 'whiteboard.zoomReset')} (0)`}>{Math.round(zoom * 100)}%</button>
      <button type="button" class="btn-ghost btn-sm btn-icon viewer__zoom-btn" disabled={zoom >= MAX_ZOOM - 0.001} onclick={() => controls?.zoomIn()} aria-label={t(dict, 'whiteboard.zoomIn')} title={`${t(dict, 'whiteboard.zoomIn')} (+)`}><Icon name="zoom-in" size={16} /></button>
    </div>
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
  .viewer__zoom {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 0.125rem;
    padding: 0.125rem;
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    background: var(--surface);
  }
  .viewer__pct {
    min-width: 3.5rem;
    padding-inline: 0.5rem;
    font-family: var(--font-mono);
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
    color: var(--text);
  }
  @media (max-width: 639px) {
    .viewer__facts { display: grid; gap: 0; font-size: 0.75rem; line-height: 1rem; }
    .viewer__zoom-btn { display: none; }
    .viewer__zoom:not(.viewer__zoom--active) { display: none; }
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
