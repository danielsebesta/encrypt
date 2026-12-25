<script lang="ts">
  import { t } from '../../../lib/t';
  import { roving } from '../../ui/roving';
  import Icon from '../../Icon.svelte';
  import SlashIcon from './SlashIcon.svelte';

  interface Props {
    dict: Record<string, string>;
    appMode: boolean;
    micMuted: boolean;
    level: number;
    cameraOff: boolean;
    screenSharing: boolean;
    screenShareSupported: boolean;
    settingsOpen: boolean;
    /** Whether the chat stands beside the call. Left out where there is only room for one of them. */
    chatOpen?: boolean;
    unread: boolean;
    inert: boolean;
    onmic: () => void;
    oncamera: () => void;
    onscreen: () => void;
    onsettings: () => void;
    onchat: () => void;
    onend: () => void;
  }

  let { dict, appMode, micMuted, level, cameraOff, screenSharing, screenShareSupported, settingsOpen, chatOpen, unread, inert, onmic, oncamera, onscreen, onsettings, onchat, onend }: Props = $props();

  const mic = $derived(t(dict, micMuted ? 'chat.callUnmute' : 'chat.callMute'));
  const camera = $derived(t(dict, cameraOff ? 'chat.callCameraOn' : 'chat.callCameraOff'));
</script>

<div class="call__bar" {inert} role="toolbar" aria-label={t(dict, 'chat.callControls')} use:roving>
  <button type="button" class="btn-secondary btn-icon call__btn" class:call-toggle--off={micMuted} title={mic} aria-label={mic} data-call="mic" onclick={onmic}>
    <SlashIcon off={micMuted} name="mic" offName="mic-off" />
    {#if !micMuted}<span class="call__level" style:--level={Math.min(1, level * 2)} aria-hidden="true"></span>{/if}
  </button>
  <button type="button" class="btn-secondary btn-icon call__btn" class:call-toggle--off={cameraOff} title={camera} aria-label={camera} data-call="camera" onclick={oncamera}>
    <SlashIcon off={cameraOff} name="video" offName="video-off" />
  </button>
  {#if !appMode && (screenShareSupported || screenSharing)}
    <button type="button" class="btn-secondary btn-icon call__btn" title={t(dict, 'chat.callStartScreen')} aria-label={t(dict, 'chat.callStartScreen')} aria-pressed={screenSharing} data-call="screen" onclick={onscreen}><Icon name="monitor-up" size={20} /></button>
  {/if}
  <button type="button" class="btn-secondary btn-icon call__btn" title={t(dict, 'chat.callShowChat')} aria-label={unread ? `${t(dict, 'chat.callShowChat')} · ${t(dict, 'chat.newBelow')}` : t(dict, 'chat.callShowChat')} aria-pressed={chatOpen} data-call="chat" onclick={onchat}>
    <Icon name="message-square" size={20} />
    {#if unread}<span class="call__badge" aria-hidden="true"></span>{/if}
  </button>
  <button type="button" class="btn-secondary btn-icon call__btn" title={t(dict, 'chat.callAudioAndDevices')} aria-label={t(dict, 'chat.callAudioAndDevices')} aria-haspopup="dialog" aria-expanded={settingsOpen} data-call-settings-trigger onclick={onsettings}><Icon name="settings" size={20} /></button>
  <button type="button" class="btn-danger btn-icon call__btn call__btn--leave" title={t(dict, 'chat.callHangUp')} aria-label={t(dict, 'chat.callHangUp')} data-call="end" onclick={onend}><Icon name="phone-off" size={20} /></button>
</div>

<style>
  .call__bar {
    display: flex;
    justify-content: center;
    gap: 0.5rem;
    padding: 0.75rem;
  }
  .call__btn {
    position: relative;
    flex: 0 0 auto;
  }
  .call__btn--leave { width: 3.5rem; }
  .call__level {
    position: absolute;
    left: 50%;
    bottom: 3px;
    width: 1rem;
    height: 2px;
    margin-inline-start: -0.5rem;
    border-radius: var(--radius-xs);
    background: var(--accent);
    transform: scaleX(var(--level));
    transition: transform var(--duration-fast) var(--ease-out);
  }
  .call__badge {
    position: absolute;
    top: 6px;
    right: 6px;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    border: 2px solid var(--surface);
    background: var(--danger);
  }
  @container chat-body (max-width: 479px) {
    .call__bar {
      gap: 0.25rem;
      padding: 0.5rem 0.375rem;
    }
    .call__btn {
      flex: 1 1 0;
      min-width: 2.5rem;
      max-width: 4rem;
    }
  }
  @media (forced-colors: active) {
    .call__level, .call__badge { forced-color-adjust: none; }
  }
</style>
