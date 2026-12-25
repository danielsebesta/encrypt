<script lang="ts">
  import Icon from '../../Icon.svelte';
  import { aliasGradient, gradientFor, type Alias } from '../../../lib/alias';
  import { t } from '../../../lib/t';
  import type { BoardMember } from '../../../lib/whiteboardProtocol';

  interface Props {
    dict: Record<string, string>;
    open: boolean;
    me: { name: string; alias: Alias; code: string };
    /** Copies: the board changes its members in place, and an entry that is the same object is not drawn again here. */
    members: BoardMember[];
    /** By public key, empty until they are worked out. */
    codes: Record<string, { code: string; safety: string }>;
    /** Public keys of the members who are on the board right now. */
    online: string[];
    ontrust: (pk: string) => void;
    onclose: () => void;
  }

  let { dict, open, me, members, codes, ontrust, onclose }: Props = $props();
</script>

{#if open}
  <section id="wb-people" class="wb-chat wb-people popover" aria-labelledby="wb-people-title">
    <header class="wb-chat__head">
      <h2 id="wb-people-title" class="wb-chat__title">{t(dict, 'whiteboard.people')}</h2>
      <button type="button" class="btn-ghost btn-icon btn-sm wb-btn" onclick={onclose} aria-label={t(dict, 'whiteboard.peopleClose')} title={t(dict, 'whiteboard.peopleClose')}>
        <Icon name="x" size={16} />
      </button>
    </header>
    <div class="wb-chat__list" role="group" aria-labelledby="wb-people-title" tabindex="0">
      <ul class="wb-people__list">
        <li class="wb-member">
          <span class="wb-avatar" style="background: {aliasGradient(me.alias, me.name)}" aria-hidden="true"></span>
          <div class="min-w-0 flex-1">
            <p class="wb-member__name">{me.name} <span class="text-muted">· {t(dict, 'whiteboard.you')}</span></p>
            <p class="wb-member__line"><span class="hint">{t(dict, 'whiteboard.keyCode')}</span><span class="wb-member__emoji">{me.code}</span></p>
          </div>
        </li>
        {#each members as member (member.pk)}
          <li class="wb-member" class:wb-member--warn={!member.trusted}>
            <span class="wb-avatar" style="background: {gradientFor(member.alias, member.name)}" aria-hidden="true"></span>
            <div class="min-w-0 flex-1">
              <p class="wb-member__name">
                {member.name}
                {#if !member.trusted}<span class="badge badge--warn">{t(dict, 'whiteboard.keyNew')}</span>{/if}
              </p>
              <p class="wb-member__line"><span class="hint">{t(dict, 'whiteboard.keyCode')}</span><span class="wb-member__emoji">{codes[member.pk]?.code ?? ''}</span></p>
              <p class="wb-member__line"><span class="hint">{t(dict, 'whiteboard.safetyNumber')}</span><span class="wb-member__emoji wb-member__safety">{#each (codes[member.pk]?.safety ?? '').split(' ') as group}<span>{group}</span>{/each}</span></p>
              {#if !member.trusted}
                <p class="hint">{t(dict, 'whiteboard.keyNewHint')}</p>
                <button type="button" class="btn-secondary btn-sm" onclick={() => ontrust(member.pk)}>{t(dict, 'whiteboard.keyTrust')}</button>
              {/if}
            </div>
          </li>
        {:else}
          <li class="empty wb-chat__empty">{t(dict, 'whiteboard.noPeopleYet')}</li>
        {/each}
      </ul>
      <p class="hint">{t(dict, 'whiteboard.safetyNumberHint')}</p>
    </div>
  </section>
{/if}

<style>
  .wb-chat {
    position: absolute;
    top: 3.75rem;
    right: 0.5rem;
    width: min(18rem, calc(100% - 1rem));
    max-height: min(20rem, calc(100% - 8.5rem));
    display: flex;
    flex-direction: column;
    z-index: 4;
    overflow: hidden;
  }
  .wb-chat__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.25rem 0.25rem 0.25rem 0.75rem;
    border-bottom: 1px solid var(--line-soft);
  }
  .wb-chat__title {
    font-size: 0.875rem;
    font-weight: 600;
    color: var(--text);
  }
  .wb-chat__list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.75rem;
  }
  .wb-chat__empty {
    margin: auto 0;
    padding: 0;
  }
  .wb-chat.wb-people {
    top: auto;
    right: auto;
    left: 0.5rem;
    bottom: 0.5rem;
    max-height: calc(100% - 1rem);
  }
  .wb-member {
    display: flex;
    align-items: flex-start;
    gap: 0.5rem;
    font-size: 0.8125rem;
    color: var(--text);
  }
  .wb-member--warn {
    padding: 0.5rem;
    border-radius: 8px;
    background: var(--warn-weak);
  }
  .wb-member > div { display: grid; gap: 0.25rem; }
  .wb-member__name {
    font-weight: 600;
    word-break: break-word;
  }
  .wb-member__line {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.375rem;
  }
  .wb-member__emoji {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 0.2rem;
    font-size: 1.1rem;
    line-height: 1.3;
    letter-spacing: 0.04em;
    color: var(--text);
  }
  .wb-member__safety {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }
  .wb-member .btn-secondary { justify-self: start; }
  .wb-people__list {
    display: grid;
    gap: 0.5rem;
  }
  .wb-avatar {
    width: 24px;
    height: 24px;
    box-sizing: border-box;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    overflow: hidden;
    background-color: var(--surface-2);
    border: 2px solid var(--surface);
  }
  @media (forced-colors: active) {
    .wb-avatar { forced-color-adjust: none; }
  }
</style>
