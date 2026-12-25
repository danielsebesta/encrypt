<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import { playFrames } from '../../lib/scramble';
  import { t } from '../../lib/t';
  import CopyButton from '../CopyButton.svelte';
  import { roving } from './roving';

  interface Props {
    /** Eight groups of five digits, separated by spaces. */
    value: string;
    dict: Record<string, string>;
    size?: 'lg' | 'sm';
    copy?: boolean;
    /** Every group is a button to tick off while the other person reads. */
    tick?: boolean;
    /** Called once all eight are ticked. A help, never the condition for saying that they match. */
    onconfirm?: () => void;
    /** The key has just been made: forty dots become its digits. */
    reveal?: boolean;
  }

  let { value, dict, size = 'lg', copy = false, tick = false, onconfirm, reveal = false }: Props = $props();

  const REVEAL_MS = 280;
  const groups = $derived(value.split(' ').filter(Boolean));
  let ticked = $state<Record<string, boolean>>({});
  let shown = $state(1);
  let cancel = () => {};

  onMount(() => {
    if (!reveal || prefersReducedMotion() || document.hidden) return;
    cancel = playFrames(REVEAL_MS, (p) => { shown = p; }, () => { shown = 1; });
  });
  onDestroy(() => cancel());

  const total = $derived(groups.length * 5);
  const digits = (group: string, index: number) =>
    shown >= 1 ? group : Array.from(group, (digit, i) => (index * 5 + i < shown * total ? digit : '·')).join('');

  function toggle(index: number) {
    const key = `${value}#${index}`;
    ticked[key] = !ticked[key];
    if (ticked[key] && groups.every((_, i) => ticked[`${value}#${i}`])) onconfirm?.();
  }
</script>

<div class="grid justify-items-start gap-2">
  {#if tick}
    <div class="fingerprint fingerprint--{size} fingerprint--tick" role="group" aria-label={t(dict, 'keys.fingerprint')} use:roving={{ columns: 4 }}>
      {#each groups as group, i (i)}<button type="button" class="tick" aria-pressed={!!ticked[`${value}#${i}`]} onclick={() => toggle(i)}>{group}</button>{/each}
    </div>
  {:else}
    <p class="sr-only">{t(dict, 'keys.fingerprint')}: {value}</p>
    <p class="fingerprint fingerprint--{size}" aria-hidden="true">{#each groups as group, i (i)}<span>{digits(group, i)}</span>{/each}</p>
  {/if}
  {#if copy}
    <CopyButton text={value} label={t(dict, 'common.copy')} copiedLabel={t(dict, 'common.copied')} />
  {/if}
</div>
