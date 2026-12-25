<script lang="ts">
  import { t } from '../../../lib/t';
  import { arrive } from '../../../lib/motion';
  import { streamMedia } from '../../../lib/streamMedia';
  import Icon from '../../Icon.svelte';
  import Odometer from '../../ui/Odometer.svelte';
  import SlashIcon from './SlashIcon.svelte';

  interface Props {
    dict: Record<string, string>;
    /** Me first. */
    people: { id: string; name: string; face: string; speaking: boolean }[];
    stream: MediaStream | null;
    quality: string;
    time: string;
    micMuted: boolean;
    away: boolean;
    onopen: () => void;
    onpip?: () => void;
    onmic: () => void;
    onend: () => void;
    onkeepplaying: (event?: Event) => void;
  }

  let { dict, people, stream, quality, time, micMuted, away, onopen, onpip, onmic, onend, onkeepplaying }: Props = $props();

  const others = $derived(people.slice(1));
  const title = $derived(others.length === 1 ? t(dict, 'chat.callWith').replace('{name}', others[0].name) : `${t(dict, 'chat.callInCall')} · ${people.length}`);
  const talker = $derived(others.length > 1 ? others.find((person) => person.speaking) : undefined);
  const mic = $derived(t(dict, micMuted ? 'chat.callUnmute' : 'chat.callMute'));
</script>

<div class="call-mini" {@attach (node) => arrive(node, { y: -8 })}>
  <button type="button" class="btn-ghost call-mini__open" onclick={onopen}>
    <span class="sr-only">{t(dict, 'chat.callReturn')}</span>
    {#if stream}
      <video class="call-mini__video" class:chat-away={away} use:streamMedia={{ stream, muted: true, volume: 0 }} autoplay muted playsinline disablepictureinpicture disableremoteplayback onpause={onkeepplaying}></video>
    {:else}
      <span class="call-mini__faces" aria-hidden="true">
        {#each people.slice(0, 4) as person (person.id)}
          <span class="avatar call-mini__avatar" class:call-mini__avatar--speaking={person.speaking} style="background: {person.face}"></span>
        {/each}
      </span>
    {/if}
    <span class="call-mini__text">
      <span class="call-mini__title call-mini__sub">{title}</span>
      <span class="call-mini__line">
        <span class="call-mini__dot call-mini__dot--{quality}"></span>
        <span class="call-mini__time"><Odometer text={time} /></span>
        {#if talker}<span class="call-mini__sub call-mini__talker">{t(dict, 'chat.callNameSpeaking').replace('{name}', talker.name)}</span>{/if}
      </span>
    </span>
  </button>
  {#if onpip}
    <button type="button" class="btn-ghost btn-icon call-mini__btn call-mini__btn--pip" title={t(dict, 'chat.callPopOut')} aria-label={t(dict, 'chat.callPopOut')} onclick={onpip}><Icon name="picture-in-picture-2" size={20} /></button>
  {/if}
  <button type="button" class="btn-ghost btn-icon call-mini__btn" class:call-toggle--off={micMuted} title={mic} aria-label={mic} onclick={onmic}><SlashIcon off={micMuted} name="mic" offName="mic-off" /></button>
  <button type="button" class="btn-danger btn-icon call-mini__btn call-mini__btn--leave" title={t(dict, 'chat.callHangUp')} aria-label={t(dict, 'chat.callHangUp')} onclick={onend}><Icon name="phone-off" size={20} /></button>
</div>

<style>
  .call-mini {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 3.5rem;
    padding: 0.375rem var(--chat-pad);
    border-bottom: 1px solid var(--line);
    background: var(--surface);
  }
  .call-mini__open {
    flex: 1;
    min-width: 0;
    justify-content: flex-start;
    gap: 0.75rem;
    margin-inline-start: -0.5rem;
    padding: 0 0.5rem;
    color: var(--text);
    text-align: start;
  }
  .call-mini__video {
    flex: none;
    width: 4rem;
    height: 2.5rem;
    border-radius: var(--radius-md);
    object-fit: cover;
    background: var(--call-bg);
  }
  .call-mini__faces {
    display: inline-flex;
    flex: none;
    --avatar-size: 1.5rem;
  }
  .call-mini__avatar {
    outline: 2px solid var(--surface);
    transition: box-shadow var(--duration-fast) var(--ease-out);
  }
  .call-mini__avatar + .call-mini__avatar { margin-inline-start: -0.375rem; }
  .call-mini__avatar--speaking {
    z-index: 1;
    outline-color: var(--accent);
  }
  .call-mini__text { display: grid; min-width: 0; }
  .call-mini__title, .call-mini__talker {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .call-mini__title {
    font-size: 0.875rem;
    line-height: 1.25rem;
    font-weight: 500;
  }
  .call-mini__line {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    min-width: 0;
    font-size: 0.75rem;
    line-height: 1rem;
    font-weight: 400;
    color: var(--muted);
  }
  .call-mini__time { font-family: var(--font-mono); }
  .call-mini__dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--muted);
  }
  .call-mini__dot--good { background: var(--accent); }
  .call-mini__dot--fair { background: var(--warn); }
  .call-mini__dot:is(.call-mini__dot--poor, .call-mini__dot--offline) { background: var(--danger); }
  .call-mini__btn { flex: none; }
  @container chat-body (max-width: 479px) {
    .call-mini { gap: 0.25rem; }
    .call-mini__btn--pip { display: none; }
    .call-mini__video { width: 3rem; height: 2rem; }
  }
  @media (forced-colors: active) {
    .call-mini__avatar, .call-mini__dot { forced-color-adjust: none; }
  }
</style>
