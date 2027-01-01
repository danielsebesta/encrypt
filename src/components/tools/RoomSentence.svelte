<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../Icon.svelte';
  import Check from '../ui/Check.svelte';
  import Field from '../ui/Field.svelte';
  import LockIcon from '../ui/LockIcon.svelte';
  import Reel from '../ui/Reel.svelte';
  import SentenceMenu from '../ui/SentenceMenu.svelte';
  import { aliasColor, aliasGradient, aliasKey, aliasName, cleanNickname, newAlias, type Alias } from '../../lib/alias';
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
    /** The answers to `keep` and `access`. The second argument closes the menu after a plain one. */
    answer: Snippet<[Question, () => void]>;
  }

  let {
    dict, text, ready, alias = $bindable(), nick = $bindable(), suggestedRoom = $bindable(), typedRoom = $bindable(), room, roomLabel, roomHint, roomAnother, cleanRoom,
    keep = '', place = '', cursor = false, passwordOk, passwordNote, copyInvite = $bindable(), open = $bindable(), icon, startLabel, busy, onstart, onconfirm, answer,
  }: Props = $props();

  const uid = $props.id();
  let menu = $state<SentenceMenu>();
  let turns = $state({ name: 0, room: 0 });
  let rolled = $state('');

  const randomName = $derived(aliasName(dict, alias));
  const lines = $derived(text.split('\n').map((line) => {
    const [, before = line, id = '', stop = '', after = ''] = line.match(/^(.*?)\{(\w+)\}([.,!?]*)(.*)$/) ?? [];
    return { before: before.trim(), id, stop, after: after.trim() };
  }));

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

  function confirm(event: SubmitEvent) {
    event.preventDefault();
    if (open !== 'access' || onconfirm()) menu?.close();
    else focusFirstInvalid(event.currentTarget as HTMLElement);
  }
</script>

{#snippet face()}<span class="avatar sentence__face" use:hop={ready ? aliasKey(alias) : ''} style={ready ? `background: ${aliasGradient(alias, nick || randomName)}` : undefined} aria-hidden="true"></span>{/snippet}

{#snippet choice(id: Question, words: string)}{#if words}<u>{#if open === id}{#key words}<span class="swap-in">{words}</span>{/key}{:else}{words}{/if}</u>{/if}{/snippet}

{#snippet value(id: Question, words: string, stop: string)}
  {@const last = words.lastIndexOf(' ') + 1}
  <button type="button" id="{uid}-{id}" class="btn-link sentence__value" aria-haspopup="dialog" aria-expanded={open === id} aria-controls={open === id ? `${uid}-menu` : undefined} onclick={() => { open = open === id ? null : id; }}>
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

{#snippet typed(label: string, hint: string, value: string, placeholder: string, take: (input: HTMLInputElement) => void, mono: boolean)}
  <Field {label} {hint} hideLabel>
    {#snippet children(control)}
      <div class="sentence-menu__typed">
        <input {...control} class="input" class:input--mono={mono} type="text" {value} {placeholder} data-menu-focus oninput={(event) => { if (!event.isComposing) take(event.currentTarget); }} oncompositionend={(event) => take(event.currentTarget)} autocomplete="off" autocapitalize={mono ? 'off' : 'words'} spellcheck="false" enterkeyhint="done" data-lpignore="true" data-1p-ignore data-bwignore="true" />
        <button type="submit" class="btn-ghost btn-sm btn-icon" aria-label={t(dict, 'common.done')} title={t(dict, 'common.done')}><Icon name="check" /></button>
      </div>
    {/snippet}
  </Field>
{/snippet}

<div class="sentence-box">
  <div class="sentence">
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
      </div>
    {/each}
    <p class="sentence__note" class:invisible={!ready}>{passwordNote}</p>
    {#if open}
      {#key open}
        <SentenceMenu id="{uid}-menu" word="{uid}-{open}" size={open === 'access' ? 'form' : open === 'keep' ? 'list' : 'field'} onclose={() => { open = null; }} bind:this={menu}>
          <form class="sentence-menu__form" method="dialog" novalidate onsubmit={confirm}>
            {#if open === 'name'}
              {@render typed(t(dict, 'chat.yourName'), '', nick, randomName, (input) => { nick = clean(input, cleanNickname); }, false)}
            {:else if open === 'room'}
              {@render typed(roomLabel, roomHint, typedRoom, suggestedRoom, (input) => { typedRoom = clean(input, cleanRoom); }, true)}
            {:else}
              {@render answer(open, () => menu?.picked())}
              {#if open === 'access'}<Check label={t(dict, 'common.setup.copy')} bind:checked={copyInvite} />{/if}
            {/if}
          </form>
        </SentenceMenu>
      {/key}
    {/if}
  </div>
  <form class="sentence__start" method="dialog" onsubmit={(event) => { event.preventDefault(); if (!busy) onstart(); }}>
    <button class="btn btn-block" type="submit" aria-busy={busy || undefined}><Icon name={icon} />{startLabel}</button>
  </form>
  <p class="sr-only" role="status">{rolled}</p>
</div>
