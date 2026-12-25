<script lang="ts">
  import Odometer from '../../ui/Odometer.svelte';
  import { formatDuration } from '../../../lib/chatRoomSettings';
  import { timeLeft } from '../../../lib/chatThread';
  import { t } from '../../../lib/t';

  let { dict, locale, remaining, ttl }: { dict: Record<string, string>; locale: string; remaining: number; ttl: number } = $props();

  const LAST_SECONDS = 5;
  const RING = 2 * Math.PI * 10.5;
  const left = $derived(timeLeft(remaining));
  const share = $derived(Math.min(1, (left.running ? remaining : left.seconds) / ttl));
  const words = $derived(t(dict, 'chat.timerLeft').replace('{time}', formatDuration(left.seconds, locale)));
</script>

<div class="chat-timer" class:chat-timer--last={left.seconds <= LAST_SECONDS} class:chat-timer--running={left.running} role="img" aria-live="off" aria-label={words} title={words}>
  <svg class="chat-timer__ring" viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="10.5" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.2" />
    <circle class="chat-timer__left" cx="12" cy="12" r="10.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray={RING} stroke-dashoffset={RING * (1 - share)} transform="rotate(-90 12 12)" />
  </svg>
  <span class="chat-timer__num" aria-hidden="true">{#if left.running}<Odometer text={left.label} />{:else}{left.label}{/if}</span>
</div>

<style>
  .chat-timer {
    position: relative;
    display: grid;
    flex: none;
    place-items: center;
    width: 2rem;
    height: 2rem;
  }
  .chat-timer__ring {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    color: var(--accent);
    transition: color var(--duration-base) var(--ease-out);
  }
  .chat-timer--running .chat-timer__left { transition: stroke-dashoffset var(--duration-base) linear; }
  .chat-timer__num {
    position: relative;
    font-family: var(--font-mono);
    font-size: 0.75rem;
    font-weight: 500;
    line-height: 1rem;
    color: var(--muted);
  }
  .chat-timer--last .chat-timer__ring,
  .chat-timer--last .chat-timer__num { color: var(--warn); }
</style>
