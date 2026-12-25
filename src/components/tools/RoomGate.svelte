<script lang="ts" module>
  export type GateState = 'unsupported' | 'changed' | 'locked' | 'full' | 'missing' | 'opening' | 'password' | 'entered';

  const GROW_MS = 260;

  /** The room opens out of the card one has just stood in front of. */
  export function growFrom(room: Element | null | undefined, card: DOMRect | undefined) {
    if (!room || !card || prefersReducedMotion()) return;
    const box = room.getBoundingClientRect();
    const radius = getComputedStyle(room).borderRadius;
    const edges = [card.top - box.top, box.right - card.right, box.bottom - card.bottom, card.left - box.left];
    const from = `inset(${edges.map((edge) => `${Math.max(0, edge)}px`).join(' ')} round ${radius})`;
    room.animate([{ clipPath: from }, { clipPath: `inset(0 round ${radius})` }], { duration: GROW_MS, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
  }
</script>

<script lang="ts">
  import { tick, untrack } from 'svelte';
  import Icon from '../Icon.svelte';
  import CopyButton from '../CopyButton.svelte';
  import PassphraseField from '../PassphraseField.svelte';
  import Disclosure from '../ui/Disclosure.svelte';
  import Field from '../ui/Field.svelte';
  import LockIcon from '../ui/LockIcon.svelte';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import { pulse, refuse } from '../../lib/motion';
  import { t, tApp } from '../../lib/t';

  interface Props {
    dict: Record<string, string>;
    kind: 'chat' | 'board';
    room: string;
    /** Only a chat can be `unsupported`, `changed` or `entered`: the last one is the moment the lock drops before the room shows. */
    state: GateState;
    appMode?: boolean;
    password: string;
    error?: string;
    /** What the browser is really doing while opening: the key is being made, or the room has been asked. */
    step?: 'key' | 'knock' | '';
    /** The server has answered. */
    connected?: boolean;
    /** Somebody is inside and has to answer. */
    people?: boolean;
    /** The full link, for opening the room in another browser. */
    link?: string;
    onsubmit: () => void | Promise<void>;
    onretry: () => void;
    /** Leaves the room in the app, where there is no page to link to. */
    onleave: () => void;
    /** Present when a passkey can fill in the password. */
    onpasskey?: () => void | Promise<void>;
  }

  let {
    dict, kind, room, state: gate, appMode = false, password = $bindable(), error = '', step = '',
    connected = false, people = false, link = '', onsubmit, onretry, onleave, onpasskey,
  }: Props = $props();

  const SLOW_MS = 8000;
  const ASK_MS = 400;
  const FIELD = 'chat-password';
  const STEPS = { key: 0.3, knock: 0.7, in: 1 };

  const texts = $derived(kind === 'chat' ? 'chat' : 'whiteboard');
  const newRoom = $derived(kind === 'chat' ? `/chat?room=${encodeURIComponent(room)}` : `/whiteboard?name=${encodeURIComponent(room)}`);

  let card = $state<HTMLElement>();
  /** The password was typed here, so the form stays while it is being tried. */
  let typed = $state(false);
  let trying = $state(false);
  let tried = $state('');
  /** The locked or full room that is being asked again. */
  let held = $state<GateState | null>(null);
  let still = $state(false);
  let overdue = $state(false);
  const slow = $derived(overdue && !connected);
  let askedAt = 0;
  let left = false;
  let greeted = false;

  const view = $derived(held ?? gate);
  const passing = $derived(gate === 'opening' || gate === 'entered');
  const asks = $derived(view === 'password' || (view === 'missing' && kind === 'board') || (typed && (view === 'missing' || passing)));
  const doing = $derived(gate === 'entered' ? 'in' : !typed ? step : trying && gate === 'password' ? 'key' : gate === 'opening' ? 'knock' : '');
  const doingText = $derived(t(dict, doing ? `${texts}.door.${doing}` : `${texts}.opening`));
  const refused = $derived(gate === 'missing' && typed && password.trim() === tried);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (trying || passing) return;
    tried = password.trim();
    typed = Boolean(tried);
    await run(onsubmit);
    if (!tried) toField();
  }

  async function run(open: () => void | Promise<void>) {
    trying = true;
    try { await open(); } finally { trying = false; }
  }

  function askAgain() {
    if (held) return;
    held = gate;
    still = false;
    left = false;
    askedAt = performance.now();
    onretry();
  }

  function toField() {
    const input = document.getElementById(FIELD) as HTMLInputElement | null;
    input?.focus({ preventScroll: true });
    input?.select();
    return input;
  }

  $effect(() => {
    const now = gate;
    const waiting = untrack(() => held);
    if (!waiting) return;
    if (now === 'opening') { left = true; return; }
    if (!left) return;
    const timer = setTimeout(() => { held = null; still = now === waiting; }, Math.max(0, ASK_MS - (performance.now() - askedAt)));
    return () => clearTimeout(timer);
  });

  $effect(() => {
    if (gate !== 'opening' || step === 'key') return;
    const timer = setTimeout(() => { overdue = true; }, SLOW_MS);
    return () => { clearTimeout(timer); overdue = false; };
  });

  $effect(() => {
    if (gate === 'entered' && !appMode) untrack(() => pulse(card));
    if (gate === 'missing' && untrack(() => typed)) void tick().then(() => refuse(toField()));
    if (gate === 'password' && !greeted) {
      greeted = true;
      if (window.matchMedia('(pointer: fine)').matches) void tick().then(toField);
    }
  });
</script>

{#snippet chatSkeleton(caption: string)}
  <div class="app-skel-chat" role="status" aria-live="polite" aria-label={caption}>
    <div class="app-skel-chat__bar" aria-hidden="true">
      <span class="app-skel app-skel-chat__back"></span>
      <span class="app-skel app-skel--title"></span>
    </div>
    <div class="app-skel-chat__messages" aria-hidden="true">
      <div class="app-skel-chat__row">
        <span class="app-skel app-skel-chat__face"></span>
        <span class="app-skel app-skel-chat__bubble app-skel-chat__bubble--mid"></span>
      </div>
      <div class="app-skel-chat__row app-skel-chat__row--mine">
        <span class="app-skel app-skel-chat__bubble app-skel-chat__bubble--long"></span>
      </div>
      <div class="app-skel-chat__row">
        <span class="app-skel app-skel-chat__face"></span>
        <span class="app-skel app-skel-chat__bubble app-skel-chat__bubble--long"></span>
      </div>
      <div class="app-skel-chat__row app-skel-chat__row--mine">
        <span class="app-skel app-skel-chat__bubble app-skel-chat__bubble--short"></span>
      </div>
      <div class="app-skel-chat__row">
        <span class="app-skel app-skel-chat__face"></span>
        <span class="app-skel app-skel-chat__bubble app-skel-chat__bubble--mid"></span>
      </div>
    </div>
    <p class="app-skel-chat__caption"><LockIcon locked={gate === 'entered'} />{#key caption}<span class="swap-in">{caption}</span>{/key}</p>
  </div>
{/snippet}

{#snippet missing()}{@render says(t(dict, `${texts}.roomMissing`), tApp(dict, `${texts}.roomMissingDetail`, appMode))}{/snippet}

{#snippet says(title: string, detail: string)}
  {#key title}
    <div class="room-gate__says swap-in">
      <h2 class="room-gate__title">{title}</h2>
      {#if detail}<p class="room-gate__detail">{detail}</p>{/if}
    </div>
  {/key}
{/snippet}

{#if kind === 'chat' && appMode && passing && !typed && !held}
  {@render chatSkeleton(slow ? t(dict, `${texts}.door.slow`) : doingText)}
{:else}
  <div class="{kind === 'chat' ? 'chat-center' : 'wb-center'} room-gate" class:room-gate--app={appMode}>
    <section class="room-gate__card" aria-live="polite" bind:this={card}>
      <div class="room-gate__head">
        <span class="icon-tile room-gate__tile" class:icon-tile--accent={gate === 'entered'} aria-hidden="true">
          {#if passing || view === 'locked'}
            <LockIcon size={20} locked={gate === 'entered' || view === 'locked'} />
          {:else}
            <Icon size={20} name={asks ? 'key' : view === 'full' ? 'users' : view === 'missing' ? 'search' : 'triangle-exclamation-point'} />
          {/if}
        </span>
        {#if room}<p class="room-gate__room">{room}</p>{/if}
      </div>

      {#if asks}
        {#if gate === 'entered'}
          {@render says(doingText, '')}
        {:else if gate === 'missing' && !typed}
          {@render missing()}
        {:else}
          {@render says(t(dict, `${texts}.roomRequiresPassword`), t(dict, `${texts}.roomPasswordHint`))}
        {/if}
        <form class="room-gate__form" novalidate onsubmit={submit}>
          {#if onpasskey}
            <button type="button" class="btn btn-block" onclick={() => run(onpasskey)}>{t(dict, 'rooms.unlock')}</button>
          {/if}
          <Field id={FIELD} label={t(dict, `${texts}.password`)} hideLabel={appMode} error={refused ? t(dict, `${texts}.wrongPassword`) : error} required>
            {#snippet children(control)}
              <PassphraseField {dict} mode="enter" id={control.id} bind:value={password} describedby={control['aria-describedby']} invalid={Boolean(control['aria-invalid'])} required />
            {/snippet}
          </Field>
          <button
            type="submit"
            class={onpasskey ? 'btn-secondary btn-block' : 'btn btn-block'}
            aria-busy={doing ? 'true' : undefined}
            data-progress={doing ? '' : undefined}
            style:--progress={doing ? STEPS[doing] : undefined}
          >
            {#key doing}<span class:swap-in={Boolean(doing)}>{doing ? doingText : t(dict, `${texts}.enterRoom`)}</span>{/key}
          </button>
          {#if slow}<p class="hint" role="status">{t(dict, `${texts}.door.slow`)}</p>{/if}
        </form>
        {#if gate === 'missing'}
          <div class="room-gate__else">
            {#if typed}<p class="hint">{t(dict, `${texts}.emptyRoomsGo`)}</p>{/if}
            {#if appMode}
              <button type="button" class="btn-secondary btn-block" onclick={onleave}>{t(dict, 'common.back')}</button>
            {:else}
              <a class="btn-link" href={newRoom}>{t(dict, `${texts}.roomMissingCreate`)}</a>
            {/if}
          </div>
        {/if}
      {:else if passing && !held}
        <div class="room-gate__steps">
          {@render says(doingText, slow ? t(dict, `${texts}.door.slow`) : doing === 'key' ? t(dict, `${texts}.door.keySub`) : doing === 'knock' ? people ? t(dict, `${texts}.door.knockPeople`) : t(dict, `${texts}.door.knockSub`) : '')}
        </div>
      {:else if view === 'missing'}
        {@render missing()}
        <div class="room-gate__acts">
          {#if appMode}
            <button type="button" class="btn btn-block" onclick={onretry}>{t(dict, `${texts}.typePassword`)}</button>
            <button type="button" class="btn-secondary btn-block" onclick={onleave}>{t(dict, 'common.back')}</button>
          {:else}
            <a class="btn btn-block" href="/chat">{t(dict, `${texts}.roomMissingCreate`)}</a>
            <button type="button" class="btn-link" onclick={onretry}>{t(dict, `${texts}.typePassword`)}</button>
          {/if}
        </div>
      {:else if view === 'unsupported'}
        {@render says(t(dict, `${texts}.unsupportedBrowser`), t(dict, `${texts}.unsupportedDetail`))}
        <div class="room-gate__acts">
          {#if link}<CopyButton text={link} label={t(dict, `${texts}.inviteCard.copyInvite`)} copiedLabel={t(dict, `${texts}.inviteCard.copiedInvite`)} errorLabel={t(dict, `${texts}.tryAgain`)} variant="primary" size="md" block />{/if}
          {#if appMode}<button type="button" class="btn-secondary btn-block" onclick={onleave}>{t(dict, 'common.back')}</button>{/if}
        </div>
        <Disclosure title={t(dict, `${texts}.unsupportedWhyTitle`)}><p class="hint">{t(dict, `${texts}.unsupportedWhy`)}</p></Disclosure>
      {:else if view === 'changed'}
        {@render says(t(dict, `${texts}.configChanged`), t(dict, `${texts}.configChangedDetail`))}
        <div class="room-gate__acts">
          {#if appMode}
            <button type="button" class="btn btn-block" onclick={onleave}>{t(dict, 'common.back')}</button>
          {:else}
            <a class="btn btn-block" href="/chat">{t(dict, `${texts}.roomMissingCreate`)}</a>
          {/if}
        </div>
      {:else}
        {@render says(view === 'locked' ? t(dict, kind === 'board' ? 'common.roomLock.outTitleBoard' : 'common.roomLock.outTitle') : t(dict, `${texts}.roomFull`), view === 'locked' ? t(dict, 'common.roomLock.outDetail') : t(dict, `${texts}.roomFullDetail`))}
        <div class="room-gate__acts">
          <button type="button" class="btn btn-block" aria-busy={held ? 'true' : undefined} onclick={askAgain}>{t(dict, `${texts}.roomFullRetry`)}</button>
          {#if appMode}<button type="button" class="btn-secondary btn-block" onclick={onleave}>{t(dict, 'common.back')}</button>{/if}
          <p class="hint room-gate__answer" role="status">
            {#if held && slow}{t(dict, `${texts}.door.slow`)}{:else if still && !held}<span class="swap-in">{view === 'locked' ? t(dict, 'common.roomLock.still') : t(dict, `${texts}.roomFullStill`)}</span>{/if}
          </p>
        </div>
      {/if}
    </section>
  </div>
{/if}

<style>
  .room-gate {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 2rem 1rem;
  }
  .room-gate:not(.room-gate--app) {
    align-items: flex-start;
    padding: clamp(0.25rem, calc(12dvh - 3rem), 5rem) 0 2rem;
  }
  @media (max-width: 639px) {
    .room-gate:not(.room-gate--app) { padding-inline: 1rem; }
  }
  :global(.page :is(.chat-container, .wb-container)):has(> .room-gate) {
    height: auto;
    border: 0;
    border-radius: 0;
    background: none;
    overflow: visible;
  }
</style>
