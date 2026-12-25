<script lang="ts">
  import { onMount } from 'svelte';
  import { formatDistance, formatMoment } from '../../lib/when';
  import Odometer from './Odometer.svelte';

  interface Props {
    at: number;
    locale: string;
    dict?: Record<string, string>;
    /** Adds how far away it is and keeps that up to date. */
    distance?: boolean;
  }

  let { at, locale, distance = false }: Props = $props();

  // The server knows neither the reader's time zone nor their clock, so nothing is written before the page runs.
  let now = $state(0);
  const valid = $derived(Number.isFinite(at));
  const near = $derived(Math.abs(at - now) < 120_000);

  onMount(() => { now = Date.now(); });

  $effect(() => {
    if (!distance) return;
    const timer = setInterval(() => { if (!document.hidden) now = Date.now(); }, near ? 1000 : 15_000);
    return () => clearInterval(timer);
  });
</script>

{#if now && valid}<time class="font-mono tabular-nums" datetime={new Date(at).toISOString()}><Odometer text={distance ? `${formatMoment(at, locale, now)}, ${formatDistance(at, locale, now)}` : formatMoment(at, locale, now)} /></time>{/if}
