<script lang="ts">
  import { onDestroy, untrack, type Snippet } from 'svelte';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import { playFrames, sealFrame } from '../../lib/scramble';

  interface Props {
    from: string;
    to: string;
    /** Turns true when it really happened. Until then `from` stays on screen. */
    run: boolean;
    /** The wave runs from right to left: a link opening into words. */
    reverse?: boolean;
    ondone?: () => void;
    /** What holds the result, when it is not plain text (a read-only field, a link). */
    children?: Snippet;
  }

  let { from, to, run, reverse = false, ondone, children }: Props = $props();

  const SETTLE_MS = 280;
  const CHARS = 64;
  const line = (text: string) => Array.from(text.trim().split('\n')[0]).slice(0, CHARS).join('');

  let veil = $state<string | null>(null);
  let settled = $state(untrack(() => run && prefersReducedMotion()));
  let started = false;
  let told = false;
  let cancel = () => {};
  let fallback: ReturnType<typeof setTimeout> | undefined;

  function finish() {
    cancel();
    clearTimeout(fallback);
    veil = null;
    settled = true;
    if (told) return;
    told = true;
    ondone?.();
  }

  function play() {
    if (prefersReducedMotion() || document.hidden) return finish();
    const start = line(from);
    const end = line(to);
    cancel = playFrames(SETTLE_MS, (p) => { veil = reverse ? sealFrame(end, start, 1 - p) : sealFrame(start, end, p); }, finish);
    // A tab that goes to the background stops drawing, but the text must still arrive.
    fallback = setTimeout(finish, SETTLE_MS * 3);
  }

  $effect.pre(() => {
    if (!run) {
      cancel();
      clearTimeout(fallback);
      veil = null;
      started = settled = told = false;
    } else if (!started) {
      started = true;
      untrack(play);
    }
  });

  onDestroy(() => { cancel(); clearTimeout(fallback); });
</script>

{#if children && (settled || veil !== null)}
  <span class="settle"><span class:settle__text--veiled={veil !== null}>{@render children()}</span>{#if veil !== null}<span class="settle__veil" aria-hidden="true">{veil}</span>{/if}</span>
{:else}
  <span class="settle"><span class:settle__text--veiled={veil !== null}>{settled || veil !== null ? to : from}</span>{#if veil !== null}<span class="settle__veil" aria-hidden="true">{veil}</span>{/if}</span>
{/if}
