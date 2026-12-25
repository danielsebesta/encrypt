<script lang="ts">
  import { t } from '../../../lib/t';
  import { ring } from '../../../lib/motion';
  import Icon from '../../Icon.svelte';
  import MorphIcon from '../../ui/MorphIcon.svelte';

  interface Props {
    dict: Record<string, string>;
    /** Someone else is in the room and has been told about the call. */
    others: boolean;
    /** Someone was in this call and has gone. */
    left: boolean;
    invited: boolean;
    seat?: boolean;
    oninvite: () => void;
    onend: () => void;
  }

  let { dict, others, left, invited, seat = false, oninvite, onend }: Props = $props();

  const words = $derived(
    left ? { title: t(dict, 'chat.callEveryoneLeft'), hint: t(dict, 'chat.callEveryoneLeftHint') }
      : others ? { title: t(dict, 'chat.callWaiting'), hint: t(dict, 'chat.callWaitingHint') }
      : { title: t(dict, 'chat.callNobody'), hint: t(dict, 'chat.callNobodyHint') },
  );
</script>

{#if seat}
  <div class="seat" aria-hidden="true">
    <span class="seat__chair" class:seat__chair--sent={invited}>
      <svg viewBox="0 0 48 48"><circle cx="24" cy="24" r="23" pathLength="96" /></svg>
      {#if others && !left}<span class="seat__phone" {@attach (node) => ring(node)}><Icon name="phone" size={20} /></span>{/if}
    </span>
  </div>
{:else}
  <div class="waiting" role="status">
    {#key words.title}
      <div class="swap-in">
        <p class="waiting__title">{words.title}</p>
        <p class="waiting__sub">{words.hint}</p>
      </div>
    {/key}
    {#if left}
      <button type="button" class="btn-secondary btn-sm" onclick={onend}>{t(dict, 'chat.callHangUp')}</button>
    {:else}
      <button type="button" class="btn-secondary btn-sm" onclick={oninvite}><MorphIcon done={invited} name="link" />{t(dict, invited ? 'chat.inviteCard.copiedInvite' : 'chat.callCopyLink')}</button>
    {/if}
  </div>
{/if}

<style>
  .seat { width: var(--seat); }
  .seat__chair {
    position: relative;
    display: grid;
    place-items: center;
    width: var(--seat);
    height: var(--seat);
    color: var(--call-muted);
  }
  .seat__chair svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
  .seat__chair circle {
    fill: none;
    stroke: var(--control-line);
    stroke-width: 1;
    stroke-dasharray: 4 4;
    transition: stroke-dasharray var(--duration-spring) var(--ease-out), stroke var(--duration-spring) var(--ease-out);
  }
  .seat__chair--sent circle {
    stroke: var(--accent);
    stroke-dasharray: 8 0;
  }
  .seat__phone { display: grid; }
  .waiting {
    display: grid;
    justify-items: center;
    gap: 0.75rem;
    padding: 1rem 0.75rem;
    text-align: center;
  }
  .waiting__title {
    margin: 0;
    font-size: 1.125rem;
    line-height: 1.75rem;
    font-weight: 600;
    color: var(--call-text);
  }
  .waiting__sub {
    margin: 0;
    font-size: 0.875rem;
    line-height: 1.25rem;
    color: var(--call-muted);
    text-wrap: balance;
  }
</style>
