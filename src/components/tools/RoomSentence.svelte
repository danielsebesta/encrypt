<script lang="ts">
  import { onDestroy, type Snippet } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import Check from '../ui/Check.svelte';
  import Field from '../ui/Field.svelte';
  import LockIcon from '../ui/LockIcon.svelte';
  import Reel from '../ui/Reel.svelte';
  import { aliasColor, aliasGradient, aliasKey, aliasName, cleanNickname, newAlias, type Alias } from '../../lib/alias';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import { focusFirstInvalid } from '../../lib/focusInvalid';
  import { haptic } from '../../lib/haptics';
  import type { IconName } from '../../lib/iconManifest';
  import { hop } from '../../lib/motion';
  import { suggestRoomName } from '../../lib/roomSuggestion';
  import { t } from '../../lib/t';

  type Question = 'name' | 'room' | 'keep' | 'access';

  interface Props {
    dict: Record<string, string>;
    /** One line per fact: `{name}`, `{room}`, `{keep}` and `{access}` can be changed, `{place}` is only read. */
    text: string;
    /** The values exist only in the browser; until then their lines keep their height. */
    ready: boolean;
    alias: Alias;
    nick: string;
    suggestedRoom: string;
    typedRoom: string;
    room: string;
    roomLabel: string;
    roomTitle: string;
    roomHint: string;
    roomAnother: string;
    cleanRoom: (input: string) => string;
    keep?: string;
    place?: string;
    /** The colour everyone will see this person's cursor in. */
    cursor?: boolean;
    passwordOk: boolean;
    /** What the screen says about the password. Never the password. */
    passwordNote: string;
    copyInvite: boolean;
    open: Question | null;
    icon: IconName;
    startLabel: string;
    busy: boolean;
    onstart: () => void;
    /** Done in a question: false keeps it open on the field that is wrong. */
    onconfirm: () => boolean;
    /** The answers to `keep` and `access`. */
    answer: Snippet<[Question]>;
  }

  let {
    dict, text, ready, alias = $bindable(), nick = $bindable(), suggestedRoom = $bindable(), typedRoom = $bindable(), room, roomLabel, roomTitle, roomHint, roomAnother, cleanRoom,
    keep = '', place = '', cursor = false, passwordOk, passwordNote, copyInvite = $bindable(), open = $bindable(), icon, startLabel, busy, onstart, onconfirm, answer,
  }: Props = $props();

  const SHEET_OUT_MS = 200;
  const uid = $props.id();
  const phone = new MediaQuery('max-width: 639px');
  let root = $state<HTMLElement>();
  let panel = $state<HTMLElement>();
  let turns = $state({ name: 0, room: 0 });
  let rolled = $state('');
  let leaving = $state<Question | null>(null);
  let leaveTimer: ReturnType<typeof setTimeout> | undefined;

  const randomName = $derived(aliasName(dict, alias));
  const asked = $derived(open ?? leaving);
  const lines = $derived(text.split('\n').map((line) => {
    const [, before = line, id = '', stop = '', after = ''] = line.match(/^(.*?)\{(\w+)\}([.,!?]*)(.*)$/) ?? [];
    return { before: before.trim(), id, stop, after: after.trim() };
  }));
  const questions = $derived<Record<Question, { title: string; sub: string }>>({
    name: { title: t(dict, 'common.setup.you.title'), sub: t(dict, 'common.setup.you.sub') },
    room: { title: roomTitle, sub: '' },
    keep: { title: t(dict, 'chat.setup.keep.title'), sub: t(dict, 'chat.setup.keep.sub') },
    access: { title: t(dict, 'common.setup.access.title'), sub: t(dict, 'common.setup.access.sub') },
  });

  // A narrow sheet has no room for more than the name itself.
  const ifEmpty = (name: string) => (phone.current ? name : t(dict, 'common.ifEmpty').replace('{name}', name));

  function rollName() {
    nick = '';
    alias = newAlias();
    turns.name += 1;
    rolled = aliasName(dict, alias);
    haptic('light');
  }

  function rollRoom() {
    typedRoom = '';
    suggestedRoom = suggestRoomName();
    turns.room += 1;
    rolled = suggestedRoom;
    haptic('light');
  }

  function clean(input: HTMLInputElement, cleaner: (value: string) => string): string {
    const next = cleaner(input.value);
    if (next !== input.value) {
      const caret = cleaner(input.value.slice(0, input.selectionStart ?? undefined)).length;
      input.value = next;
      input.setSelectionRange(caret, caret);
    }
    return next;
  }

  const trigger = (id: Question) => root?.querySelector<HTMLElement>(`#${uid}-${id}`);

  function enter() {
    (panel?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? panel?.querySelector<HTMLElement>('[aria-checked="true"], input[type="text"]') ?? panel)?.focus({ preventScroll: true });
  }

  $effect(() => {
    if (!open || !panel) return;
    enter();
    panel.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  });

  function close(returnFocus: boolean) {
    const from = open;
    if (!from) return;
    open = null;
    if (phone.current) {
      leaving = from;
      clearTimeout(leaveTimer);
      leaveTimer = setTimeout(() => { leaving = null; }, SHEET_OUT_MS);
    } else if (returnFocus) trigger(from)?.focus({ preventScroll: true });
  }

  function confirm(event: SubmitEvent) {
    event.preventDefault();
    if (open !== 'access' || onconfirm()) close(true);
    else focusFirstInvalid(event.currentTarget as HTMLElement);
  }

  function onPanelKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  }

  function onPanelFocusout(event: FocusEvent) {
    const next = event.relatedTarget;
    if (next instanceof Node && !panel?.contains(next) && !(open && trigger(open)?.contains(next))) close(false);
  }

  function onPointerdown(event: PointerEvent) {
    if (!open || !panel || !(event.target instanceof Node)) return;
    if (!panel.contains(event.target) && !trigger(open)?.contains(event.target)) close(false);
  }

  onDestroy(() => clearTimeout(leaveTimer));
</script>

<svelte:document onpointerdowncapture={onPointerdown} />

{#snippet face()}<span class="avatar sentence__face" use:hop={ready ? aliasKey(alias) : ''} style={ready ? `background: ${aliasGradient(alias, nick || randomName)}` : undefined} aria-hidden="true"></span>{/snippet}

{#snippet choice(id: Question, words: string)}{#if words}<u>{#if open === id}{#key words}<span class="swap-in">{words}</span>{/key}{:else}{words}{/if}</u>{/if}{/snippet}

{#snippet value(id: Question, words: string, stop: string)}
  {@const last = words.lastIndexOf(' ') + 1}
  <button type="button" id="{uid}-{id}" class="btn-link sentence__value" aria-haspopup="dialog" aria-expanded={open === id} aria-controls={open === id && !phone.current ? `${uid}-panel` : undefined} onclick={() => { if (open === id) close(true); else open = id; }}>
    {#if id === 'name'}
      <span class="sr-only">{t(dict, 'chat.yourName')}: </span><span class="sentence__words"><u>{#if nick}{nick}{:else}<Reel text={randomName} onmount />{/if}</u>{stop}</span>
    {:else if id === 'room'}
      <span class="sr-only">{roomLabel}: </span><span class="sentence__words"><u class="sentence__mono">{#if room !== suggestedRoom}{room}{:else}<Reel text={room} onmount />{/if}</u>{stop}</span>
    {:else}
      <span class="sentence__words">{@render choice(id, words.slice(0, last))}<span class="whitespace-nowrap">{@render choice(id, words.slice(last))}{stop}{'\u00a0'}<Icon name="chevron-down" class="sentence__chevron" /></span></span>
    {/if}
  </button>
{/snippet}

{#snippet die(label: string, count: number, roll: () => void)}
  <button type="button" class="btn-ghost btn-sm btn-icon flush-end sentence__die" aria-label={label} title={label} disabled={!ready} onclick={roll}>
    <span style="--turns: {count}"><Icon name="dices" /></span>
  </button>
{/snippet}

{#snippet question(id: Question)}
  {#if id === 'name'}
    <Field label={t(dict, 'chat.yourName')} hint={t(dict, 'chat.nicknameHint')} optional={t(dict, 'common.optional')}>
      {#snippet children(control)}
        <div class="sentence__own">
          {#if phone.current}{@render face()}{/if}
          <input {...control} class="input" type="text" value={nick} oninput={(event) => { if (!event.isComposing) nick = clean(event.currentTarget, cleanNickname); }} oncompositionend={(event) => { nick = clean(event.currentTarget, cleanNickname); }} placeholder={ifEmpty(randomName)} autocomplete="off" autocapitalize="words" spellcheck="false" enterkeyhint="done" data-lpignore="true" data-1p-ignore data-bwignore="true" />
        </div>
      {/snippet}
    </Field>
  {:else if id === 'room'}
    <Field label={roomLabel} hint={roomHint} optional={t(dict, 'common.optional')}>
      {#snippet children(control)}
        <input {...control} class="input input--mono" type="text" value={typedRoom} oninput={(event) => { if (!event.isComposing) typedRoom = clean(event.currentTarget, cleanRoom); }} oncompositionend={(event) => { typedRoom = clean(event.currentTarget, cleanRoom); }} placeholder={ifEmpty(suggestedRoom)} autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" data-lpignore="true" data-1p-ignore data-bwignore="true" />
      {/snippet}
    </Field>
  {:else}
    {@render answer(id)}
    {#if id === 'access'}<Check label={t(dict, 'common.setup.copy')} bind:checked={copyInvite} />{/if}
  {/if}
{/snippet}

<div class="sentence-box">
  <div class="sentence" bind:this={root}>
    {#each lines as line, i (i)}
      <div class="sentence__line" class:sentence__line--name={line.id === 'name'}>
        {#if line.before}<span class="sentence__lead">{line.before}</span>{/if}
        {#if line.id === 'name'}
          <span class="sentence__mark">{@render face()}{#if cursor && ready}<span class="sentence__cursor" style="color: {aliasColor(alias)}"><Icon name="mouse-pointer-2" size={20} /></span>{/if}</span>
        {:else if line.id === 'access'}
          <span class="sentence__mark"><LockIcon locked={ready && passwordOk} size={20} class="sentence__lock" /></span>
        {/if}
        {#if line.id === 'name' || line.id === 'room'}
          {#if ready}{@render value(line.id, '', line.stop)}{:else}<span class="sentence__blank"></span>{/if}
        {:else if line.id === 'keep'}
          {@render value('keep', keep, line.stop)}
        {:else if line.id === 'access'}
          {@render value('access', t(dict, 'common.setup.anyone'), line.stop)}
        {:else if line.id}
          <span class="sentence__fact">{place}<span class="sentence__lead">{line.stop}</span></span>
        {/if}
        {#if line.after}<span class="sentence__lead">{line.after}</span>{/if}
        {#if line.id === 'name'}
          {@render die(t(dict, 'chat.empty.reroll'), turns.name, rollName)}
        {:else if line.id === 'room'}
          {@render die(roomAnother, turns.room, rollRoom)}
        {/if}
        {#if open && open === line.id && !phone.current}
          <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
          <div id="{uid}-panel" class="popover sentence__panel" role="dialog" tabindex="-1" bind:this={panel} aria-labelledby="{uid}-title" onkeydown={onPanelKeydown} onfocusout={onPanelFocusout}>
            <form class="grid gap-4" method="dialog" novalidate onsubmit={confirm}>
              <div>
                <p id="{uid}-title" class="section-title">{questions[open].title}</p>
                {#if questions[open].sub}<p class="hint">{questions[open].sub}</p>{/if}
              </div>
              {@render question(open)}
              <button type="submit" class="btn-secondary sentence__done">{t(dict, 'common.done')}</button>
            </form>
          </div>
        {/if}
      </div>
    {/each}
    <p class="sentence__note" class:invisible={!ready}>{passwordNote}</p>
  </div>
  <form class="sentence__start" method="dialog" onsubmit={(event) => { event.preventDefault(); if (!busy) onstart(); }}>
    <button class="btn btn-block" type="submit" aria-busy={busy || undefined}><Icon name={icon} />{startLabel}</button>
    <button class="btn-link" type="button" disabled={!ready} onclick={() => { open = 'name'; }}>{t(dict, 'common.setup.ownName')}</button>
  </form>
  <p class="sr-only" role="status">{rolled}</p>
</div>

{#if phone.current}
  <Modal
    bind:open={() => open !== null, (next) => { if (!next) close(false); }}
    {dict}
    title={asked ? questions[asked].title : ''}
    description={asked ? questions[asked].sub : ''}
    initialFocus={open === 'access' ? '[aria-invalid="true"]' : open === 'keep' ? '[aria-checked="true"]' : undefined}
    onsubmit={confirm}
  >
    {#if asked}{@render question(asked)}{/if}
    {#snippet actions()}
      <button type="submit" class="btn">{t(dict, 'common.done')}</button>
    {/snippet}
  </Modal>
{/if}
