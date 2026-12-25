<script lang="ts">
  import { untrack } from 'svelte';
  import { cubicOut } from 'svelte/easing';
  import { Sheet } from 'konsta/svelte';
  import { t, tApp } from '../../lib/t';
  import { aliasGradient, gradientFor, type Alias } from '../../lib/alias';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import { callLayout } from '../../lib/callLayout';
  import { streamMedia } from '../../lib/streamMedia';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import LockIcon from '../ui/LockIcon.svelte';
  import Odometer from '../ui/Odometer.svelte';
  import CallBar from './chat/CallBar.svelte';
  import CallMini from './chat/CallMini.svelte';
  import CallSettings from './chat/CallSettings.svelte';
  import CallTile from './chat/CallTile.svelte';
  import CallWaiting from './chat/CallWaiting.svelte';

  export type ChatCallPeer = {
    id: string;
    name: string;
    alias?: Alias;
    stream: MediaStream | null;
    state: string;
    muted: boolean;
    cameraOff: boolean;
    screenSharing: boolean;
    volume: number;
    audioMuted: boolean;
    audioLevel: number;
    speaking: boolean;
  };

  export type ChatCallFullscreenMedia = {
    name: string;
    stream: MediaStream;
    isScreen: boolean;
  };

  export type ChatCallFullscreenTarget = {
    source: 'local' | 'peer';
    peerId?: string;
  };

  interface Props {
    dict: Record<string, string>;
    appMode?: boolean;
    callActive: boolean;
    callError?: string;
    callPeers: ChatCallPeer[];
    /** Someone else is in the room, whether in the call or not. */
    others: boolean;
    serverQuality: string;
    serverLatencyMs?: number | null;
    localDisplayStream?: MediaStream | null;
    localHasVisibleVideo: boolean;
    localSpeaking: boolean;
    localAudioLevel: number;
    micMuted: boolean;
    cameraOff: boolean;
    screenSharing: boolean;
    callAudioMuted: boolean;
    callVolume: number;
    callChatUnread: boolean;
    blurWhenAway: boolean;
    blurred: boolean;
    alias: Alias;
    localName: string;
    audioInputDevices: MediaDeviceInfo[];
    videoInputDevices: MediaDeviceInfo[];
    audioOutputDevices: MediaDeviceInfo[];
    canSelectAudioOutput: boolean;
    relayTitle: string;
    relayStatusLabel: string;
    fullscreenMedia?: ChatCallFullscreenMedia | null;
    wide?: boolean;
    callStartedAt?: number;
    screenShareSupported?: boolean;
    pipSupported?: boolean;
    invited: boolean;
    minimized?: boolean;
    callSettingsOpen?: boolean;
    callChatOpen?: boolean;
    selectedAudioInputId?: string;
    selectedVideoInputId?: string;
    selectedAudioOutputId?: string;
    fullscreenOverlayEl?: HTMLDivElement | undefined;
    ontogglemic: () => void;
    ontogglecamera: () => void;
    ontogglescreen: () => void;
    onendcall: () => void;
    onclearerror: () => void;
    oninvite: () => void;
    onrefreshdevices: () => void;
    onaudioinputchange: () => void;
    onvideoinputchange: () => void;
    onaudiooutputchange: () => void;
    onsetvolume: (value: string) => void;
    onsetaudiomuted: (muted: boolean) => void;
    onsetpeeraudiomuted: (peerId: string, muted: boolean) => void;
    onsetpeervolume: (peerId: string, value: string) => void;
    onopenfullscreen: (target: ChatCallFullscreenTarget) => void;
    onclosefullscreen: () => void;
    onkeepplaying: (event?: Event) => void;
    onpreventcontextmenu: (event: MouseEvent) => void;
    onpip?: () => void;
    ontrapfocus?: (event: KeyboardEvent, root: HTMLElement) => void;
  }

  let {
    dict, appMode = false, callActive, callError = '', callPeers, others, serverQuality, serverLatencyMs = null,
    localDisplayStream = null, localHasVisibleVideo, localSpeaking, localAudioLevel, micMuted, cameraOff, screenSharing,
    callAudioMuted, callVolume, callChatUnread, blurWhenAway, blurred, alias, localName,
    audioInputDevices, videoInputDevices, audioOutputDevices, canSelectAudioOutput, relayTitle, relayStatusLabel,
    fullscreenMedia = null, wide = true, callStartedAt = 0, screenShareSupported = true, pipSupported = false, invited,
    minimized = $bindable(false), callSettingsOpen = $bindable(false), callChatOpen = $bindable(true),
    selectedAudioInputId = $bindable(''), selectedVideoInputId = $bindable(''), selectedAudioOutputId = $bindable(''),
    fullscreenOverlayEl = $bindable<HTMLDivElement | undefined>(undefined),
    ontogglemic, ontogglecamera, ontogglescreen, onendcall, onclearerror, oninvite, onrefreshdevices,
    onaudioinputchange, onvideoinputchange, onaudiooutputchange, onsetvolume, onsetaudiomuted,
    onsetpeeraudiomuted, onsetpeervolume, onopenfullscreen, onclosefullscreen, onkeepplaying, onpreventcontextmenu, onpip, ontrapfocus,
  }: Props = $props();

  const ME = 'me';
  const NARROW = 480;
  const SWAP_MS = 300;

  let now = $state(Date.now());
  $effect(() => {
    if (!callActive) return;
    now = Date.now();
    const timer = setInterval(() => { now = Date.now(); }, 1000);
    return () => clearInterval(timer);
  });

  function elapsed(ms: number): string {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const sec = String(total % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
  }

  const time = $derived(callStartedAt ? elapsed(now - callStartedAt) : elapsed(0));
  const away = $derived(blurWhenAway && blurred);
  const myFace = $derived(aliasGradient(alias, localName));
  const showsOf = (peer: ChatCallPeer) => (!peer.stream?.getVideoTracks().length ? 'face' as const : peer.screenSharing ? 'screen' as const : peer.cameraOff ? 'face' as const : 'camera' as const);
  const myShows = $derived(!localDisplayStream || !localHasVisibleVideo ? 'face' as const : screenSharing ? 'screen' as const : 'camera' as const);
  const audible = (peer: ChatCallPeer) => (callAudioMuted || peer.audioMuted ? 0 : callVolume * peer.volume);

  const miniVideo = $derived((callPeers.find((peer) => showsOf(peer) === 'screen') ?? callPeers.find((peer) => showsOf(peer) === 'camera'))?.stream ?? null);
  const crowd = $derived([
    { id: ME, name: localName, face: myFace, speaking: localSpeaking && !micMuted },
    ...callPeers.map((peer) => ({ id: peer.id, name: peer.name, face: gradientFor(peer.alias, peer.name), speaking: peer.speaking && !peer.muted })),
  ]);

  const alone = $derived(callPeers.length === 0);
  let company = $state(false);
  $effect(() => {
    if (!callActive) company = false;
    else if (!alone) company = true;
  });

  /** A call starts with the microphone off, and until it was on once somebody has to say so. */
  let spoke = $state(false);
  $effect(() => {
    if (!callActive) spoke = false;
    else if (!micMuted) spoke = true;
  });

  const secure = $derived(callPeers.some((peer) => peer.state === 'connected'));
  let shut = $state(false);
  $effect(() => {
    if (!secure) { shut = false; return; }
    const timer = setTimeout(() => { shut = true; }, prefersReducedMotion() ? 0 : 140);
    return () => clearTimeout(timer);
  });

  const sharedBy = $derived(callPeers.find((peer) => showsOf(peer) === 'screen')?.id ?? '');
  let picked = $state('');
  $effect(() => {
    void sharedBy;
    untrack(() => { picked = ''; });
  });
  const mainId = $derived.by(() => {
    if (alone) return ME;
    if (callPeers.length > 1 && !sharedBy) return null;
    return crowd.some((person) => person.id === picked) ? picked : sharedBy || callPeers[0].id;
  });
  const main = $derived(mainId === null ? null : crowd.findIndex((person) => person.id === mainId));
  const mainShows = $derived(mainId === ME ? myShows : mainId ? showsOf(callPeers.find((peer) => peer.id === mainId)!) : 'face');
  const pictures = $derived(myShows !== 'face' || callPeers.some((peer) => showsOf(peer) !== 'face'));
  const seats = $derived(alone && myShows === 'face');

  let stageW = $state(0);
  let stageH = $state(0);
  const side = $derived(stageW >= NARROW ? 160 : myShows === 'screen' ? 152 : 96);
  const rects = $derived(callLayout({ w: stageW, h: stageH, count: crowd.length, main, max: pictures ? 1280 : 420, side, over: mainShows !== 'screen' }));

  let swapping = $state(false);
  let swapTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => () => clearTimeout(swapTimer));
  function enlarge(id: string) {
    clearTimeout(swapTimer);
    swapping = !prefersReducedMotion();
    swapTimer = setTimeout(() => { swapping = false; }, SWAP_MS);
    picked = id;
  }
  const largeable = (index: number, id: string) => (main !== null && main !== index ? () => enlarge(id) : undefined);

  $effect(() => {
    if (!callActive || !navigator.mediaDevices?.addEventListener) return;
    const refresh = () => onrefreshdevices();
    navigator.mediaDevices.addEventListener('devicechange', refresh);
    return () => navigator.mediaDevices.removeEventListener('devicechange', refresh);
  });

  function showChat() {
    if (wide) callChatOpen = !callChatOpen;
    else minimized = true;
  }

  let place = { left: 0, top: 0, width: 0, height: 0 };
  function remember(node: HTMLElement) {
    const observer = new ResizeObserver(() => {
      if (node.offsetWidth) place = { left: node.offsetLeft, top: node.offsetTop, width: node.offsetWidth, height: node.offsetHeight };
    });
    observer.observe(node);
    return { destroy: () => observer.disconnect() };
  }

  function appear(_: Element) {
    return { duration: prefersReducedMotion() ? 0 : 180, easing: cubicOut, css: (at: number) => `opacity: ${at}` };
  }

  /** The thread takes its full width at once; the call fades over it from where it was. */
  function vanish(_: Element) {
    const { left, top, width, height } = place;
    return {
      duration: prefersReducedMotion() ? 0 : 120,
      easing: cubicOut,
      css: (at: number) => `position: absolute; z-index: 3; left: ${left}px; top: ${top}px; width: ${width}px; height: ${height}px; opacity: ${at}; pointer-events: none`,
    };
  }
</script>

{#snippet settings()}
  <CallSettings
    {dict}
    audioInputs={audioInputDevices}
    videoInputs={videoInputDevices}
    audioOutputs={audioOutputDevices}
    canSelectOutput={canSelectAudioOutput}
    bind:audioInputId={selectedAudioInputId}
    bind:videoInputId={selectedVideoInputId}
    bind:audioOutputId={selectedAudioOutputId}
    {micMuted}
    level={localAudioLevel}
    volume={callVolume}
    silent={callAudioMuted}
    people={callPeers.map((peer) => ({ id: peer.id, name: peer.name, face: gradientFor(peer.alias, peer.name), volume: peer.volume, audioMuted: peer.audioMuted }))}
    connection={relayStatusLabel}
    connectionTitle={relayTitle}
    screen={appMode && (screenShareSupported || screenSharing) ? { on: screenSharing, toggle: () => { callSettingsOpen = false; ontogglescreen(); } } : undefined}
    onaudioinput={onaudioinputchange}
    onvideoinput={onvideoinputchange}
    onaudiooutput={onaudiooutputchange}
    onvolume={onsetvolume}
    onsilent={onsetaudiomuted}
    onpersonvolume={onsetpeervolume}
    onpersonmuted={onsetpeeraudiomuted}
  />
{/snippet}

{#if callActive}
  <div class="call" class:call--site={!appMode} class:call--mini={minimized} use:remember in:appear out:vanish>
    {#if minimized}
      <CallMini
        {dict}
        people={crowd}
        stream={miniVideo}
        quality={serverQuality}
        {time}
        {micMuted}
        {away}
        onopen={() => { minimized = false; }}
        onpip={pipSupported ? onpip : undefined}
        onmic={ontogglemic}
        onend={onendcall}
        {onkeepplaying}
      />
    {/if}
    <div class="call__stage" inert={minimized || undefined}>
      <div class="call__top">
        <div class="call__status">
          <span class="call__clock" title={[`${crowd.length} ${t(dict, 'chat.callParticipants')}`, serverLatencyMs === null ? '' : `${serverLatencyMs} ms`, relayTitle].filter(Boolean).join(' · ')}>
            <span class="call__dot call__dot--{serverQuality}"></span>
            <span class="call__time"><Odometer text={time} /></span>
          </span>
          {#if secure && !appMode}
            <span class="call__safe swap-in" title={t(dict, 'chat.callE2eeTitle')}><LockIcon locked={shut} />{t(dict, 'chat.callSecure')}</span>
          {/if}
        </div>
        {#if pipSupported && onpip}
          <button type="button" class="btn-ghost btn-sm btn-icon call__top-btn" title={t(dict, 'chat.callPopOut')} aria-label={t(dict, 'chat.callPopOut')} onclick={onpip}><Icon name="picture-in-picture-2" size={20} /></button>
        {/if}
        <button type="button" class="btn-ghost btn-sm btn-icon call__top-btn" title={t(dict, 'chat.callMinimize')} aria-label={t(dict, 'chat.callMinimize')} onclick={() => { minimized = true; callSettingsOpen = false; }}><Icon name="chevron-down" size={20} /></button>
      </div>

      <div class="call__grid" class:call__grid--seats={seats} class:call__grid--swapping={swapping} bind:clientWidth={stageW} bind:clientHeight={stageH}>
        <CallTile
          {dict}
          name={localName}
          face={myFace}
          shows={myShows}
          stream={localDisplayStream}
          mine
          off={micMuted}
          speaking={localSpeaking}
          level={localAudioLevel}
          rect={seats ? undefined : rects[0]}
          small={main !== null && main !== 0}
          bare={seats}
          {away}
          onlarge={largeable(0, ME)}
          onfull={() => onopenfullscreen({ source: 'local' })}
          onstop={ontogglescreen}
          {onkeepplaying}
          {onpreventcontextmenu}
        />
        {#if seats}<CallWaiting seat {dict} others={others} left={company} {invited} {oninvite} onend={onendcall} />{/if}
        {#each callPeers as peer, index (peer.id)}
          <CallTile
            {dict}
            name={peer.name}
            face={gradientFor(peer.alias, peer.name)}
            shows={showsOf(peer)}
            stream={peer.stream}
            volume={audible(peer)}
            sinkId={selectedAudioOutputId}
            off={peer.muted}
            speaking={peer.speaking}
            level={peer.audioLevel}
            link={peer.state}
            rect={rects[index + 1]}
            small={main !== null && main !== index + 1}
            {away}
            onlarge={largeable(index + 1, peer.id)}
            onfull={() => onopenfullscreen({ source: 'peer', peerId: peer.id })}
            {onkeepplaying}
            {onpreventcontextmenu}
          />
        {/each}
      </div>
      {#if alone}<CallWaiting {dict} {others} left={company} {invited} {oninvite} onend={onendcall} />{/if}
    </div>

    <div class="call__foot">
      {#if callError}
        <div class="toast toast--contained call__toast" role="alert">
          <Icon name="circle-exclamation-point" class="call__toast-icon" />
          <span>{callError}</span>
          <button type="button" class="btn-ghost btn-sm btn-icon call__toast-close" aria-label={t(dict, 'common.close')} title={t(dict, 'common.close')} onclick={onclearerror}><Icon name="x" /></button>
        </div>
      {/if}
      {#if secure && micMuted && !spoke && !minimized}
        <p class="call__unheard swap-in">{t(dict, 'chat.callUnheard')}<button type="button" class="btn btn-sm" onclick={ontogglemic}><Icon name="mic" />{t(dict, 'chat.callUnmute')}</button></p>
      {/if}
      <CallBar
        {dict}
        {appMode}
        {micMuted}
        level={localAudioLevel}
        {cameraOff}
        {screenSharing}
        {screenShareSupported}
        settingsOpen={callSettingsOpen}
        chatOpen={wide ? callChatOpen : undefined}
        unread={callChatUnread}
        inert={minimized}
        onmic={ontogglemic}
        oncamera={ontogglecamera}
        onscreen={ontogglescreen}
        onsettings={() => { callSettingsOpen = !callSettingsOpen; }}
        onchat={showChat}
        onend={onendcall}
      />
    </div>
  </div>
{/if}

{#if appMode}
  <Sheet opened={callActive && callSettingsOpen} inert={!callSettingsOpen} onBackdropClick={() => { callSettingsOpen = false; }} class="app-sheet call-settings pb-safe" role="dialog" aria-modal="true" aria-labelledby="app-call-settings-title" onkeydown={(e: KeyboardEvent) => ontrapfocus?.(e, e.currentTarget as HTMLElement)}>
    <div class="app-sheet__handle"></div>
    {#if callActive}
      <div class="call__settings">
        <div class="app-sheet-bar">
          <span class="app-sheet-bar__btn app-sheet-bar__btn--spacer" aria-hidden="true"></span>
          <h3 id="app-call-settings-title" class="app-sheet-bar__title">{t(dict, 'chat.callAudioAndDevices')}</h3>
          <button type="button" class="btn-ghost app-sheet-bar__btn" onclick={() => { callSettingsOpen = false; }} aria-label={t(dict, 'common.close')}><Icon name="x" size={20} /></button>
        </div>
        {@render settings()}
      </div>
    {/if}
  </Sheet>
{:else if callActive}
  <Modal bind:open={callSettingsOpen} {dict} size="sm" class={blurWhenAway && blurred ? 'call-settings chat-away' : 'call-settings'} title={t(dict, 'chat.callAudioAndDevices')} initialFocus=".modal__close">
    {@render settings()}
  </Modal>
{/if}

{#if fullscreenMedia}
  <div class="chat-call-fullscreen" bind:this={fullscreenOverlayEl} role="dialog" aria-modal="true" aria-label={fullscreenMedia.name} tabindex="-1">
    <div class="chat-call-fullscreen__bar">
      <div class="chat-call-fullscreen__meta">
        {#if fullscreenMedia.isScreen}<Icon name="monitor" label={t(dict, 'chat.callScreenSharing')} />{/if}
        <span>{fullscreenMedia.name}</span>
      </div>
      <button type="button" class="btn-secondary btn-icon chat-call-fullscreen__action" title={t(dict, 'chat.callExitFullscreen')} aria-label={t(dict, 'chat.callExitFullscreen')} onclick={() => onclosefullscreen()}><Icon name="minimize" size={20} /></button>
    </div>
    <video
      class="chat-call-fullscreen__video"
      class:chat-away={blurWhenAway && blurred}
      use:streamMedia={{ stream: fullscreenMedia.stream, muted: true, volume: 0 }}
      autoplay
      muted
      playsinline
      controlslist="nodownload nofullscreen noremoteplayback"
      disablepictureinpicture
      disableremoteplayback
      onpause={onkeepplaying}
      oncontextmenu={onpreventcontextmenu}
    ></video>
  </div>
{/if}

<style>
  .call {
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    background: var(--call-bg);
    color: var(--call-text);
  }
  .call--site:not(.call--mini) {
    --bg: var(--call-bg);
    --surface: var(--call-surface);
    --surface-2: var(--call-surface-2);
    --line: var(--call-line);
    --line-soft: var(--call-line);
    --text: var(--call-text);
    --muted: var(--call-muted);
  }
  .call__stage {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.5rem 0.75rem 0;
  }
  .call__top {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    min-height: 2rem;
  }
  .call__status {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 1rem;
    font-size: 0.875rem;
    line-height: 1.25rem;
    color: var(--call-muted);
    white-space: nowrap;
  }
  .call__clock, .call__safe {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
  }
  .call__safe { gap: 0.375rem; }
  .call__safe :global(.icon) { color: var(--accent); }
  .call__time {
    font-family: var(--font-mono);
    color: var(--call-text);
  }
  .call__dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--call-muted);
  }
  .call__dot--good { background: var(--accent); }
  .call__dot--fair { background: var(--warn); }
  .call__dot--poor,
  .call__dot--offline { background: var(--danger); }
  .call__grid {
    position: relative;
    flex: 1;
    min-height: 0;
    animation: call-in var(--duration-base) var(--ease-out);
  }
  @keyframes call-in { from { transform: scale(0.98); } }
  .call__grid--seats {
    --seat: 6rem;
    display: flex;
    align-items: flex-end;
    justify-content: center;
    gap: 1.5rem;
  }
  .call__grid--seats > :global(.seat) { padding-bottom: 3.25rem; }
  .call__grid--seats + :global(.waiting) { flex: 1; align-content: start; }
  .call__grid--swapping > :global(.call__tile) {
    transition: left var(--duration-sheet) var(--ease-move), top var(--duration-sheet) var(--ease-move), width var(--duration-sheet) var(--ease-move), height var(--duration-sheet) var(--ease-move);
  }
  .call__foot { position: relative; }
  .call__unheard {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 0.25rem 0.75rem;
    margin: 0;
    padding: 0.75rem 0.75rem 0;
    font-size: 0.875rem;
    line-height: 1.25rem;
    color: var(--call-text);
  }
  .call__toast {
    --toast-offset: calc(100% + 0.25rem);
    padding-inline-end: 0.5rem;
  }
  .call__toast :global(.call__toast-icon) { color: var(--danger); }
  .call__toast-close { flex: none; }
  .call--mini { background: transparent; color: inherit; }
  .call--mini > :is(.call__stage, .call__foot) {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    opacity: 0;
    pointer-events: none;
    clip-path: inset(50%);
  }
  :global(.chat-body:has(> .call)) { position: relative; }
  :global(.chat-body--call.chat-body--call-mini) { flex-direction: column !important; }
  :global(.chat-body--call-mini) > .call {
    flex: none !important;
    min-height: 0 !important;
  }
  :global(.chat-body--call-mini > .chat-thread) {
    flex: 1 1 auto !important;
    border-left: 0 !important;
  }
  :global(.chat-body--call) > .call {
    flex: 1 1 58%;
    min-height: 15rem;
    overflow: hidden;
  }
  :global(.chat-body--call > .chat-thread) {
    flex: 1 1 42%;
    min-height: 11.25rem;
  }
  :global(.chat-body.chat-body--chat-hidden > .chat-thread) { display: none; }
  @container chat-body (min-width: 760px) {
    :global(.chat-container .chat-body.chat-body--call:not(.chat-body--call-mini)) { flex-direction: row; }
    :global(.chat-body--call) > .call {
      flex: 1 1 auto;
      min-height: 0;
    }
  }
  @media (max-height: 760px) {
    .call__grid--seats { --seat: 4.5rem; }
  }
  @media (forced-colors: active) {
    .call__dot { forced-color-adjust: none; }
  }

  .chat-call-fullscreen {
    position: fixed;
    inset: 0;
    z-index: 1000;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--call-bg);
    outline: none;
  }
  .chat-call-fullscreen__video {
    width: 100vw;
    height: 100dvh;
    object-fit: contain;
    background: var(--call-bg);
  }
  .chat-call-fullscreen__bar {
    position: absolute;
    top: max(1rem, env(safe-area-inset-top));
    left: max(1rem, env(safe-area-inset-left));
    right: max(1rem, env(safe-area-inset-right));
    z-index: 2;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    pointer-events: none;
  }
  .chat-call-fullscreen__meta {
    min-width: 0;
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 2rem;
    padding: 0 0.75rem;
    border: 1px solid var(--call-line);
    border-radius: var(--radius-md);
    background: var(--call-surface);
    font-size: 0.875rem;
    line-height: 1.25rem;
    font-weight: 500;
    color: var(--call-text);
  }
  .chat-call-fullscreen__meta span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chat-call-fullscreen__action { pointer-events: auto; }
</style>
