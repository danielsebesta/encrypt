<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { t } from '../../lib/t';
  import { gradientFor, type Alias } from '../../lib/alias';
  import { pulse } from '../../lib/motion';
  import Icon from '../Icon.svelte';
  import SafetyGrid from '../ui/SafetyGrid.svelte';

  type Member = {
    pk: string;
    name: string;
    alias?: Alias;
    trusted: boolean;
    safety: string;
    code: string;
  };

  let {
    dict,
    kind = 'chat',
    appMode = false,
    members,
    online,
    verified,
    differing,
    self = '',
    focus = '',
    ontrust,
    onverify,
    ondiffer,
    oninvite,
  }: {
    dict: Record<string, string>;
    kind?: 'chat' | 'board';
    appMode?: boolean;
    members: Member[];
    online: Set<string>;
    verified: Set<string>;
    /** Keys somebody compared and found to differ. Whoever leaves it out forgets them with this list. */
    differing?: Set<string>;
    self?: string;
    /** The member whose emoji are shown first. */
    focus?: string;
    ontrust: (pk: string) => void;
    onverify: (pk: string, ok: boolean) => void;
    ondiffer?: (pk: string, differs: boolean) => void;
    oninvite?: () => void;
  } = $props();

  let openPk = $state(untrack(() => focus));
  let ticked = $state<Record<string, boolean>>({});
  let own = $state<Record<string, boolean>>({});

  $effect.pre(() => { if (focus) openPk = focus; });

  /** The few texts that name the place come from the texts of that place. */
  const place = $derived(kind === 'chat' ? 'chat' : 'whiteboard');
  const others = $derived(members.filter((member) => member.pk !== self));
  const here = $derived(others.filter((member) => online.has(member.pk)));
  const earlier = $derived(others.filter((member) => !online.has(member.pk)));

  const domId = (pk: string) => `chat-member-${pk.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const differs = (pk: string) => (differing ? differing.has(pk) : Boolean(own[pk]));

  function toggle(pk: string) {
    openPk = openPk === pk ? '' : pk;
  }

  /** The buttons go away with the answer, so the focus moves to the row, which now says it. */
  async function settle(pk: string) {
    await tick();
    document.getElementById(domId(pk))?.focus({ preventScroll: true });
  }

  function mark(pk: string, differ: boolean) {
    own[pk] = differ;
    ticked[pk] = false;
    ondiffer?.(pk, differ);
    void settle(pk);
  }

  function match(member: Member) {
    if (!member.trusted) ontrust(member.pk);
    onverify(member.pk, true);
    ticked[member.pk] = false;
    pulse(document.getElementById(domId(member.pk))?.closest('.chat-members__list'));
    void settle(member.pk);
  }

  function mismatch(pk: string) {
    onverify(pk, false);
    mark(pk, true);
  }

  function stateOf(member: Member): 'danger' | 'warn' | 'verified' | 'plain' {
    if (differs(member.pk)) return 'danger';
    if (!member.trusted) return 'warn';
    return verified.has(member.pk) ? 'verified' : 'plain';
  }

  const WORDS = { danger: 'chat.verifyMismatchShort', warn: 'chat.keyNew', verified: 'chat.verified', plain: 'chat.notVerified' } as const;
  const secondary = $derived(appMode ? 'app-sheet-btn app-sheet-btn--tonal' : 'btn-secondary');
  const primary = $derived(appMode ? 'app-sheet-btn' : 'btn');
</script>

{#snippet row(member: Member)}
  {@const state = stateOf(member)}
  {@const open = openPk === member.pk}
  <li class="chat-member">
    <button type="button" id={domId(member.pk)} class="person" aria-expanded={open} aria-controls="{domId(member.pk)}-panel" onclick={() => toggle(member.pk)}>
      <span class="avatar chat-avatar" style="background: {gradientFor(member.alias, member.name)}" aria-hidden="true">
        {#if online.has(member.pk)}<span class="avatar__dot"></span>{/if}
      </span>
      <span class="person__text">
        <span class="person__name">{member.name}</span>
        <span class="person__sub chat-member__state--{state}">{t(dict, WORDS[state])}</span>
      </span>
      {#if state !== 'plain'}<Icon name={state === 'verified' ? 'shield-check' : 'shield'} size={20} class="chat-member__shield chat-member__shield--{state}" />{/if}
      <Icon name="chevron-down" class="chat-member__chevron {open ? 'chat-member__chevron--open' : ''}" />
    </button>
    {#if open}
      <div class="chat-member__panel" id="{domId(member.pk)}-panel">
        {#if state === 'danger'}
          <p class="status status--error" role="alert">{t(dict, `${place}.verifyMismatchWarn`)}</p>
          <div class="form-actions">
            <button type="button" class={secondary} onclick={() => mark(member.pk, false)}>{t(dict, 'chat.compareAgain')}</button>
            {#if !appMode}<a class="btn" href="/{place}">{t(dict, `${place}.startNewRoom`)}</a>{/if}
          </div>
        {:else if state === 'verified'}
          <p class="chat-member__hint">{t(dict, 'chat.verifiedNote')}</p>
          <SafetyGrid groups={member.safety.split(' ')} {dict} compact />
          <button type="button" class={appMode ? secondary : 'btn-link'} onclick={() => { onverify(member.pk, false); void settle(member.pk); }}>{t(dict, 'chat.verifyReset')}</button>
        {:else}
          <p class="chat-member__hint" class:chat-member__hint--warn={state === 'warn'}>{t(dict, state === 'warn' ? 'chat.keyNewHint' : 'chat.verifyHint')}</p>
          {#if member.safety}<SafetyGrid groups={member.safety.split(' ')} {dict} onconfirm={() => { ticked[member.pk] = true; }} />{/if}
          <div class="form-actions">
            <button type="button" class="{secondary} text-danger" disabled={!member.safety} onclick={() => mismatch(member.pk)}>{t(dict, 'chat.verifyMismatch')}</button>
            <button type="button" class={ticked[member.pk] || appMode ? primary : secondary} disabled={!member.safety} onclick={() => match(member)}>{t(dict, 'chat.verifyMatch')}</button>
          </div>
        {/if}
        {#if member.code && state !== 'danger'}
          <p class="chat-member__code">{t(dict, 'chat.keyCode')} <span>{member.code}</span></p>
        {/if}
      </div>
    {/if}
  </li>
{/snippet}

{#if others.length === 0}
  <div class="chat-members__empty">
    <p>{t(dict, 'chat.noMembersYet')}</p>
    {#if oninvite}<button type="button" class="btn-secondary" onclick={oninvite}><Icon name="users" />{t(dict, 'chat.invite')}</button>{/if}
  </div>
{/if}
{#if here.length > 0}
  <section>
    <h3 class="chat-members__heading">{t(dict, 'chat.membersOnline')} · {here.length}</h3>
    <ul class="chat-members__list">{#each here as member (member.pk)}{@render row(member)}{/each}</ul>
  </section>
{/if}
{#if earlier.length > 0}
  <section>
    <h3 class="chat-members__heading">{t(dict, `${place}.membersEarlier`)}</h3>
    <ul class="chat-members__list">{#each earlier as member (member.pk)}{@render row(member)}{/each}</ul>
  </section>
{/if}

<style>
  .chat-members__heading {
    margin: 0 0 0.5rem;
    font-size: 0.75rem;
    font-weight: 500;
    line-height: 1rem;
    color: var(--muted);
  }
  .chat-members__empty {
    display: grid;
    justify-items: start;
    gap: 0.75rem;
    font-size: 0.875rem;
    line-height: 1.25rem;
    color: var(--muted);
  }
  .chat-members__empty p { margin: 0; }
  .chat-members__list {
    list-style: none;
    margin: 0;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    overflow: hidden;
    background: var(--surface);
  }
  .chat-member__state--verified { color: var(--accent-strong); }
  .chat-member__state--warn { color: var(--warn); }
  .chat-member__state--danger { color: var(--danger); }
  .chat-member :global(.chat-member__shield) { flex: none; }
  .chat-member :global(.chat-member__shield--verified) { color: var(--accent); }
  .chat-member :global(.chat-member__shield--warn) { color: var(--warn); }
  .chat-member :global(.chat-member__shield--danger) { color: var(--danger); }
  .chat-member :global(.chat-member__chevron) { flex: none; color: var(--muted); transition: transform var(--duration-base) var(--ease-out); }
  .chat-member :global(.chat-member__chevron--open) { transform: rotate(180deg); }
  .chat-member__panel {
    container-type: inline-size;
    display: grid;
    gap: 0.75rem;
    justify-items: start;
    padding: 0.25rem 0.75rem 0.75rem;
  }
  .chat-member__panel > :global(.safety-grid) { justify-self: center; }
  @container (max-width: 16.875rem) {
    .chat-member__panel > :global(.safety-grid:not(.safety-grid--compact)) { --cell: 1.75rem; }
  }
  .chat-member__panel > .form-actions { justify-self: stretch; }
  .chat-member__panel > .form-actions > * { flex: 1 1 auto; }
  .chat-member__hint {
    margin: 0;
    font-size: 0.875rem;
    line-height: 1.25rem;
    color: var(--muted);
  }
  .chat-member__hint--warn { color: var(--warn); }
  .chat-member__code {
    margin: 0;
    font-size: 0.75rem;
    line-height: 1.25rem;
    color: var(--muted);
  }
  .chat-member__code span {
    margin-inline-start: 0.25rem;
    font-size: 0.875rem;
    letter-spacing: 0.06em;
  }
</style>
