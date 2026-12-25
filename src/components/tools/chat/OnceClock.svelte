<script lang="ts">
  import { onDestroy } from 'svelte';
  import Odometer from '../../ui/Odometer.svelte';
  import { t } from '../../../lib/t';

  /** What is left of an opened view-once message. Counts from the moment it is drawn. */
  let { dict, seconds }: { dict: Record<string, string>; seconds: number } = $props();

  const until = Date.now() + seconds * 1000;
  let left = $state(Math.ceil(seconds));
  const timer = setInterval(() => { left = Math.max(0, Math.ceil((until - Date.now()) / 1000)); }, 200);
  onDestroy(() => clearInterval(timer));
  const words = $derived(t(dict, 'chat.onceLeft').split('{n}'));
</script>

<p class="once-clock" aria-live="off">{words[0]}<span class="once-clock__n"><Odometer text={String(left)} /></span>{words[1] ?? ''}</p>
<span class="once-clock__line" style="animation-duration: {seconds}s" aria-hidden="true"></span>

<style>
  .once-clock {
    margin: 0.375rem 0 0;
    font-size: 0.75rem;
    line-height: 1rem;
    color: var(--muted);
  }
  .once-clock__n { font-family: var(--font-mono); font-weight: 500; }
  .once-clock__line {
    position: absolute;
    inset: auto 0.375rem 0;
    height: 2px;
    background: var(--accent);
    transform-origin: left;
    animation: once-drain linear forwards;
  }
  @keyframes once-drain { to { transform: scaleX(0); } }
  @media (prefers-reduced-motion: reduce) {
    .once-clock__line { display: none; }
  }
</style>
