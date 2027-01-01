<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { t } from '../../../lib/t';
  import { pixelReveal } from '../../../lib/motion';
  import { formatBytes } from '../../../lib/transferProgress';
  import Icon from '../../Icon.svelte';
  import MorphIcon from '../../ui/MorphIcon.svelte';
  import ChatVoiceMessage from '../ChatVoiceMessage.svelte';

  type Preview = { type: 'image' | 'text'; url?: string; text?: string; width?: number; height?: number };

  interface Props {
    dict: Record<string, string>;
    locale: string;
    appMode?: boolean;
    id: string;
    name: string;
    size: number;
    voice?: boolean;
    seconds?: number;
    peaks?: number[];
    /** `waiting` stands in the queue, `sending` is on its way, `failed` never left. */
    phase: 'waiting' | 'sending' | 'sent' | 'failed' | 'gone';
    /** From 0 to 1; null while the file is still being encrypted. */
    ratio?: number | null;
    /** How much longer it can be downloaded, in words. */
    left: string;
    picture?: boolean;
    loading?: boolean;
    preview?: Preview;
    load: () => Promise<Blob | null>;
    /** Resolves once the file is saved or has turned out to be gone. */
    ondownload: () => Promise<boolean>;
    onopen: (url: string) => void;
    onretry: () => void;
    onremove: () => void;
  }

  let {
    dict, locale, appMode = false, id, name, size, voice = false, seconds = 0, peaks, phase, ratio = null, left,
    picture = false, loading = false, preview, load, ondownload, onopen, onretry, onremove,
  }: Props = $props();

  const PICTURE_MAX = 360;
  const TEXT_SHORT = 1200;
  const SAVED_MS = 1200;

  let busy = $state(false);
  let saved = $state(false);
  let expanded = $state(false);
  let clipped = $state(false);
  let savedTimer: ReturnType<typeof setTimeout> | undefined;
  onDestroy(() => clearTimeout(savedTimer));

  const own = $derived(phase === 'waiting' || phase === 'sending' || phase === 'failed');
  const bytes = $derived(formatBytes(size, locale));
  /** Each fact stays in one piece; the row may break only between two of them. */
  const joined = (...parts: string[]) => parts.map((part) => part.replace(/ /g, '\u00a0')).join(', ');
  const status = $derived.by(() => {
    if (phase === 'gone') return t(dict, 'chat.fileExpired');
    if (phase === 'waiting') return joined(bytes, t(dict, 'chat.queued'));
    if (phase === 'sent') return joined(bytes, left);
    if (phase === 'failed') return bytes;
    if (ratio === null) return t(dict, 'chat.fileEncrypting');
    return t(dict, 'chat.fileProgress').replace('{done}', formatBytes(size * ratio, locale)).replace('{total}', bytes);
  });
  const voiceNote = $derived(phase === 'sent' ? left : phase === 'waiting' ? t(dict, 'chat.queued') : phase === 'failed' ? '' : status);

  /** The end of a name tells files apart, so a long one loses its middle. */
  const cut = $derived.by(() => {
    const dot = name.lastIndexOf('.');
    const tail = Math.min(name.length, (dot > 0 && name.length - dot <= 6 ? name.length - dot : 0) + 4);
    return name.length > 12 ? [name.slice(0, -tail), name.slice(-tail)] : [name, ''];
  });
  const frame = $derived.by(() => {
    const { width = 0, height = 0 } = preview ?? {};
    if (!width || !height) return '';
    const scale = Math.min(1, PICTURE_MAX / width, PICTURE_MAX / height);
    return `width: ${Math.max(96, Math.round(width * scale))}px; aspect-ratio: ${width} / ${height}`;
  });

  async function download() {
    if (busy || phase !== 'sent') return;
    busy = true;
    const ok = await ondownload().catch(() => false);
    busy = false;
    if (!ok) return;
    saved = true;
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => { saved = false; }, SAVED_MS);
  }

  function reveal(img: HTMLImageElement) {
    if (untrack(() => own)) return;
    return pixelReveal(img)?.destroy;
  }

  function measure(node: HTMLElement) {
    const look = () => { clipped = node.scrollHeight > node.clientHeight + 1; };
    const observer = new ResizeObserver(look);
    observer.observe(node);
    look();
    return () => observer.disconnect();
  }
</script>

{#snippet label()}
  <span class="chat-file__name" title={name}><span class="chat-file__head">{cut[0]}</span><span>{cut[1]}</span></span>
{/snippet}

{#snippet facts()}
  <span class="chat-file__facts"><span class="chat-file__size">{status}</span>{#if phase === 'failed'}<span class="badge badge--danger">{t(dict, 'chat.notSent')}</span>{/if}</span>
{/snippet}

{#snippet line()}
  {#if phase === 'sending'}
    <span class="chat-file__line" class:chat-file__line--idle={ratio === null} style:--done={ratio ?? 0} aria-hidden="true"></span>
  {/if}
{/snippet}

<div class="chat-file-body chat-file-body--{phase}" class:chat-file-body--app={appMode} class:chat-file-body--picture={picture && Boolean(preview?.url)}>
  {#if voice}
    <ChatVoiceMessage {dict} {appMode} seed={id} {seconds} waveform={peaks} gone={phase === 'gone'} note={phase === 'gone' ? t(dict, 'chat.fileExpired') : voiceNote} {load} />
    {@render line()}
  {:else if loading && !own}
    <div class="chat-preview-skeleton" class:chat-preview-skeleton--text={!picture} aria-busy="true" aria-label={name}></div>
  {:else if picture && preview?.url}
    {@const url = preview.url}
    <figure class="chat-pic">
      <button type="button" class={appMode ? 'chat-preview-img-btn' : 'btn-ghost chat-pic__open'} onclick={() => onopen(url)} aria-label={t(dict, 'chat.openPicture').replace('{name}', name)}>
        <img src={url} alt="" class="chat-preview-img" decoding="async" {@attach reveal} style={frame} />
      </button>
      {@render line()}
      <figcaption class="chat-pic__bar">
        {#if !appMode}{@render label()}{/if}
        {@render facts()}
        {#if phase === 'sent' && !appMode}
          <button type="button" class="btn-ghost btn-sm btn-icon" onclick={download} aria-label={t(dict, 'chat.downloadFile')} title={t(dict, 'chat.downloadFile')}><MorphIcon done={saved} name="download" /></button>
        {/if}
      </figcaption>
    </figure>
  {:else}
    <button
      type="button"
      class={appMode ? 'chat-file' : 'person chat-file'}
      class:chat-file--error={phase === 'gone'}
      disabled={phase !== 'sent'}
      aria-busy={busy || undefined}
      onclick={download}
    >
      <span class="chat-file__tile" aria-hidden="true">
        {#if busy}<span class="spinner"></span>{:else if phase === 'sent'}<MorphIcon done={saved} name="download" />{:else}<Icon name={picture ? 'image' : 'file'} size={20} />{/if}
      </span>
      <span class="chat-file__text">
        {#if phase === 'sent'}<span class="sr-only">{t(dict, 'chat.downloadFile')}: </span>{/if}
        {@render label()}
        {@render facts()}
      </span>
      {@render line()}
    </button>
    {#if preview?.type === 'text' && preview.text}
      <div class="chat-preview-text">
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <pre class="chat-preview-code" class:chat-preview-code--open={expanded} tabindex={expanded ? 0 : undefined} {@attach measure}>{expanded ? preview.text : preview.text.slice(0, TEXT_SHORT)}</pre>
        {#if clipped || expanded || preview.text.length > TEXT_SHORT}
          <button type="button" class={appMode ? 'chat-preview-expand' : 'btn-ghost btn-sm btn-block chat-preview-more'} aria-expanded={expanded} onclick={() => { expanded = !expanded; }}>{t(dict, expanded ? 'chat.previewLess' : 'chat.previewMore')}</button>
        {/if}
      </div>
    {/if}
  {/if}
  {#if phase === 'failed'}
    <div class="chat-file__failed" role="alert">
      {#if voice}<span class="badge badge--danger">{t(dict, 'chat.notSent')}</span>{/if}
      <button type="button" class="btn-secondary btn-sm" onclick={onretry}>{t(dict, 'chat.fileSendAgain')}</button>
      <button type="button" class="btn-secondary btn-sm" onclick={onremove}>{t(dict, 'chat.fileRemove')}</button>
    </div>
  {/if}
</div>

<style>
  /* Every colour here is mixed from the text of the bubble, so a file looks right on its own bubble, on somebody else’s and in /app. */
  .chat-file-body {
    --soft: color-mix(in srgb, currentColor 10%, transparent);
    --quiet: color-mix(in srgb, currentColor 78%, transparent);
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, auto);
    justify-items: start;
    max-width: 100%;
    min-width: 0;
  }
  .chat-file {
    position: relative;
    display: flex;
    align-items: center;
    gap: 0.75rem;
    width: 20rem;
    max-width: 100%;
    min-height: 3.5rem;
    padding: 0.5rem 0;
    border-radius: var(--radius-md);
    color: inherit;
    text-align: start;
    overflow: hidden;
  }
  .chat-file-body.chat-file-body--app .chat-file {
    gap: 0.5rem;
    color: inherit;
  }
  .chat-file:disabled { cursor: default; }
  .chat-file:not(:disabled):active { background: transparent; }
  .chat-file__tile {
    flex: none;
    display: grid;
    place-items: center;
    width: 2.5rem;
    height: 2.5rem;
    border-radius: var(--radius-md);
    background: var(--soft);
    transition: background-color var(--tint-out) var(--ease-out);
  }
  .chat-file:active .chat-file__tile { background: color-mix(in srgb, currentColor 24%, transparent); }
  @media (hover: hover) and (pointer: fine) {
    .chat-file.chat-file:hover { background: transparent; }
    .chat-file:not(:disabled):hover .chat-file__tile { background: color-mix(in srgb, currentColor 18%, transparent); }
  }
  .chat-file__text {
    flex: 1;
    min-width: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
  }
  .chat-file__name {
    display: flex;
    min-width: 0;
    font-size: 0.875rem;
    line-height: 1.25rem;
    font-weight: 500;
    white-space: pre;
  }
  .chat-file__head {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .chat-file__size {
    font-family: var(--font-mono);
    font-size: 0.75rem;
    line-height: 1rem;
    color: var(--quiet);
  }
  .chat-file__facts {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
  }
  .chat-file-body .badge {
    flex: none;
    background: var(--surface);
    color: var(--danger);
  }
  .chat-file--error { opacity: 0.7; }
  .chat-file__line {
    position: absolute;
    inset: auto 0 0;
    height: 2px;
    background: var(--soft);
  }
  .chat-file__line::after {
    content: "";
    position: absolute;
    inset: 0;
    background: currentColor;
    transform: scaleX(var(--done));
    transform-origin: 0 50%;
    transition: transform var(--duration-base) linear;
  }
  :dir(rtl) .chat-file__line::after { transform-origin: 100% 50%; }
  .chat-file__failed {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    padding-block: 0.25rem 0.5rem;
  }
  .chat-file-body--picture .chat-file__failed { padding: 0.25rem; }

  .chat-file-body.chat-file-body--app .chat-file__failed .btn-secondary {
    --btn-fg: var(--text);
    background: var(--surface);
    color: var(--text);
  }

  .chat-pic {
    position: relative;
    display: grid;
    max-width: 100%;
    margin: 0;
    border-radius: var(--radius-md);
    overflow: hidden;
  }
  .chat-pic__open {
    display: block;
    min-height: 0;
    padding: 0;
    border: 0;
    line-height: 0;
    cursor: zoom-in;
  }
  .chat-pic__open.chat-pic__open:active { transform: scale(0.985); }
  .chat-pic__open:focus-visible { outline-offset: -4px; outline-color: var(--accent); }
  .chat-preview-img {
    display: block;
    max-width: 100%;
    max-height: 22.5rem;
    border-radius: var(--radius-md);
    object-fit: contain;
    background: var(--soft);
    transition: opacity var(--duration-base) var(--ease-out);
  }
  .chat-file-body--waiting .chat-preview-img,
  .chat-file-body--sending .chat-preview-img,
  .chat-file-body--failed .chat-preview-img { opacity: 0.6; }
  .chat-pic__bar {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    column-gap: 0.25rem;
    min-width: 0;
    padding: 0.25rem 0.25rem 0;
  }
  .chat-pic__bar .chat-file__name {
    grid-column: 1;
    font-size: 0.75rem;
    line-height: 1rem;
    overflow: hidden;
  }
  .chat-pic__bar .chat-file__facts {
    grid-column: 1;
    min-width: 0;
    overflow: hidden;
  }
  .chat-pic__bar .chat-file__size {
    font-family: var(--font-sans);
    font-variant-numeric: tabular-nums;
    line-height: 1rem;
    white-space: normal;
  }
  .chat-pic__bar > .btn-icon {
    grid-column: 2;
    grid-row: 1 / span 2;
  }
  .chat-pic .chat-file__line { inset: auto 0 1.25rem; background: color-mix(in srgb, currentColor 35%, transparent); }
  @media (hover: hover) and (pointer: fine) {
    .chat-file-body--sent:not(.chat-file-body--app) .chat-pic__bar {
      position: absolute;
      inset: auto 0 0;
      min-height: 2.5rem;
      padding: 0.375rem 0.125rem 0.375rem 0.625rem;
      background: var(--surface);
      color: var(--text);
      opacity: 0;
      transition: opacity var(--duration-fast) var(--ease-out);
    }
    .chat-pic:is(:hover, :focus-within) .chat-pic__bar.chat-pic__bar { opacity: 1; }
  }
  @media (pointer: coarse), (hover: none) {
    .chat-pic__bar :is(.btn-ghost, .chat-file__name) { display: none; }
  }

  .chat-preview-skeleton {
    position: relative;
    overflow: hidden;
    width: 15rem;
    max-width: 100%;
    aspect-ratio: 4 / 3;
    border-radius: var(--radius-md);
    background: var(--soft);
  }
  .chat-preview-skeleton--text { aspect-ratio: 16 / 5; }
  .chat-preview-skeleton::after {
    content: "";
    position: absolute;
    inset: 0;
    background: var(--soft);
    animation: chat-skel-pulse var(--duration-shimmer) var(--ease-move) infinite;
  }
  @keyframes chat-skel-pulse {
    0%, 100% { opacity: 0; }
    50% { opacity: 1; }
  }
  @media (prefers-reduced-motion: reduce) {
    .chat-preview-skeleton::after { animation: none; opacity: 0; }
  }

  .chat-preview-text {
    width: 26rem;
    max-width: 100%;
    margin-block: 0 0.25rem;
    border-block-start: 1px solid color-mix(in srgb, currentColor 22%, transparent);
  }
  .chat-preview-code {
    max-height: calc(8 * 1rem + 0.75rem);
    margin: 0;
    padding-block-start: 0.75rem;
    overflow: hidden;
    font-family: var(--font-mono);
    font-size: 0.75rem;
    line-height: 1rem;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    color: inherit;
  }
  .chat-file-body--app .chat-preview-code {
    max-height: calc(8 * 1rem + 0.5rem);
    padding: 0.5rem 0.75rem 0;
  }
  .chat-file-body--app .chat-preview-code--open {
    max-height: 60dvh;
    padding-block-end: 0.5rem;
  }
  .chat-preview-code--open {
    max-height: 60dvh;
    overflow-y: auto;
  }
  .chat-preview-more {
    --btn-fg: currentColor;
    justify-content: start;
    padding-inline: 0;
    color: inherit;
  }
  .chat-preview-expand {
    display: block;
    width: 100%;
    min-height: 2.75rem;
    font-size: 0.75rem;
    font-weight: 600;
    text-align: center;
  }

  @media (forced-colors: active) {
    .chat-file__tile { border: 1px solid CanvasText; }
    .chat-file__line::after { background: Highlight; }
  }

  /* A picture is the bubble: only a thin edge of it is left around it. */
  :global(.chat-bubble.chat-bubble:has(.chat-file-body--picture)) { padding: 0.25rem; }
</style>
