<script lang="ts">
  import { t, tApp } from '../../lib/t';
  import { aliasGradient, gradientFor, type Alias } from '../../lib/alias';
  import Icon from '../Icon.svelte';
  import { roving } from '../ui/roving';
  import ToolStatus from './ToolStatus.svelte';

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

  type StreamMediaOptions = MediaStream | null | undefined | {
    stream: MediaStream | null | undefined;
    muted?: boolean;
    volume?: number;
    sinkId?: string;
  };

  type TileFit = { count: number; ratio: number; max: number };

  let {
    dict,
    appMode = false,
    callActive,
    callError = '',
    callPeers,
    serverQuality,
    serverLatencyMs = null,
    callHasScreenSharing,
    callHasVideo,
    localDisplayStream = null,
    localHasVisibleVideo,
    localSpeaking,
    localAudioLevel,
    micMuted,
    cameraOff,
    screenSharing,
    callAudioMuted,
    callVolume,
    callChatUnread,
    blurWhenAway,
    blurred,
    alias,
    localName,
    audioInputDevices,
    videoInputDevices,
    audioOutputDevices,
    canSelectAudioOutput,
    relayTitle,
    relayStatusLabel,
    fullscreenMedia = null,
    wide = true,
    callStartedAt = 0,
    screenShareSupported = true,
    pipSupported = false,
    minimized = $bindable(false),
    callSettingsOpen = $bindable(false),
    callChatOpen = $bindable(true),
    selectedAudioInputId = $bindable(''),
    selectedVideoInputId = $bindable(''),
    selectedAudioOutputId = $bindable(''),
    fullscreenOverlayEl = $bindable<HTMLDivElement | undefined>(undefined),
    ontogglemic,
    ontogglecamera,
    ontogglescreen,
    onendcall,
    onrefreshdevices,
    onaudioinputchange,
    onvideoinputchange,
    onaudiooutputchange,
    onsetvolume,
    onsetaudiomuted,
    onsetblurwhenaway,
    onsetpeeraudiomuted,
    onsetpeervolume,
    onopenfullscreen,
    onclosefullscreen,
    onkeepplaying,
    onpreventcontextmenu,
    onpip,
  }: {
    dict: Record<string, string>;
    appMode?: boolean;
    callActive: boolean;
    callError?: string;
    callPeers: ChatCallPeer[];
    serverQuality: string;
    serverLatencyMs?: number | null;
    callHasScreenSharing: boolean;
    callHasVideo: boolean;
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
    onrefreshdevices: () => void;
    onaudioinputchange: () => void;
    onvideoinputchange: () => void;
    onaudiooutputchange: () => void;
    onsetvolume: (value: string) => void;
    onsetaudiomuted: (muted: boolean) => void;
    onsetblurwhenaway: (enabled: boolean) => void;
    onsetpeeraudiomuted: (peerId: string, muted: boolean) => void;
    onsetpeervolume: (peerId: string, value: string) => void;
    onopenfullscreen: (target: ChatCallFullscreenTarget) => void;
    onclosefullscreen: () => void;
    onkeepplaying: (event?: Event) => void;
    onpreventcontextmenu: (event: MouseEvent) => void;
    onpip?: () => void;
  } = $props();

  let now = $state(Date.now());
  $effect(() => {
    if (!callActive || !minimized) return;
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

  const miniVideo = $derived(
    callPeers.find((peer) => peer.stream && peer.screenSharing)?.stream
      ?? callPeers.find((peer) => peer.stream && peer.stream.getVideoTracks().length && !peer.cameraOff)?.stream
      ?? null,
  );
  const speakingPeer = $derived(callPeers.find((peer) => peer.speaking && !peer.muted));

  function showChat() {
    if (wide) callChatOpen = !callChatOpen;
    else minimized = true;
  }

  function mediaElementHasLiveStream(node: HTMLMediaElement): boolean {
    const stream = node.srcObject instanceof MediaStream ? node.srcObject : null;
    return Boolean(stream?.getTracks().some((track) => track.readyState === 'live'));
  }

  function ensureMediaElementPlaying(node: HTMLMediaElement) {
    if (!mediaElementHasLiveStream(node) || !node.paused) return;
    void node.play().catch(() => {});
  }

  function supportsAudioOutputSelection(): boolean {
    if (typeof HTMLMediaElement === 'undefined') return false;
    return 'setSinkId' in HTMLMediaElement.prototype;
  }

  function applyAudioOutputDevice(node: HTMLMediaElement, sinkId: string | undefined) {
    if (!supportsAudioOutputSelection()) return;
    const outputNode = node as HTMLMediaElement & { setSinkId?: (sinkId: string) => Promise<void>; sinkId?: string };
    const nextSink = sinkId || '';
    if (!outputNode.setSinkId || outputNode.sinkId === nextSink) return;
    void outputNode.setSinkId(nextSink).catch(() => {});
  }

  function getStreamMediaOptions(options: StreamMediaOptions) {
    if (options && typeof options === 'object' && 'stream' in options) {
      return options;
    }
    return { stream: options };
  }

  function applyStreamMediaOptions(node: HTMLMediaElement, options: StreamMediaOptions) {
    const next = getStreamMediaOptions(options);
    if (node.srcObject !== next.stream) node.srcObject = next.stream ?? null;
    if (typeof next.muted === 'boolean') node.muted = next.muted;
    if (typeof next.volume === 'number') node.volume = Math.max(0, Math.min(1, next.volume));
    applyAudioOutputDevice(node, next.sinkId);
    ensureMediaElementPlaying(node);
  }

  function fitTiles(node: HTMLElement, options: TileFit) {
    let current = options;
    const gap = 8;
    const apply = () => {
      const w = node.clientWidth - 2;
      const h = node.clientHeight - 2;
      if (!w || !h) return;
      const n = Math.max(1, current.count);
      let best = 0;
      for (let cols = 1; cols <= n; cols++) {
        const rows = Math.ceil(n / cols);
        const byWidth = (w - (cols - 1) * gap) / cols;
        const byHeight = ((h - (rows - 1) * gap) / rows) * current.ratio;
        best = Math.max(best, Math.min(byWidth, byHeight));
      }
      node.style.setProperty('--tile-w', `${Math.floor(Math.min(best, current.max))}px`);
      node.style.setProperty('--tile-ratio', String(current.ratio));
    };
    const observer = new ResizeObserver(apply);
    observer.observe(node);
    apply();
    return {
      update(next: TileFit) { current = next; apply(); },
      destroy() { observer.disconnect(); },
    };
  }

  function focusOnOpen(node: HTMLElement) {
    if (appMode || node.contains(document.activeElement)) return;
    const from = document.activeElement;
    if (from instanceof HTMLElement && from.matches('[data-call-settings-trigger]')) node.focus({ preventScroll: true });
  }

  function streamMedia(node: HTMLMediaElement, options: StreamMediaOptions) {
    applyStreamMediaOptions(node, options);
    return {
      update(next: StreamMediaOptions) {
        applyStreamMediaOptions(node, next);
      },
      destroy() {
        node.srcObject = null;
      },
    };
  }
</script>

    {#if callActive || callError}
      <div class="call" class:call--site={!appMode} class:call--error={!callActive && Boolean(callError)} class:call--mini={callActive && minimized}>
        {#if callActive && minimized}
          <div class="call-mini">
            <button type="button" class={appMode ? 'call-mini__main' : 'btn-ghost call-mini__open'} on:click={() => { minimized = false; }} aria-label={appMode ? t(dict, 'chat.callReturn') : undefined}>
              {#if !appMode}<span class="sr-only">{t(dict, 'chat.callReturn')}</span>{/if}
              {#if miniVideo}
                <video class="call-mini__video" class:chat-away={blurWhenAway && blurred} use:streamMedia={{ stream: miniVideo, muted: true, volume: 0 }} autoplay muted playsinline disablepictureinpicture disableremoteplayback on:pause={onkeepplaying}></video>
              {:else}
                <span class="call-mini__avatars" aria-hidden="true">
                  <span class="call-mini__avatar" class:call-mini__avatar--speaking={localSpeaking && !micMuted} style="background: {aliasGradient(alias, localName)}"></span>
                  {#each callPeers.slice(0, 3) as peer (peer.id)}
                    <span class="call-mini__avatar" class:call-mini__avatar--speaking={peer.speaking && !peer.muted} style="background: {gradientFor(peer.alias, peer.name)}"></span>
                  {/each}
                </span>
              {/if}
              <span class="call-mini__text">
                <span class="call-mini__title"><span class="call__dot call__dot--{serverQuality}"></span>{t(dict, 'chat.callInCall')} · {callPeers.length + 1}</span>
                <span class="call-mini__sub">{speakingPeer ? t(dict, 'chat.callNameSpeaking').replace('{name}', speakingPeer.name) : callStartedAt ? elapsed(now - callStartedAt) : t(dict, 'chat.callE2ee')}</span>
              </span>
            </button>
            {#if pipSupported && onpip}
              <button type="button" class={appMode ? 'call-mini__btn' : 'btn-ghost btn-icon'} title={t(dict, 'chat.callPopOut')} aria-label={t(dict, 'chat.callPopOut')} on:click={onpip}>
                <Icon name="picture-in-picture-2" size={20} />
              </button>
            {/if}
            {#if appMode}
              <button type="button" class="call-mini__btn" class:call-mini__btn--off={micMuted} title={micMuted ? t(dict, 'chat.callUnmute') : t(dict, 'chat.callMute')} aria-label={micMuted ? t(dict, 'chat.callUnmute') : t(dict, 'chat.callMute')} aria-pressed={!micMuted} on:click={ontogglemic}>
                <Icon name={micMuted ? 'mic-off' : 'mic'} size={20} />
              </button>
            {:else}
              <button type="button" class="btn-ghost btn-icon" title={t(dict, 'chat.callMute')} aria-label={t(dict, 'chat.callMute')} aria-pressed={micMuted} on:click={ontogglemic}>
                <Icon name={micMuted ? 'mic-off' : 'mic'} />
              </button>
            {/if}
            <button type="button" class={appMode ? 'call-mini__btn call-mini__btn--leave' : 'btn-danger btn-icon'} title={t(dict, 'chat.callHangUp')} aria-label={t(dict, 'chat.callHangUp')} on:click={onendcall}>
              <Icon name="phone-off" size={20} />
            </button>
          </div>
        {/if}
        {#if callActive}
          <div class="call__stage" inert={minimized || undefined}>
            <div class="call__top">
            <div class="call__status" title={relayTitle}>
              <span class="call__dot call__dot--{serverQuality}"></span>
              <span>{callHasScreenSharing ? t(dict, 'chat.callScreenActive') : callHasVideo ? t(dict, 'chat.callVideoActive') : t(dict, 'chat.callAudioActive')}</span>
              <span aria-hidden="true">·</span>
              <span class="call__count" role="img" aria-label={`${callPeers.length + 1} ${t(dict, 'chat.callParticipants')}`}>
                <Icon name="users" />
                <span aria-hidden="true">{callPeers.length + 1}</span>
              </span>
              <span aria-hidden="true">·</span>
              <span class="call__count" title={tApp(dict, 'chat.callE2eeTitle', appMode)}>
                <Icon name="lock" />
                <span>{t(dict, 'chat.callE2ee')}</span>
              </span>
              {#if serverLatencyMs !== null && !appMode}<span class="call__latency"><span aria-hidden="true">·</span><span>{serverLatencyMs} ms</span></span>{/if}
            </div>
            <div class="call__top-actions">
              {#if pipSupported && onpip}
                <button type="button" class={appMode ? 'call__top-btn' : 'btn-ghost btn-sm btn-icon'} title={t(dict, 'chat.callPopOut')} aria-label={t(dict, 'chat.callPopOut')} on:click={onpip}>
                  <Icon name="picture-in-picture-2" size={20} />
                </button>
              {/if}
              <button type="button" class={appMode ? 'call__top-btn' : 'btn-ghost btn-sm btn-icon'} title={t(dict, 'chat.callMinimize')} aria-label={t(dict, 'chat.callMinimize')} on:click={() => { minimized = true; callSettingsOpen = false; }}>
                <Icon name="chevron-down" size={20} />
              </button>
            </div>
            </div>

            <div class="call__grid" use:fitTiles={{ count: callPeers.length + 1, ratio: 16 / 10, max: callHasVideo ? 1280 : 280 }}>
              <div class="call__tile" class:call__tile--speaking={localSpeaking && !micMuted} class:chat-away={blurWhenAway && blurred} style:--voice={micMuted ? 0 : localAudioLevel}>
                {#if localDisplayStream && localHasVisibleVideo}
                  <video
                    class="call__video"
                    class:call__video--contain={screenSharing}
                    use:streamMedia={{ stream: localDisplayStream, muted: true, volume: 0 }}
                    autoplay
                    muted
                    playsinline
                    controlslist="nodownload nofullscreen noremoteplayback"
                    disablepictureinpicture
                    disableremoteplayback
                    on:pause={onkeepplaying}
                    on:contextmenu={onpreventcontextmenu}
                    on:dblclick={() => onopenfullscreen({ source: 'local' })}
                  ></video>
                  <button type="button" class={appMode ? 'call__expand' : 'btn-secondary btn-sm btn-icon call__corner'} title={t(dict, 'chat.callEnterFullscreen')} aria-label={t(dict, 'chat.callEnterFullscreen')} on:click={() => onopenfullscreen({ source: 'local' })}>
                    <Icon name="maximize" />
                  </button>
                {:else}
                  <div class="call__avatar" style="background: {aliasGradient(alias, localName)}" title={localName} role="img" aria-label={localName}></div>
                {/if}
                <div class="call__name">
                  <span>{t(dict, 'chat.callYou')}</span>
                  {#if micMuted}
                    <Icon name="mic-off" label={t(dict, 'chat.callMuted')} />
                  {:else}
                    <span class="call__level" style={`--level: ${Math.max(0.04, localAudioLevel)}`}></span>
                  {/if}
                  {#if screenSharing}
                    <Icon name="monitor" class="call__name-screen" label={t(dict, 'chat.callScreenSharing')} />
                  {/if}
                </div>
              </div>

              {#each callPeers as peer (peer.id)}
                <div class="call__tile" class:call__tile--speaking={peer.speaking && !peer.muted} class:chat-away={blurWhenAway && blurred} style:--voice={peer.muted ? 0 : peer.audioLevel}>
                  {#if peer.stream && peer.stream.getVideoTracks().length && (peer.screenSharing || !peer.cameraOff)}
                    <video
                      class="call__video"
                      class:call__video--contain={peer.screenSharing}
                      use:streamMedia={{ stream: peer.stream, muted: callAudioMuted || peer.audioMuted, volume: callAudioMuted || peer.audioMuted ? 0 : callVolume * peer.volume, sinkId: selectedAudioOutputId }}
                      autoplay
                      playsinline
                      controlslist="nodownload nofullscreen noremoteplayback"
                      disablepictureinpicture
                      disableremoteplayback
                      on:pause={onkeepplaying}
                      on:contextmenu={onpreventcontextmenu}
                      on:dblclick={() => onopenfullscreen({ source: 'peer', peerId: peer.id })}
                    ></video>
                    <button type="button" class={appMode ? 'call__expand' : 'btn-secondary btn-sm btn-icon call__corner'} title={t(dict, 'chat.callEnterFullscreen')} aria-label={t(dict, 'chat.callEnterFullscreen')} on:click={() => onopenfullscreen({ source: 'peer', peerId: peer.id })}>
                      <Icon name="maximize" />
                    </button>
                  {:else}
                    {#if peer.stream}
                      <audio
                        use:streamMedia={{ stream: peer.stream, muted: callAudioMuted || peer.audioMuted, volume: callAudioMuted || peer.audioMuted ? 0 : callVolume * peer.volume, sinkId: selectedAudioOutputId }}
                        autoplay
                        controlslist="nodownload noremoteplayback"
                        disableremoteplayback
                        on:pause={onkeepplaying}
                        on:contextmenu={onpreventcontextmenu}
                      ></audio>
                    {/if}
                    <div class="call__avatar" style="background: {gradientFor(peer.alias, peer.name)}" title={peer.name} role="img" aria-label={peer.name}></div>
                  {/if}
                  <div class="call__name">
                    <span>{peer.name}</span>
                    {#if peer.muted}
                      <Icon name="mic-off" label={t(dict, 'chat.callMuted')} />
                    {:else}
                      <span class="call__level" style={`--level: ${Math.max(0.04, peer.audioLevel)}`}></span>
                    {/if}
                    {#if peer.screenSharing}
                      <Icon name="monitor" class="call__name-screen" label={t(dict, 'chat.callScreenSharing')} />
                    {/if}
                    {#if peer.state !== 'connected'}<span class="call__name-state" class:call__name-state--failed={peer.state === 'failed'} role="img" aria-label={peer.state === 'failed' ? t(dict, 'chat.callConnectionFailed') : t(dict, 'chat.callPeerConnecting')} title={peer.state === 'failed' ? t(dict, 'chat.callConnectionFailed') : t(dict, 'chat.callPeerConnecting')}></span>{/if}
                  </div>
                </div>
              {/each}
            </div>
          </div>

          {#if appMode}
            <div class="call__bar" inert={minimized || undefined}>
              <button type="button" class="call__btn" class:call__btn--off={micMuted} title={micMuted ? t(dict, 'chat.callUnmute') : t(dict, 'chat.callMute')} aria-label={micMuted ? t(dict, 'chat.callUnmute') : t(dict, 'chat.callMute')} aria-pressed={!micMuted} on:click={ontogglemic}>
                {#if micMuted}
                  <Icon name="mic-off" size={20} />
                {:else}
                  <Icon name="mic" size={20} />
                {/if}
              </button>
              <button type="button" class="call__btn" class:call__btn--off={cameraOff} title={cameraOff ? t(dict, 'chat.callCameraOn') : t(dict, 'chat.callCameraOff')} aria-label={cameraOff ? t(dict, 'chat.callCameraOn') : t(dict, 'chat.callCameraOff')} aria-pressed={!cameraOff} on:click={ontogglecamera}>
                {#if cameraOff}
                  <Icon name="video-off" size={20} />
                {:else}
                  <Icon name="video" size={20} />
                {/if}
              </button>
              {#if screenShareSupported || screenSharing}
                <button type="button" class="call__btn" class:call__btn--on={screenSharing} title={screenSharing ? t(dict, 'chat.callStopScreen') : t(dict, 'chat.callStartScreen')} aria-label={screenSharing ? t(dict, 'chat.callStopScreen') : t(dict, 'chat.callStartScreen')} aria-pressed={screenSharing} on:click={ontogglescreen}>
                  <Icon name="monitor-up" size={20} />
                </button>
              {/if}
              <button type="button" class="call__btn" class:call__btn--on={callSettingsOpen} title={t(dict, 'chat.callAudioAndDevices')} aria-label={t(dict, 'chat.callAudioAndDevices')} aria-expanded={callSettingsOpen} aria-controls="chat-call-settings" data-call-settings-trigger on:click={() => { callSettingsOpen = !callSettingsOpen; }}>
                <Icon name="settings" size={20} />
              </button>
              <button type="button" class="call__btn call__btn--chat" class:call__btn--on={wide && callChatOpen} title={wide && callChatOpen ? t(dict, 'chat.callHideChat') : t(dict, 'chat.callShowChat')} aria-label={wide && callChatOpen ? t(dict, 'chat.callHideChat') : t(dict, 'chat.callShowChat')} aria-pressed={wide ? callChatOpen : undefined} on:click={showChat}>
                <Icon name="message-square" size={20} />
                {#if callChatUnread}<span class="call__badge" aria-hidden="true"></span>{/if}
              </button>
              <button type="button" class="call__btn call__btn--leave" title={t(dict, 'chat.callHangUp')} aria-label={t(dict, 'chat.callHangUp')} on:click={onendcall}>
                <Icon name="phone-off" size={20} />
              </button>
            </div>
          {:else}
            <div class="call__bar" inert={minimized || undefined} role="toolbar" aria-label={t(dict, 'chat.callControls')} use:roving>
              <button type="button" class="btn-secondary btn-icon" title={t(dict, 'chat.callMute')} aria-label={t(dict, 'chat.callMute')} aria-pressed={micMuted} on:click={ontogglemic}>
                <Icon name={micMuted ? 'mic-off' : 'mic'} />
              </button>
              <button type="button" class="btn-secondary btn-icon" title={t(dict, 'chat.callCameraOff')} aria-label={t(dict, 'chat.callCameraOff')} aria-pressed={cameraOff} on:click={ontogglecamera}>
                <Icon name={cameraOff ? 'video-off' : 'video'} />
              </button>
              {#if screenShareSupported || screenSharing}
                <button type="button" class="btn-secondary btn-icon" title={t(dict, 'chat.callStartScreen')} aria-label={t(dict, 'chat.callStartScreen')} aria-pressed={screenSharing} on:click={ontogglescreen}>
                  <Icon name="monitor-up" />
                </button>
              {/if}
              <button type="button" class="btn-secondary btn-icon" title={t(dict, 'chat.callAudioAndDevices')} aria-label={t(dict, 'chat.callAudioAndDevices')} aria-expanded={callSettingsOpen} aria-controls="chat-call-settings" data-call-settings-trigger on:click={() => { callSettingsOpen = !callSettingsOpen; }}>
                <Icon name="settings" />
              </button>
              <button type="button" class="btn-secondary btn-icon" title={t(dict, 'chat.callShowChat')} aria-label={callChatUnread ? `${t(dict, 'chat.callShowChat')} · ${t(dict, 'chat.newBelow')}` : t(dict, 'chat.callShowChat')} aria-pressed={wide ? callChatOpen : undefined} on:click={showChat}>
                <Icon name="message-square" />
                {#if callChatUnread}<span class="call__badge" aria-hidden="true"></span>{/if}
              </button>
              <button type="button" class="btn-danger btn-icon" title={t(dict, 'chat.callHangUp')} aria-label={t(dict, 'chat.callHangUp')} on:click={onendcall}>
                <Icon name="phone-off" />
              </button>
            </div>
          {/if}

          {#if callSettingsOpen}
            <div class="call__settings" id="chat-call-settings" role="dialog" aria-labelledby="chat-call-settings-title" tabindex="-1" use:focusOnOpen>
              <div class="call__settings-head">
                <span id="chat-call-settings-title">{t(dict, 'chat.callAudioAndDevices')}</span>
                <button type="button" class="btn-ghost btn-sm btn-icon" title={t(dict, 'chat.callRefreshDevices')} aria-label={t(dict, 'chat.callRefreshDevices')} on:click={onrefreshdevices}>
                  <Icon name="refresh-cw" />
                </button>
              </div>
              <div class="call__fields">
                <div class="field">
                  <label class="label" for="call-mic">{t(dict, 'chat.callMicrophone')}</label>
                  <select id="call-mic" class="input" bind:value={selectedAudioInputId} on:change={onaudioinputchange}>
                    <option value="">{t(dict, 'chat.callDefaultMicrophone')}</option>
                    {#each audioInputDevices as device, index (device.deviceId || index)}
                      <option value={device.deviceId}>{device.label || `${t(dict, 'chat.callMicrophone')} ${index + 1}`}</option>
                    {/each}
                  </select>
                </div>
                <div class="field">
                  <label class="label" for="call-cam">{t(dict, 'chat.callCamera')}</label>
                  <select id="call-cam" class="input" bind:value={selectedVideoInputId} on:change={onvideoinputchange}>
                    <option value="">{t(dict, 'chat.callDefaultCamera')}</option>
                    {#each videoInputDevices as device, index (device.deviceId || index)}
                      <option value={device.deviceId}>{device.label || `${t(dict, 'chat.callCamera')} ${index + 1}`}</option>
                    {/each}
                  </select>
                </div>
                {#if canSelectAudioOutput}
                  <div class="field">
                    <label class="label" for="call-out">{t(dict, 'chat.callAudioOutput')}</label>
                    <select id="call-out" class="input" bind:value={selectedAudioOutputId} on:change={onaudiooutputchange}>
                      <option value="">{t(dict, 'chat.callDefaultOutput')}</option>
                      {#each audioOutputDevices as device, index (device.deviceId || index)}
                        <option value={device.deviceId}>{device.label || `${t(dict, 'chat.callAudioOutput')} ${index + 1}`}</option>
                      {/each}
                    </select>
                  </div>
                {/if}
                <div class="field">
                  <label class="label" for="call-volume">{t(dict, 'chat.callVolume')}</label>
                  <input id="call-volume" type="range" min="0" max="1" step="0.05" value={callVolume} style="--fill: {callVolume}" disabled={callAudioMuted} on:input={(e) => onsetvolume((e.currentTarget as HTMLInputElement).value)} />
                </div>
              </div>
              <label class="check">
                <input type="checkbox" checked={callAudioMuted} on:change={(e) => onsetaudiomuted((e.currentTarget as HTMLInputElement).checked)} />
                <span>{t(dict, 'chat.callDeafen')}</span>
              </label>
              <label class="check">
                <input type="checkbox" checked={blurWhenAway} on:change={(e) => onsetblurwhenaway((e.currentTarget as HTMLInputElement).checked)} />
                <span>{t(dict, 'chat.blurWhenAway')}</span>
              </label>
              {#if callPeers.length > 0}
                <div class="call__peers">
                  <p class="label">{t(dict, 'chat.callParticipantAudio')}</p>
                  {#each callPeers as peer (peer.id)}
                    <div class="call__peer">
                      <div class="call__peer-name">
                        <div class="chat-avatar chat-avatar--sm" style="background: {gradientFor(peer.alias, peer.name)}" aria-hidden="true"></div>
                        <span>{peer.name}</span>
                      </div>
                      <button type="button" class="btn-ghost btn-sm btn-icon" class:text-danger={peer.audioMuted} title={peer.audioMuted ? t(dict, 'chat.callUnmuteAllAudio') : t(dict, 'chat.callMuteAllAudio')} aria-label={peer.audioMuted ? t(dict, 'chat.callUnmuteAllAudio') : t(dict, 'chat.callMuteAllAudio')} aria-pressed={peer.audioMuted} on:click={() => onsetpeeraudiomuted(peer.id, !peer.audioMuted)}>
                        {#if peer.audioMuted}
                          <Icon name="volume-x" />
                        {:else}
                          <Icon name="volume-1" />
                        {/if}
                      </button>
                      <input type="range" min="0" max="1" step="0.05" value={peer.volume} style="--fill: {peer.volume}" disabled={callAudioMuted || peer.audioMuted} on:input={(e) => onsetpeervolume(peer.id, (e.currentTarget as HTMLInputElement).value)} aria-label={`${t(dict, 'chat.callVolume')} ${peer.name}`} />
                    </div>
                  {/each}
                </div>
              {/if}
              <p class="call__relay">{t(dict, 'chat.callRelay')}: {relayStatusLabel}</p>
            </div>
          {/if}
        {/if}
        {#if callError}
          {#if callActive}
            <div class={appMode ? 'call__toast' : 'toast toast--contained'} style={appMode ? undefined : '--toast-offset: 5.25rem'} role="alert">
              <Icon name="info" />
              <span>{callError}</span>
            </div>
          {:else}
            <ToolStatus tone="error">{callError}</ToolStatus>
          {/if}
        {/if}
      </div>
    {/if}


{#if fullscreenMedia}
  <div
    class="chat-call-fullscreen"
    bind:this={fullscreenOverlayEl}
    role="dialog"
    aria-modal="true"
    aria-label={fullscreenMedia.name}
    tabindex="-1"
  >
    <div class="chat-call-fullscreen__bar">
      <div class="chat-call-fullscreen__meta">
        <span>{fullscreenMedia.name}</span>
        {#if fullscreenMedia.isScreen}<span>{t(dict, 'chat.callScreenSharing')}</span>{/if}
      </div>
      <button type="button" class={appMode ? 'chat-call-fullscreen__close' : 'btn-secondary btn-icon chat-call-fullscreen__action'} title={t(dict, 'chat.callExitFullscreen')} aria-label={t(dict, 'chat.callExitFullscreen')} on:click={() => onclosefullscreen()}>
        <Icon name="minimize" size={20} />
      </button>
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
      on:pause={onkeepplaying}
      on:contextmenu={onpreventcontextmenu}
    ></video>
  </div>
{/if}

<style>
  .call,
  .chat-call-fullscreen {
    --call-overlay: color-mix(in srgb, var(--call-bg) 68%, transparent);
    --call-overlay-strong: color-mix(in srgb, var(--call-bg) 74%, transparent);
    --call-fill-weak: color-mix(in srgb, var(--call-text) 8%, transparent);
    --call-fill: color-mix(in srgb, var(--call-text) 16%, transparent);
    --call-fill-mid: color-mix(in srgb, var(--call-text) 18%, transparent);
    --call-name-bg: color-mix(in srgb, var(--call-bg) 60%, transparent);
  }
  .call--site:not(.call--mini, .call--error) {
    --bg: var(--call-bg);
    --surface: var(--call-surface);
    --surface-2: var(--call-surface-2);
    --line: var(--call-line);
    --line-soft: var(--call-line);
    --control-line: var(--call-line);
    --text: var(--call-text);
    --muted: var(--call-muted);
  }
  .call--site:not(.call--mini, .call--error) :focus-visible {
    outline-color: var(--call-text);
  }
  .call {
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    background: var(--call-bg);
    color: var(--call-text);
  }
  .call--error {
    background: transparent;
    color: inherit;
    padding: 0.75rem;
  }
  .call__stage {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    padding: 0.6rem 0.6rem 0;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .call__status {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.4rem;
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--call-muted);
  }
  .call__top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    min-width: 0;
  }
  .call__top .call__status { min-width: 0; }
  .call__latency { display: inline-flex; gap: 0.4rem; white-space: nowrap; }
  .call__top-actions { display: flex; align-items: center; gap: 0.25rem; flex: none; }
  .call__top-btn {
    display: inline-flex; align-items: center; justify-content: center;
    width: 2.25rem; height: 2.25rem; border-radius: 50%; border: 0;
    background: var(--call-fill-weak); color: var(--call-text); cursor: pointer;
    transition: background-color var(--duration-fast) var(--ease-out);
  }
  .call__top-btn:hover { background: var(--call-fill); }
  .call__top-btn:focus-visible { outline: 2px solid var(--call-text); outline-offset: 2px; }
  .call--mini { background: transparent; color: inherit; }
  .call--mini .call__stage,
  .call--mini .call__bar,
  .call--mini .call__settings {
    position: absolute !important;
    width: 1px !important;
    height: 1px !important;
    overflow: hidden !important;
    opacity: 0;
    pointer-events: none;
    clip-path: inset(50%);
  }
  .call-mini {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    padding: 0.375rem 0.5rem 0.375rem 0.375rem;
    background: var(--surface-2);
    border-bottom: 1px solid var(--line-soft);
    animation: call-mini-in var(--duration-base) var(--ease-out);
  }
  @keyframes call-mini-in { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
  .call-mini__main {
    flex: 1; min-width: 0;
    display: flex; align-items: center; gap: 0.625rem;
    padding: 0.25rem 0.375rem; border: 0; border-radius: 8px;
    background: none; color: inherit; text-align: start; cursor: pointer;
  }
  .call-mini__main:hover { background: color-mix(in srgb, var(--text) 6%, transparent); }
  .call-mini__open {
    flex: 1; min-width: 0; justify-content: flex-start; gap: 0.625rem; padding: 0.25rem 0.375rem; text-align: start;
  }
  .call-mini__open:focus-visible { outline-offset: -2px; }
  .call-mini__main:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .call-mini__video {
    width: 64px; height: 40px; flex: none; border-radius: 8px; object-fit: cover; background: var(--call-bg);
  }
  .call-mini__avatars { display: inline-flex; flex: none; }
  .call-mini__avatar {
    width: 30px; height: 30px; border-radius: 50%; flex: none;
    border: 2px solid var(--surface-2);
    transition: border-color var(--duration-fast) var(--ease-out), box-shadow var(--duration-slow) var(--ease-out);
  }
  .call-mini__avatar + .call-mini__avatar { margin-left: -8px; }
  .call-mini__avatar--speaking { box-shadow: 0 0 0 2px var(--accent); }
  .call-mini__text { min-width: 0; display: grid; }
  .call-mini__title {
    display: inline-flex; align-items: center; gap: 0.375rem;
    font-size: 0.875rem; font-weight: 600; color: var(--text);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .call-mini__sub {
    font-size: 0.75rem; color: var(--muted); font-variant-numeric: tabular-nums;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .call-mini__btn {
    display: inline-flex; align-items: center; justify-content: center;
    width: 2.5rem; height: 2.5rem; flex: none; border-radius: 50%; border: 0;
    background: color-mix(in srgb, var(--text) 8%, transparent); color: var(--text); cursor: pointer;
    transition: background-color var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
  }
  .call-mini__btn:hover { background: color-mix(in srgb, var(--text) 14%, transparent); }
  .call-mini__btn--off { color: var(--danger); }
  .call-mini__btn--leave { background: var(--danger); color: var(--on-accent); }
  .call-mini__btn--leave:hover { background: var(--danger); filter: brightness(0.92); }
  .call-mini__btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .call__toast {
    position: absolute;
    left: 50%;
    bottom: 5.25rem;
    z-index: 6;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 0.5rem;
    max-width: min(26rem, calc(100% - 2rem));
    padding: 0.625rem 0.875rem;
    border-radius: 6px;
    background: var(--call-surface);
    color: var(--call-text);
    font-size: 0.8125rem;
    line-height: 1.35;
    box-shadow: var(--shadow-float);
    animation: call-toast-in var(--duration-base) var(--ease-out);
  }
  @keyframes call-toast-in { from { opacity: 0; transform: translate(-50%, 6px); } to { opacity: 1; transform: translate(-50%, 0); } }
  @media (prefers-reduced-motion: reduce) {
    .call-mini, .call__toast { animation: none; }
  }
  .call__dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--muted);
  }
  .call__dot--good { background: var(--accent); }
  .call__dot--fair { background: var(--warn); }
  .call__dot--poor,
  .call__dot--offline { background: var(--danger); }
  .call__grid {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-wrap: wrap;
    align-content: center;
    justify-content: center;
    gap: 8px;
  }
  .call__tile {
    position: relative;
    width: var(--tile-w, 200px);
    aspect-ratio: var(--tile-ratio, 1.6);
    container-type: inline-size;
    border-radius: 8px;
    overflow: hidden;
    background: var(--call-surface);
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 0 0 2px transparent;
    transition: box-shadow var(--duration-slow) var(--ease-out);
  }
  .call__tile--speaking {
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) calc(45% + min(1, var(--voice, 0.5) * 2) * 55%), transparent);
  }
  .call__video {
    width: 100%;
    height: 100%;
    object-fit: cover;
    background: var(--call-bg);
  }
  .call__video--contain {
    object-fit: contain;
  }
  .call__avatar {
    width: clamp(36px, 28cqw, 88px);
    aspect-ratio: 1;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    background-color: var(--call-bg);
    border: 1px solid var(--call-line);
  }
  .call__name {
    position: absolute;
    left: 0.4rem;
    bottom: 0.4rem;
    max-width: calc(100% - 0.8rem);
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.2rem 0.55rem;
    border-radius: 6px;
    background: var(--call-name-bg);
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--call-text);
  }
  .call__name > span:first-child {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .call__name-state {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--warn);
    animation: call-pulse calc(var(--duration-slow) * 4) var(--ease-move) infinite;
  }
  .call__name-state--failed {
    background: var(--danger);
    animation: none;
  }
  @keyframes call-pulse {
    50% { opacity: 0.35; }
  }
  @media (prefers-reduced-motion: reduce) {
    .call__name-state { animation: none; }
  }
  .call__level {
    flex: none;
    width: 26px;
    height: 4px;
    border-radius: 2px;
    background: var(--call-fill-mid);
    overflow: hidden;
  }
  .call__level::after {
    content: "";
    display: block;
    height: 100%;
    width: calc(var(--level, 0) * 100%);
    background: var(--accent);
    transition: width var(--duration-base) var(--ease-out);
  }
  .call__expand {
    position: absolute;
    top: 0.45rem;
    right: 0.45rem;
    width: 32px;
    height: 32px;
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--call-name-bg);
    color: var(--call-text);
    opacity: 0;
    transition: opacity var(--duration-fast) var(--ease-out);
  }
  .call__tile:hover .call__expand,
  .call__expand:focus-visible {
    opacity: 1;
  }
  .call__corner {
    position: absolute;
    top: 0.45rem;
    right: 0.45rem;
    opacity: 0;
    transition: opacity var(--duration-fast) var(--ease-out);
  }
  .call__tile:hover .call__corner,
  .call__corner:focus-visible {
    opacity: 1;
  }
  .call__count {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
  }
  .call__bar {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 0.5rem;
    padding: 0.5rem 0.6rem 0.6rem;
  }
  .call__btn {
    position: relative;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--call-surface);
    color: var(--call-text);
    transition: background-color var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out), transform var(--duration-fast) var(--ease-out);
  }
  .call__btn:hover:not(:disabled) {
    background: var(--call-surface-2);
  }
  .call__btn:active:not(:disabled) {
    transform: scale(0.96);
  }
  .call__btn--off {
    background: var(--call-text);
    color: var(--danger);
  }
  .call__btn--off:hover:not(:disabled) {
    background: var(--call-text);
    filter: brightness(1.08);
  }
  .call__btn--on {
    background: var(--call-text);
    color: var(--call-bg);
  }
  .call__btn--on:hover:not(:disabled) {
    background: var(--call-text);
    filter: brightness(1.08);
  }
  .call__btn--leave {
    width: 56px;
    background: var(--danger);
    color: var(--on-accent);
  }
  .call__badge {
    position: absolute;
    top: 6px;
    right: 6px;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--danger);
    border: 2px solid var(--call-bg);
  }
  .call__btn--leave:hover:not(:disabled) {
    background: var(--danger);
    filter: brightness(0.92);
  }
  .call__btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
  .call__btn:focus-visible {
    outline: 2px solid var(--call-text);
    outline-offset: 2px;
  }
  .call__settings {
    position: absolute;
    right: 0.6rem;
    bottom: 3.9rem;
    width: min(19rem, calc(100% - 1.2rem));
    max-height: calc(100% - 4.5rem);
    z-index: 2;
    box-shadow: var(--shadow-float);
    padding: 0.5rem 0.65rem 0.65rem;
    border-radius: 8px;
    border: 1px solid var(--call-line);
    background: var(--call-surface);
    display: grid;
    gap: 0.4rem;
    font-size: 0.8125rem;
    overflow: auto;
    overscroll-behavior: contain;
  }
  .call--site .call__settings input[type="range"] {
    height: 2rem;
  }
  @media (max-width: 30rem) {
    .call--site .call__bar {
      gap: 0.25rem;
    }
    .call--site .call-mini__avatars,
    .call--site .call-mini__video {
      display: none;
    }
    .call--site .call__settings {
      position: static;
      order: 1;
      width: auto;
      max-height: 50%;
      margin: 0 0.6rem;
    }
    .call--site .call__bar {
      order: 2;
    }
  }
  .call__settings-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-weight: 600;
  }
  :global(:where(:root[data-app-platform])) .call__settings .label,
  :global(:where(:root[data-app-platform])) .call__settings .check {
    color: var(--call-text);
  }
  :global(:where(:root[data-app-platform])) .call__settings .label {
    font-size: 0.75rem;
    color: var(--call-muted);
  }
  .call__settings .field {
    gap: 0.25rem;
  }
  :global(:where(:root[data-app-platform])) .call__settings .check {
    min-height: 2rem;
    gap: 0.5rem;
    font-size: 0.8125rem;
  }
  .call__settings input[type="range"] {
    height: 1.25rem;
  }
  :global(:where(:root[data-app-platform])) .call__settings .input {
    background: var(--call-bg);
    border-color: var(--call-line);
    color: var(--call-text);
    min-height: 2rem;
    padding-top: 0.25rem;
    padding-bottom: 0.25rem;
    font-size: 0.8125rem;
  }
  :global(:where(:root[data-app-platform])) .call__settings .btn-ghost {
    color: var(--call-muted);
  }
  :global(:where(:root[data-app-platform])) .call__settings .btn-ghost:hover {
    background: var(--call-surface-2);
    color: var(--call-text);
  }
  :global(:where(:root[data-app-platform])) .call__settings .btn-ghost.text-danger {
    color: var(--danger);
  }
  .call__fields {
    display: grid;
    gap: 0.5rem;
  }
  .call__peers {
    display: grid;
    gap: 0.5rem;
  }
  .call__peer {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 0.4rem 0.5rem;
  }
  .call__peer input[type="range"] {
    grid-column: 1 / -1;
    height: 2rem;
  }
  .call__peer-name {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
  }
  .call__peer-name span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .call__relay {
    font-size: 0.75rem;
    color: var(--call-muted);
  }
  .call :global(.status--error) {
    margin: 0.75rem;
  }
  :global(.chat-body--call.chat-body--call-mini) {
    flex-direction: column !important;
  }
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
    min-height: 240px;
    overflow: hidden;
  }
  :global(.chat-body--call > .chat-thread) {
    flex: 1 1 42%;
    min-height: 180px;
  }
  :global(.chat-body.chat-body--chat-hidden > .chat-thread) {
    display: none;
  }
  @container chat-body (min-width: 760px) {
    :global(.chat-container .chat-body.chat-body--call:not(.chat-body--call-mini)) {
      flex-direction: row;
    }
    :global(.chat-body--call) > .call {
      flex: 1 1 auto;
      min-height: 0;
    }
  }
  @media (hover: none) {
    .call__expand,
    .call__corner {
      opacity: 1;
    }
  }
  @media (forced-colors: active) {
    .call__tile {
      outline: 1px solid CanvasText;
    }
    .call__tile--speaking {
      outline: 2px solid Highlight;
    }
    .call__dot,
    .call__level,
    .call__name-state,
    .call__badge,
    .call__avatar,
    .call-mini__avatar {
      forced-color-adjust: none;
    }
  }

  .chat-call-fullscreen {
    position: fixed;
    inset: 0;
    z-index: 1000;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--bg);
    outline: none;
  }
  .chat-call-fullscreen__video {
    width: 100vw;
    height: 100dvh;
    object-fit: contain;
    background: var(--bg);
  }
  .chat-call-fullscreen__bar {
    position: absolute;
    top: max(14px, env(safe-area-inset-top));
    left: max(14px, env(safe-area-inset-left));
    right: max(14px, env(safe-area-inset-right));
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
    gap: 0.45rem;
    padding: 0.38rem 0.55rem;
    border-radius: 8px;
    color: var(--call-text);
    background: var(--call-overlay-strong);
    border: 1px solid var(--call-fill-weak);
    font-size: 0.75rem;
    font-weight: 600;
    pointer-events: auto;
  }
  .chat-call-fullscreen__meta span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chat-call-fullscreen__meta span + span {
    flex-shrink: 0;
    color: var(--accent);
  }
  .chat-call-fullscreen__close {
    width: 36px;
    height: 36px;
    border-radius: 8px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--call-text);
    background: var(--call-overlay-strong);
    border: 1px solid var(--call-fill-weak);
    pointer-events: auto;
  }
  .chat-call-fullscreen__close:hover {
    background: var(--danger);
  }
  .chat-call-fullscreen__action {
    pointer-events: auto;
  }
</style>
