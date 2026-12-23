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
  export let onDismiss: (() => void) | null = null;
  export let appMode = false;
  export let plain = false;
  export let kind: InviteKind = 'chat';
</script>

<div class="invite-card" class:panel={!appMode && !plain} class:invite-card--plain={plain} class:invite-card--app={appMode}>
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
  <HandOff
    {dict}
    {appMode}
    {password}
    id="invite-link"
    one={url && password ? withRoomKey(url, password) : url}
    plain={url}
    copyLabel={t(dict, 'chat.inviteCard.copyInvite')}
    note={t(dict, password ? 'chat.inviteCard.oneLink' : 'chat.inviteNoPassword')}
    intro={(passwordFollows) => inviteIntro(dict, kind, passwordFollows)}
  />
</div>

<style>
  .invite-card {
    min-width: 0;
    padding: 0.75rem;
    text-align: left;
  }
  .invite-card--plain {
    padding: 0 0 1.25rem;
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
