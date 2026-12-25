<script lang="ts">
  import { t } from '../../../lib/t';
  import Icon from '../../Icon.svelte';
  import Check from '../../ui/Check.svelte';

  interface Person { id: string; name: string; face: string; volume: number; audioMuted: boolean }
  interface Props {
    dict: Record<string, string>;
    audioInputs: MediaDeviceInfo[];
    videoInputs: MediaDeviceInfo[];
    audioOutputs: MediaDeviceInfo[];
    canSelectOutput: boolean;
    audioInputId: string;
    videoInputId: string;
    audioOutputId: string;
    micMuted: boolean;
    level: number;
    volume: number;
    silent: boolean;
    people: Person[];
    connection: string;
    connectionTitle: string;
    /** The app has no room for this button in its bar. */
    screen?: { on: boolean; toggle: () => void };
    onaudioinput: () => void;
    onvideoinput: () => void;
    onaudiooutput: () => void;
    onvolume: (value: string) => void;
    onsilent: (silent: boolean) => void;
    onpersonvolume: (id: string, value: string) => void;
    onpersonmuted: (id: string, muted: boolean) => void;
  }

  let {
    dict, audioInputs, videoInputs, audioOutputs, canSelectOutput,
    audioInputId = $bindable(), videoInputId = $bindable(), audioOutputId = $bindable(),
    micMuted, level, volume, silent, people, connection, connectionTitle, screen,
    onaudioinput, onvideoinput, onaudiooutput, onvolume, onsilent, onpersonvolume, onpersonmuted,
  }: Props = $props();

  const muteLabel = (person: Person) => t(dict, person.audioMuted ? 'chat.callUnmutePerson' : 'chat.callMutePerson').replace('{name}', person.name);
</script>

{#snippet options(devices: MediaDeviceInfo[], fallback: string, name: string)}
  <option value="">{t(dict, fallback)}</option>
  {#each devices as device, index (device.deviceId || index)}
    <option value={device.deviceId}>{device.label || `${t(dict, name)} ${index + 1}`}</option>
  {/each}
{/snippet}

<div class="settings">
  {#if screen}
    <button type="button" class="btn-secondary btn-block" aria-pressed={screen.on} onclick={screen.toggle}><Icon name="monitor-up" />{t(dict, screen.on ? 'chat.callStopScreen' : 'chat.callStartScreen')}</button>
  {/if}
  <div class="field">
    <label class="label" for="call-mic">{t(dict, 'chat.callMicrophone')}</label>
    <select id="call-mic" class="input" bind:value={audioInputId} onchange={onaudioinput}>{@render options(audioInputs, 'chat.callDefaultMicrophone', 'chat.callMicrophone')}</select>
    <div class="meter" aria-hidden="true"><span class="meter__fill" style:--level={micMuted ? 0 : Math.min(1, level * 2)}></span></div>
    {#if micMuted}<p class="hint">{t(dict, 'chat.callMicrophoneOff')}</p>{/if}
  </div>
  <div class="field">
    <label class="label" for="call-cam">{t(dict, 'chat.callCamera')}</label>
    <select id="call-cam" class="input" bind:value={videoInputId} onchange={onvideoinput}>{@render options(videoInputs, 'chat.callDefaultCamera', 'chat.callCamera')}</select>
  </div>
  {#if canSelectOutput}
    <div class="field">
      <label class="label" for="call-out">{t(dict, 'chat.callAudioOutput')}</label>
      <select id="call-out" class="input" bind:value={audioOutputId} onchange={onaudiooutput}>{@render options(audioOutputs, 'chat.callDefaultOutput', 'chat.callAudioOutput')}</select>
    </div>
  {/if}
  <div class="field">
    <label class="label" for="call-volume">{t(dict, 'chat.callVolume')}</label>
    <input id="call-volume" type="range" min="0" max="1" step="0.05" value={volume} style="--fill: {volume}" disabled={silent} oninput={(e) => onvolume(e.currentTarget.value)} />
  </div>
  <Check role="switch" label={t(dict, 'chat.callDeafen')} hint={t(dict, 'chat.callDeafenHint')} checked={silent} onchange={onsilent} />
  {#if people.length}
    <div class="settings__people">
      <p class="label">{t(dict, 'chat.callParticipantAudio')}</p>
      {#each people as person (person.id)}
        <div class="settings__person">
          <span class="call__peer-name settings__name"><span class="avatar settings__face" style="background: {person.face}" aria-hidden="true"></span><span class="settings__word">{person.name}</span></span>
          <input type="range" min="0" max="1" step="0.05" value={person.volume} style="--fill: {person.volume}" disabled={silent || person.audioMuted} aria-label={`${t(dict, 'chat.callVolume')}, ${person.name}`} oninput={(e) => onpersonvolume(person.id, e.currentTarget.value)} />
          <button type="button" class="btn-ghost btn-sm btn-icon" class:call-toggle--off={person.audioMuted} title={muteLabel(person)} aria-label={muteLabel(person)} disabled={silent} onclick={() => onpersonmuted(person.id, !person.audioMuted)}><Icon name={person.audioMuted ? 'volume-x' : 'volume-2'} /></button>
        </div>
      {/each}
    </div>
  {/if}
  <p class="settings__link" title={connectionTitle}><span>{t(dict, 'chat.callRelay')}</span><span class="settings__route">{connection}</span></p>
</div>

<style>
  .settings {
    display: grid;
    gap: 1rem;
  }
  :global(.modal__body) > .settings { padding-bottom: 1.5rem; }
  .meter {
    height: 4px;
    overflow: hidden;
    border-radius: var(--radius-xs);
    background: var(--line);
  }
  .meter__fill {
    display: block;
    height: 100%;
    background: var(--accent);
    transform: scaleX(var(--level));
    transform-origin: 0 50%;
    transition: transform var(--duration-fast) var(--ease-out);
  }
  .settings__people { display: grid; gap: 0.25rem; }
  .settings__person {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(4rem, 0.5fr) auto;
    align-items: center;
    gap: 0.75rem;
    min-height: 2.75rem;
  }
  .settings__name {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    min-width: 0;
    font-size: 0.875rem;
    line-height: 1.25rem;
    font-weight: 500;
  }
  .settings__face { --avatar-size: 1.5rem; }
  .settings__word {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .settings__link {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
    margin: 0;
    padding-top: 0.75rem;
    border-top: 1px solid var(--line-soft);
    font-size: 0.75rem;
    line-height: 1rem;
    color: var(--muted);
  }
  .settings__route { font-family: var(--font-mono); text-align: end; }
  @media (forced-colors: active) {
    .meter { outline: 1px solid CanvasText; }
    .meter__fill { background: Highlight; forced-color-adjust: none; }
  }
</style>
