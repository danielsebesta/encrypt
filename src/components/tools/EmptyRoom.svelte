<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { Button } from 'konsta/svelte';
  import Icon from '../Icon.svelte';
  import MorphIcon from '../ui/MorphIcon.svelte';
  import Reel from '../ui/Reel.svelte';
  import { copyText } from '../../lib/clipboard';
  import { formatDuration } from '../../lib/chatRoomSettings';
  import { hop, pulse } from '../../lib/motion';
  import { t, tApp } from '../../lib/t';

  interface Props {
    dict: Record<string, string>;
    locale: string;
    appMode?: boolean;
    name: string;
    face: string;
    /** Everyone else who has shown a key of this room. */
    guests: { key: string; name: string; face: string }[];
    /** How many the server counts, with me. */
    count: number;
    locked?: boolean;
    invite: string;
    /** The invite was copied from somewhere else on the screen. */
    copied?: boolean;
    /** Seconds until messages disappear, 0 when they stay. */
    ttl: number;
    onreroll?: () => void;
    oninvite: () => void;
  }

  let { dict, locale, appMode = false, name, face, guests, count, locked = false, invite, copied = false, ttl, onreroll, oninvite }: Props = $props();

  const RING_LIMIT = 5;
  let root = $state<HTMLElement>();
  let sent = $state(false);
  let status = $state<'idle' | 'copied' | 'failed'>('idle');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waited = false;
  onDestroy(() => clearTimeout(timer));

  const alone = $derived(count <= 1);
  const guest = $derived(guests[0]);
  const chair = $derived(!alone ? 'taken' : sent && !locked ? 'sent' : 'free');
  const chairText = $derived(!alone ? 'chat.empty.arrived' : locked ? 'common.roomLock.badge' : sent ? 'chat.empty.waiting' : 'chat.empty.free');
  const line = $derived(
    guest ? t(dict, 'chat.empty.here').replace('{name}', guest.name)
      : !alone ? t(dict, 'chat.empty.together')
      : locked ? t(dict, 'common.roomLock.invite')
      : t(dict, sent ? 'chat.empty.sent' : 'chat.empty.alone'),
  );
  const words = $derived({ idle: t(dict, 'chat.inviteCard.copyInvite'), copied: t(dict, 'chat.inviteCard.copiedInvite'), failed: t(dict, 'common.uploadChallenge.retry') });

  $effect(() => { if (copied) sent = true; });

  $effect(() => {
    if (alone) { waited = true; return; }
    if (!guest || !waited) return;
    waited = false;
    if (untrack(() => count) <= RING_LIMIT) pulse(root?.closest('.chat-container'));
  });

  async function copy() {
    clearTimeout(timer);
    status = (await copyText(invite)) ? 'copied' : 'failed';
    if (status === 'copied') sent = true;
    timer = setTimeout(() => { status = 'idle'; }, 1500);
  }
</script>

<div class="empty-room" class:empty-room--app={appMode} bind:this={root}>
  <div class="seats">
    <div class="seat">
      <span class="avatar seat__face" use:hop={face} style="background: {face}" aria-hidden="true"></span>
      <div class="seat__text">
        <p class="seat__name"><Reel text={name} /></p>
        <p class="seat__sub">{t(dict, 'chat.you')}</p>
      </div>
      {#if onreroll && alone}
        <span class="seat__roll"><button type="button" class="btn-ghost btn-sm btn-icon" aria-label={t(dict, 'chat.empty.reroll')} title={t(dict, 'chat.empty.reroll')} onclick={onreroll}><Icon name="dices" /></button></span>
      {/if}
    </div>
    <div class="seat">
      <span class="seat__chair seat__chair--{chair}" aria-hidden="true">
        <svg viewBox="0 0 48 48"><circle cx="24" cy="24" r="23" pathLength="96" /></svg>
        <span class="avatar seat__face" use:hop={guest?.key} style={guest ? `background: ${guest.face}` : 'background: none'}></span>
      </span>
      <div class="seat__text">
        {#key guest?.name ?? chairText}
          <p class="seat__name swap-in" class:seat__name--free={!guest}>{guest?.name ?? t(dict, chairText)}</p>
        {/key}
        {#if guests.length > 1}<p class="seat__sub">+{guests.length - 1}</p>{/if}
      </div>
    </div>
  </div>

  {#key line}<p class="empty-room__line swap-in">{line}</p>{/key}

  {#if alone && (appMode || !locked)}
    <div class="empty-room__acts">
      {#if appMode}
        <Button rounded class="app-hit-btn px-5 w-auto! whitespace-nowrap" onClick={oninvite}><span class="app-btn-label"><Icon name="users" />{t(dict, 'chat.invite')}</span></Button>
      {:else}
        <button type="button" class="btn empty-room__copy" onclick={copy} disabled={!invite}>
          <MorphIcon done={status !== 'idle'} to={status === 'failed' ? 'x' : 'check'} />
          <span class="swap">
            {#each new Set(Object.values(words)) as word (word)}<span class="swap__hold" aria-hidden="true">{word}</span>{/each}
            {#key status}<span class:swap-in={status !== 'idle'}>{words[status]}</span>{/key}
          </span>
        </button>
        <button type="button" class="btn-secondary empty-room__qr" title={t(dict, 'chat.inviteCard.more')} onclick={oninvite}><Icon name="qr-code" /><span>{t(dict, 'chat.inviteCard.more')}</span></button>
      {/if}
    </div>
  {/if}

  <ul class="facts empty-room__facts">
    <li><Icon name="key" />{t(dict, 'chat.empty.fact.password')}</li>
    <li><Icon name="cloud" />{t(dict, 'chat.empty.fact.server')}</li>
    <li><Icon name={ttl ? 'timer' : 'monitor'} />{ttl ? t(dict, 'chat.empty.fact.ttl').replace('{time}', formatDuration(ttl, locale)) : tApp(dict, 'chat.empty.fact.live', appMode)}</li>
  </ul>
</div>

<style>
  .empty-room {
    display: grid;
    gap: 1rem;
    width: min(100%, 32rem);
    margin: auto;
  }
  .empty-room--app { margin: auto 0 0; }
  /* The seats already show who came and under which name. */
  .empty-room ~ :global(.notice:not(.notice--warn):is([data-kind="joined"], [data-kind="renamed"])) { display: none; }
  .seats { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.75rem; }
  .seat { position: relative; display: grid; align-content: start; gap: 0.75rem; min-width: 0; --avatar-size: 3.5rem; }
  .seat__text { display: grid; min-width: 0; }
  .seat__name { margin: 0; font-size: 1rem; line-height: 1.5rem; font-weight: 600; color: var(--text); overflow-wrap: anywhere; }
  .seat__name--free { font-weight: 500; color: var(--muted); }
  .seat__sub { margin: 0; font-size: 0.75rem; line-height: 1rem; color: var(--muted); }
  .seat__sub::first-letter { text-transform: uppercase; }
  .seat__roll { position: absolute; top: 0; left: calc(var(--avatar-size) + 0.5rem); display: flex; align-items: center; height: var(--avatar-size); }
  .seat__chair { position: relative; width: var(--avatar-size); height: var(--avatar-size); }
  .seat__chair svg { position: absolute; inset: 0; width: 100%; height: 100%; }
  .seat__chair circle {
    fill: none;
    stroke: var(--control-line);
    stroke-width: 1.5;
    stroke-dasharray: 4 4;
    transition: stroke-dasharray var(--duration-spring) var(--ease-out), stroke var(--duration-spring) var(--ease-out);
  }
  .seat__chair--sent circle { stroke: var(--accent); stroke-dasharray: 8 0; }
  .seat__chair--taken circle { stroke: transparent; stroke-dasharray: 8 0; }
  .seat__chair .seat__face { position: absolute; inset: 0; }
  .empty-room__line { margin: 0; font-size: 1rem; line-height: 1.5rem; color: var(--text); text-wrap: pretty; }
  .empty-room__acts { display: flex; flex-wrap: wrap; gap: 0.75rem; }
  .empty-room__facts { display: grid; justify-content: start; gap: 0.375rem; padding-top: 1rem; border-top: 1px solid var(--line-soft); font-family: var(--font-mono); font-size: 0.75rem; line-height: 1rem; }

  @media (max-width: 479px) {
    .empty-room__acts { flex-wrap: nowrap; }
    .empty-room__copy { flex: 1; }
    .empty-room__qr { flex: none; width: 2.75rem; padding-inline: 0; }
    .empty-room__qr span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  }
  @media (max-height: 760px) {
    .empty-room { gap: 0.75rem; }
    .seat { gap: 0.375rem; --avatar-size: 2.5rem; }
    .seat__name { font-size: 0.875rem; line-height: 1.25rem; }
    .empty-room__line { font-size: 0.875rem; line-height: 1.25rem; }
    .empty-room--app .empty-room__facts { display: none; }
  }
  @container (max-height: 22rem) {
    .empty-room__facts { display: none; }
  }
</style>
