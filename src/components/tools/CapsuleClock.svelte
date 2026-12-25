<script lang="ts">
  import Odometer from '../ui/Odometer.svelte';
  import { t } from '../../lib/t';
  import { clockParts, waitingMood } from './capsuleClock';

  /** What whoever opens the link sees until the time comes, or `null` while there is no such time. Never a live region: it would speak every second. */
  let { seconds, dict, locale }: { seconds: number | null; dict: Record<string, string>; locale: string } = $props();

  const parts = $derived(clockParts(seconds ?? 0, locale));
  const mood = $derived(seconds === null ? null : waitingMood(seconds));
</script>

<div class="capsule-clock" class:capsule-clock--soon={seconds !== null && seconds <= 10} class:capsule-clock--none={seconds === null}>
  {#key mood}<p class="capsule-clock__mood swap-in">{mood ? t(dict, `tools.timeCapsule.mood.${mood}`) : ''}</p>{/key}
  <div class="capsule-clock__row" role="timer" aria-label={t(dict, 'tools.timeCapsule.timeLeft')}>
    {#each parts as part (part.unit)}
      <div class="capsule-clock__cell"><span class="capsule-clock__digits"><Odometer text={part.digits} /></span> <span class="capsule-clock__unit">{part.word}</span></div>
    {/each}
  </div>
</div>
