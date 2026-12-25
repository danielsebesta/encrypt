<script lang="ts">
  import ChatMembers from '../ChatMembers.svelte';
  import BoardDialog from './BoardDialog.svelte';
  import { aliasGradient, type Alias } from '../../../lib/alias';
  import { t } from '../../../lib/t';
  import type { BoardMember } from '../../../lib/whiteboardProtocol';

  interface Props {
    dict: Record<string, string>;
    appMode?: boolean;
    open: boolean;
    me: { name: string; alias: Alias; code: string };
    /** Copies: the board changes its members in place, and an entry that is the same object is not drawn again here. */
    members: BoardMember[];
    /** By public key, empty until they are worked out. */
    codes: Record<string, { code: string; safety: string }>;
    /** Public keys of the members who are on the board right now. */
    online: string[];
    /** Keys that were compared, and those found to differ, for as long as this page is open. */
    verified: Set<string>;
    differing: Set<string>;
    /** The member whose emoji are shown first. */
    focus: string;
    ontrust: (pk: string) => void;
    onverify: (pk: string, ok: boolean) => void;
    ondiffer: (pk: string, differs: boolean) => void;
    oninvite: () => void;
    onclose: () => void;
  }

  let { dict, appMode = false, open = $bindable(), me, members, codes, online, verified, differing, focus, ontrust, onverify, ondiffer, oninvite, onclose }: Props = $props();

  const alarming = (member: BoardMember) => differing.has(member.pk) || !member.trusted;
  const list = $derived(
    members
      .map((member) => ({ ...member, code: '', safety: '', ...codes[member.pk] }))
      .sort((a, b) => Number(alarming(b)) - Number(alarming(a))),
  );
  const here = $derived(new Set(online));
</script>

<BoardDialog bind:open {dict} {appMode} title={t(dict, 'whiteboard.people')} {onclose}>
  <div class="board-people" class:app-room-info={appMode}>
    <div class="person board-people__me">
      <span class="avatar" style="background: {aliasGradient(me.alias, me.name)}" aria-hidden="true"></span>
      <div class="person__text">
        <p class="person__name">{me.name} <span class="board-people__you">· {t(dict, 'whiteboard.you')}</span></p>
        {#if me.code}<p class="person__sub board-people__code"><span class="board-people__mark">{t(dict, 'chat.keyCode')}</span> <span class="board-people__emoji">{me.code}</span></p>{/if}
      </div>
    </div>
    <ChatMembers {dict} kind="board" {appMode} members={list} online={here} {verified} {differing} {focus} {ontrust} {onverify} {ondiffer} {oninvite} />
  </div>
</BoardDialog>

<style>
  .board-people {
    display: grid;
    gap: 1rem;
    padding-block-end: max(1.25rem, env(safe-area-inset-bottom));
  }
  .board-people.app-room-info {
    max-height: none;
    padding: 0;
    overflow: visible;
  }
  .board-people__me {
    container-type: inline-size;
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
  }
  .person__name,
  .person__sub { margin: 0; }
  .board-people__you {
    font-weight: 400;
    color: var(--muted);
  }
  .board-people__code {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    min-height: 1.25rem;
  }
  .board-people__emoji {
    font-size: 0.875rem;
    letter-spacing: 0.06em;
  }
  @container (max-width: 17rem) {
    .board-people__mark {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
  }
</style>
