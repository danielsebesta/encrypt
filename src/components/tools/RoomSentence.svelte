<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../Icon.svelte';
  import Check from '../ui/Check.svelte';
  import Field from '../ui/Field.svelte';
  import LockIcon from '../ui/LockIcon.svelte';
  import Picks from '../ui/Picks.svelte';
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
    separate?: boolean;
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
    keep = '', place = '', cursor = false, passwordOk, passwordNote, separate = $bindable(false), copyInvite = $bindable(), open = $bindable(), icon, startLabel, busy, onstart, onconfirm, answer,
  }: Props = $props();

  const uid = $props.id();
  let menu = $state<SentenceMenu>();
  let turns = $state({ name: 0, room: 0 });
  let rolled = $state('');

  const randomName = $derived(aliasName(dict, alias));
  const accessText = $derived(separate
    ? (t(dict, 'tools.shareForm.says.apart').match(/\[(.+)\]/)?.[1] ?? t(dict, 'common.setup.anyone'))
    : t(dict, 'common.setup.anyone'));
  const accessOptions = $derived([
    { id: 'anyone' as const, text: t(dict, 'tools.shareForm.protection.password') },
    { id: 'apart' as const, text: t(dict, 'tools.shareForm.protection.apart') },
  ]);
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
  <button type="button" id="{uid}-{id}" class="btn-link sentence__value" aria-haspopup="dialog" aria-expanded={open === id} aria-controls={open === id ? `${uid}-menu` : undefined} onclick={() => { open = open === id ? null : id; }}>
    {#if id === 'name'}
      <span class="sr-only">{t(dict, 'chat.yourName')}: </span><u>{#if nick}{nick}{:else}<Reel text={randomName} onmount />{/if}</u>
    {:else if id === 'room'}
      <span class="sr-only">{roomLabel}: </span><u class="sentence__mono">{#if room !== suggestedRoom}{room}{:else}<Reel text={room} onmount />{/if}</u>
    {:else}
      <span class="sentence__words">{@render choice(id, words)}{stop}</span>
    {/if}
  </button>
{/snippet}

{#snippet die(label: string, count: number, roll: () => void)}
  <button type="button" class="btn-ghost btn-sm btn-icon flush-end sentence__die" aria-label={label} title={label} disabled={!ready} onclick={roll}>
    <span style="--turns: {count}"><Icon name="dices" size={16} /></span>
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
    <div class="setup-head">
      <div class="setup-head__avatar">
        {@render face()}
        {#if cursor && ready}<span class="sentence__cursor" style="color: {aliasColor(alias)}"><Icon name="mouse-pointer-2" size={16} /></span>{/if}
      </div>
      <div class="setup-head__rows">
        {#each lines.filter((l) => l.id === 'name' || l.id === 'room') as line (line.id)}
          <div class="setup-head__row" class:setup-head__row--name={line.id === 'name'}>
            <span class="setup-head__label" aria-hidden="true">{line.id === 'name' ? t(dict, 'chat.yourName') : roomLabel}</span>
            {#if ready}{@render value(line.id as Question, '', '')}{:else}<span class="sentence__blank"></span>{/if}
            {@render die(line.id === 'name' ? t(dict, 'chat.empty.reroll') : roomAnother, line.id === 'name' ? turns.name : turns.room, line.id === 'name' ? rollName : rollRoom)}
          </div>
        {/each}
      </div>
    </div>
    <p class="sentence__text">
      {#each lines.filter((l) => l.id !== 'name' && l.id !== 'room') as line, i (i)}
        <span class="sentence__line">{#if line.before}<span class="sentence__lead">{line.before}</span>{' '}{/if}{#if line.id === 'keep'}{@render value('keep', keep, line.stop)}{:else if line.id === 'access'}<span class="whitespace-nowrap"><LockIcon locked={ready && passwordOk} size={16} class="sentence__lock" />{'\u00a0'}{@render value('access', accessText, line.stop)}</span>{:else if line.id}<span class="sentence__fact">{place}<span class="sentence__lead">{line.stop}</span></span>{/if}{#if line.after}{' '}<span class="sentence__lead">{line.after}</span>{/if}</span>{' '}
      {/each}
    </p>
    <p class="sentence__note" class:invisible={!ready}>{passwordNote}</p>
    {#if open}
      {#key open}
        <SentenceMenu id="{uid}-menu" word="{uid}-{open}" size={open === 'access' && separate ? 'form' : open === 'access' || open === 'keep' ? 'list' : 'field'} onclose={() => { open = null; }} bind:this={menu}>
          <form class="sentence-menu__form" method="dialog" novalidate onsubmit={confirm}>
            {#if open === 'name'}
              {@render typed(t(dict, 'chat.yourName'), '', nick, randomName, (input) => { nick = clean(input, cleanNickname); }, false)}
            {:else if open === 'room'}
              {@render typed(roomLabel, roomHint, typedRoom, suggestedRoom, (input) => { typedRoom = clean(input, cleanRoom); }, true)}
            {:else if open === 'access'}
              <Picks label={t(dict, 'tools.shareForm.protection.label')} options={accessOptions} value={separate ? 'apart' : 'anyone'} onpick={(id) => { separate = id === 'apart'; if (!separate) menu?.picked(); }} />
              {#if separate}{@render answer(open, () => menu?.picked())}{/if}
              <div class="menu__sep"></div>
              <Check label={t(dict, 'common.setup.copy')} bind:checked={copyInvite} />
            {:else}
              {@render answer(open, () => menu?.picked())}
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
