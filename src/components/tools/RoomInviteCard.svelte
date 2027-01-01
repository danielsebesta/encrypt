<script lang="ts">
  import { t } from '../../lib/t';
  import Icon from '../Icon.svelte';
  import HandOff from '../share/HandOff.svelte';
  import { withRoomKey } from '../../lib/roomLinkKey';
  import { inviteIntro, type InviteKind } from '../../lib/inviteText';

  export let dict: Record<string, string>;
  export let title = '';
  export let url = '';
  export let password = '';
  export let separate = false;
  export let onDismiss: (() => void) | null = null;
  export let appMode = false;
  export let startQr = false;
  /** Set while the room is locked: nobody could use the link, so unlocking comes first. */
  export let onUnlock: (() => void) | null = null;
  export let kind: InviteKind = 'chat';
  /** Called each time the link has really been copied, with the password in it or without. */
  export let oncopied: (() => void) | undefined = undefined;
</script>

<div class="invite-card" class:invite-card--app={appMode}>
  {#if title || onDismiss}
    <div class="invite-card__head">
      <h2 class="invite-card__title">{title}</h2>
      {#if onDismiss}
        <button type="button" class={appMode ? 'app-icon-btn' : 'btn-ghost btn-sm btn-icon'} on:click={() => onDismiss?.()} aria-label={t(dict, 'chat.inviteCard.dismiss')} title={t(dict, 'chat.inviteCard.dismiss')}>
          <Icon name="x" />
        </button>
      {/if}
    </div>
  {/if}
  {#if onUnlock}
    <div class="handoff">
      <p class="status status--warn" role="status">{t(dict, kind === 'board' ? 'common.roomLock.inviteBoard' : 'common.roomLock.invite')}</p>
      <button type="button" class={appMode ? 'app-sheet-btn w-full' : 'btn btn-block'} on:click={() => onUnlock?.()}><Icon name="lock-open" />{t(dict, kind === 'board' ? 'common.roomLock.unlockBoard' : 'common.roomLock.unlock')}</button>
    </div>
  {:else}
    <HandOff
      {dict}
      {appMode}
      {password}
      bind:separate
      id="invite-link"
      one={url && password ? withRoomKey(url, password) : url}
      plain={url}
      copyLabel={t(dict, 'chat.inviteCard.copyInvite')}
      {startQr}
      note={t(dict, !password ? 'chat.inviteNoPassword' : kind === 'board' ? 'common.invite.anyoneBoard' : 'common.invite.anyone')}
      intro={(passwordFollows) => inviteIntro(dict, kind, passwordFollows)}
      {oncopied}
    />
  {/if}
</div>

<style>
  .invite-card {
    min-width: 0;
    padding: 0 0 1.25rem;
    text-align: left;
  }
  .invite-card__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    margin-bottom: 0.75rem;
  }
  .invite-card__title {
    min-width: 0;
    font-size: 1rem;
    font-weight: 600;
    color: var(--text);
    word-break: break-word;
  }
</style>
