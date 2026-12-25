<script lang="ts">
  import { t } from '../../../lib/t';
  import type { Rect } from '../../../lib/callLayout';
  import { arrive } from '../../../lib/motion';
  import { streamMedia } from '../../../lib/streamMedia';
  import Icon from '../../Icon.svelte';

  interface Props {
    dict: Record<string, string>;
    name: string;
    face: string;
    /** What the tile shows: a shared screen, a camera, or the picture of the person. */
    shows: 'screen' | 'camera' | 'face';
    stream: MediaStream | null;
    /** My own tile makes no sound. */
    mine?: boolean;
    volume?: number;
    sinkId?: string;
    off: boolean;
    speaking: boolean;
    level: number;
    /** State of the connection to this person, "connected" for me. */
    link?: string;
    rect?: Rect;
    /** Beside a larger tile. */
    small?: boolean;
    /** Nobody else is here: a face without a box around it. */
    bare?: boolean;
    away: boolean;
    onlarge?: () => void;
    onfull: () => void;
    onstop?: () => void;
    onkeepplaying: (event?: Event) => void;
    onpreventcontextmenu: (event: MouseEvent) => void;
  }

  let {
    dict, name, face, shows, stream, mine = false, volume = 0, sinkId, off, speaking, level, link = 'connected',
    rect, small = false, bare = false, away, onlarge, onfull, onstop, onkeepplaying, onpreventcontextmenu,
  }: Props = $props();

  let upright = $state(false);
  /** The first picture has arrived. Until then the face stays. */
  let live = $state(false);
  const measure = (event: Event) => {
    const video = event.currentTarget as HTMLVideoElement;
    upright = video.videoHeight > video.videoWidth;
    live = video.videoWidth > 0;
  };
  const pictured = $derived(shows !== 'face' && Boolean(stream));
  $effect(() => { if (!pictured) live = false; });
  const talking = $derived(speaking && !off);
  const sharing = $derived(mine && shows === 'screen');
  const label = $derived(mine ? t(dict, 'chat.callYou') : name);
  const linkText = $derived(link === 'failed' ? t(dict, 'chat.callConnectionFailed') : t(dict, 'chat.callPeerConnecting'));
</script>

{#snippet state()}
  {#if link === 'failed'}<Icon name="circle-exclamation-point" class="call__failed" label={linkText} />
  {:else if link !== 'connected'}<span class="spinner call__linking" role="img" aria-label={linkText} title={linkText}></span>
  {:else if off}<Icon name="mic-off" label={t(dict, 'chat.callMuted')} />{/if}
{/snippet}

<div
  class="call__tile"
  class:call__tile--picture={live}
  class:call__tile--small={small}
  class:call__tile--bare={bare}
  class:call__tile--speaking={talking}
  class:chat-away={away}
  style:--voice={Math.min(1, (off ? 0 : level) * 2)}
  style:left={rect && `${rect.x}px`}
  style:top={rect && `${rect.y}px`}
  style:width={rect && `${rect.w}px`}
  style:height={rect && `${rect.h}px`}
  {@attach (node) => { if (!mine) arrive(node, { y: 8 }); }}
>
  {#if pictured}
    <video
      class="call__video"
      class:call__video--dark={!live}
      class:call__video--whole={shows === 'screen'}
      class:call__video--upright={upright}
      use:streamMedia={{ stream, muted: mine || !volume, volume, sinkId }}
      autoplay
      muted={mine || undefined}
      playsinline
      controlslist="nodownload nofullscreen noremoteplayback"
      disablepictureinpicture
      disableremoteplayback
      onresize={measure}
      onloadedmetadata={measure}
      onpause={onkeepplaying}
      oncontextmenu={onpreventcontextmenu}
      ondblclick={onfull}
    ></video>
  {:else if stream && !mine}
    <audio
      use:streamMedia={{ stream, muted: !volume, volume, sinkId }}
      autoplay
      controlslist="nodownload noremoteplayback"
      disableremoteplayback
      onpause={onkeepplaying}
      oncontextmenu={onpreventcontextmenu}
    ></audio>
  {/if}
  {#if !live}
    <div class="call__person">
      <span class="call__face" class:call__face--off={off}><span class="call__avatar" style="background: {face}" role="img" aria-label={label}></span></span>
      <p class="call__name call__who" aria-hidden="true">{label}</p>
      <p class="call__state">
        {#if link !== 'connected'}{@render state()}<span aria-hidden="true">{linkText}</span>
        {:else if off}<Icon name="mic-off" />{t(dict, 'chat.callMuted')}{/if}
      </p>
    </div>
  {/if}

  {#if onlarge}
    <button type="button" class="btn-ghost call__swap" title={t(dict, 'chat.callShowLarge').replace('{name}', label)} aria-label={t(dict, 'chat.callShowLarge').replace('{name}', label)} onclick={onlarge}></button>
  {/if}

  <div class="call__name call__chip">
    {#if shows === 'screen'}<Icon name="monitor" label={sharing ? undefined : t(dict, 'chat.callScreenSharing')} />{/if}
    <span class="call__chip-name">{sharing ? t(dict, 'chat.callYouShare') : label}</span>
    {@render state()}
  </div>

  {#if sharing && onstop}
    <button type="button" class="btn-secondary btn-sm call__stop" onclick={onstop}>{t(dict, 'chat.callStop')}</button>
  {/if}
  {#if shows !== 'face' && !small}
    <button type="button" class="btn-secondary btn-sm btn-icon call__corner" title={t(dict, 'chat.callEnterFullscreen')} aria-label={t(dict, 'chat.callEnterFullscreen')} onclick={onfull}><Icon name="maximize" /></button>
  {/if}
</div>

<style>
  .call__tile {
    position: absolute;
    container: call-tile / size;
    display: grid;
    place-items: center;
    overflow: hidden;
    border: 1px solid var(--call-line);
    border-radius: var(--radius-lg);
    background: var(--call-surface);
  }
  .call__tile--small { z-index: 1; }
  .call__tile--bare {
    position: static;
    container-type: normal;
    overflow: visible;
    border: 0;
    background: none;
  }
  .call__tile--picture::after {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: calc(var(--radius-lg) - 1px);
    pointer-events: none;
    transition: box-shadow var(--duration-fast) var(--ease-out);
  }
  .call__tile--picture.call__tile--speaking::after {
    box-shadow: inset 0 0 0 calc(2px + var(--voice) * 2px) var(--accent);
  }
  .call__video {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    background: var(--call-bg);
  }
  .call__video--whole { object-fit: contain; }
  .call__video--dark { opacity: 0; }
  @container call-tile (min-aspect-ratio: 1 / 1) {
    .call__video--upright { object-fit: contain; }
  }
  .call__person {
    display: grid;
    justify-items: center;
    min-width: 0;
    max-width: 100%;
    padding: 0.75rem;
  }
  .call__face {
    display: block;
    --grow: 4px;
    border-radius: 50%;
    transition: box-shadow var(--duration-fast) var(--ease-out), filter var(--duration-base) var(--ease-out), opacity var(--duration-base) var(--ease-out);
  }
  .call__face--off {
    filter: grayscale(1);
    opacity: 0.7;
  }
  .call__tile--speaking .call__face {
    box-shadow: 0 0 0 calc(2px + var(--voice) * var(--grow)) var(--accent);
  }
  .call__avatar {
    display: block;
    width: clamp(2rem, 40cqmin, 9rem);
    aspect-ratio: 1;
    border-radius: 50%;
    background-color: var(--call-bg);
  }
  .call__tile--bare .call__person { padding: 0; }
  .call__tile--bare .call__avatar { width: var(--seat); }
  .call__who {
    margin: 0.75rem 0 0;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 1.125rem;
    line-height: 1.75rem;
    font-weight: 600;
    color: var(--call-text);
  }
  .call__state {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    min-height: 1.25rem;
    margin: 0;
    font-size: 0.875rem;
    line-height: 1.25rem;
    color: var(--call-muted);
  }
  .call__tile--bare .call__who {
    font-size: 0.875rem;
    line-height: 1.25rem;
    font-weight: 500;
  }
  .call__chip {
    position: absolute;
    left: 0.375rem;
    bottom: 0.375rem;
    max-width: calc(100% - 0.75rem);
    display: flex;
    align-items: center;
    gap: 0.375rem;
    min-height: 1.5rem;
    padding: 0 0.5rem;
    border-radius: var(--radius-md);
    background: var(--call-bg);
    font-size: 0.75rem;
    line-height: 1rem;
    font-weight: 500;
    color: var(--call-text);
    pointer-events: none;
  }
  .call__chip-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .call__tile--bare .call__chip,
  .call__tile:not(.call__tile--picture, .call__tile--small) .call__chip { display: none; }
  .call__tile--small :is(.call__who, .call__state) { display: none; }
  .call__tile--small .call__face { --grow: 2px; }
  /* On a phone the own tile stands in the corner of this one. The words stay clear of it. */
  @container call-tile (max-width: 30rem) and (max-aspect-ratio: 11 / 10) and (min-height: 160px) {
    .call__tile:not(.call__tile--small, .call__tile--bare) > .call__person { padding-bottom: 5rem; }
  }
  @container call-tile (max-height: 159px) {
    .call__tile .call__person .call__name,
    .call__state { display: none; }
    .call__tile .call__chip.call__chip.call__chip { display: flex; }
    .call__person { padding: 0 0 1.25rem; }
  }
  @container call-tile (max-width: 119px) {
    .call__chip { padding: 0 0.25rem; }
    .call__chip-name { display: none; }
    .call__chip:not(:has(:global(.icon), .spinner)) { visibility: hidden; }
    .call__person { padding: 0; }
  }
  .call__chip :global(.call__failed) { color: var(--danger); }
  .call__linking { width: 0.75rem; height: 0.75rem; }
  .call__swap {
    position: absolute;
    inset: 0;
    height: auto;
    border-radius: calc(var(--radius-lg) - 1px);
  }
  .call__swap:focus-visible { outline-offset: -2px; }
  @media (hover: hover) and (pointer: fine) {
    .call__swap:hover { background: color-mix(in srgb, var(--call-text) 8%, transparent); }
  }
  .call__stop {
    position: absolute;
    right: 0.375rem;
    top: 0.375rem;
  }
  .call__corner {
    position: absolute;
    top: 0.5rem;
    right: 0.5rem;
    transition: opacity var(--duration-fast) var(--ease-out);
  }
  @media (hover: hover) and (pointer: fine) {
    .call__corner { opacity: 0; }
    .call__tile:hover .call__corner,
    .call__corner:focus-visible { opacity: 1; }
  }
  @media (prefers-reduced-motion: reduce) {
    .call__tile--speaking .call__face { box-shadow: 0 0 0 2px var(--accent); }
  }
  :global(:root[data-app-reduce-motion="1"]) .call__tile--speaking .call__face { box-shadow: 0 0 0 2px var(--accent); }
  @media (forced-colors: active) {
    .call__tile--speaking { outline: 2px solid Highlight; }
    .call__avatar { forced-color-adjust: none; }
  }
</style>
