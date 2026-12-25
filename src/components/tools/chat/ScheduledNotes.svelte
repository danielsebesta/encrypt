<script lang="ts">
  import { t } from '../../../lib/t';
  import { formatClock } from '../../../lib/voiceMessage';
  import { formatScheduleAt, type ScheduledDraft } from '../../../lib/chatSchedule';
  import Icon from '../../Icon.svelte';
  import Odometer from '../../ui/Odometer.svelte';

  /** Messages that leave on their own later, each with its clock time and with running seconds in the last minute. */
  let { dict, locale, drafts, now, onedit, oncancel }: {
    dict: Record<string, string>;
    locale: string;
    drafts: ScheduledDraft[];
    now: number;
    onedit: (draft: ScheduledDraft) => void;
    oncancel: (id: string) => void;
  } = $props();

  const parts = (key: string, slot: string) => t(dict, key).split(slot);
</script>

{#if drafts.length}
  <ul class="chat-schedule-list">
    {#each drafts as draft (draft.id)}
      {@const wait = draft.sendAt - now}
      {@const soon = wait < 60_000}
      {@const [before, after = ''] = soon ? parts('chat.scheduleIn', '{time}') : parts('chat.scheduleFor', '{when}')}
      <li class="chat-schedule-item">
        <Icon name="clock" />
        <span class="chat-schedule-item__body">
          <span class="chat-schedule-item__when">{before}<span class="chat-schedule-item__time">{#if soon}<Odometer text={formatClock(Math.max(0, Math.ceil(wait / 1000)))} />{:else}{formatScheduleAt(draft.sendAt, locale, now)}{/if}</span>{after}</span>
          <span class="chat-schedule-item__text">{draft.text}</span>
        </span>
        <button type="button" class="btn-ghost btn-sm chat-schedule-item__edit" aria-label={t(dict, 'chat.scheduleEdit')} onclick={() => onedit(draft)}><Icon name="pencil" /><span>{t(dict, 'chat.scheduleEdit')}</span></button>
        <button type="button" class="btn-ghost btn-sm btn-icon" onclick={() => oncancel(draft.id)} aria-label={t(dict, 'chat.scheduleCancel')} title={t(dict, 'chat.scheduleCancel')}><Icon name="x" /></button>
      </li>
    {/each}
  </ul>
{/if}

<style>
  .chat-schedule-list {
    display: grid;
    gap: 0.25rem;
    margin: 0;
    padding: 0.5rem var(--chat-pad) 0;
    list-style: none;
  }
  .chat-schedule-item {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
    padding: 0.25rem var(--note-end, 0.25rem) 0.25rem 0.75rem;
    border-radius: var(--radius-md);
    background: var(--surface-2);
  }
  .chat-schedule-item > :global(.icon) {
    flex: none;
    color: var(--muted);
  }
  .chat-schedule-item__edit :global(.icon) { display: none; }
  @media (max-width: 359px) {
    .chat-schedule-item__edit { padding-inline: 0.75rem; }
    .chat-schedule-item__edit :global(.icon) { display: block; }
    .chat-schedule-item__edit span { display: none; }
  }
  .chat-schedule-item__body {
    flex: 1;
    min-width: 0;
    display: grid;
  }
  .chat-schedule-item__when {
    font-size: 0.75rem;
    line-height: 1rem;
    white-space: nowrap;
    color: var(--muted);
  }
  .chat-schedule-item__time {
    font-family: var(--font-mono);
    color: var(--text);
  }
  .chat-schedule-item__text {
    font-size: 0.875rem;
    line-height: 1.25rem;
    color: var(--text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
