<script lang="ts">
  import { onDestroy, type Snippet } from 'svelte';
  import Icon from '../Icon.svelte';
  import type { IconName } from '../../lib/iconManifest';
  import { t } from '../../lib/t';

  interface Props {
    dict: Record<string, string>;
    /** The first words of the message or the name of the file. They stand on the paper that comes out. */
    sample?: string;
    filed?: boolean;
    /** When it opens, in words. Empty when it opens at once. */
    later?: string;
    apart?: boolean;
    contacts?: boolean;
    once?: boolean;
    /** What is true about the share while nothing is being shown. */
    children: Snippet;
  }

  /** A small envelope that plays what the recipient will go through with the options that are on. */
  let { dict, sample = '', filed = false, later = '', apart = false, contacts = false, once = false, children }: Props = $props();

  type Look = 'shut' | 'waiting' | 'asking' | 'open' | 'gone';
  const STEP_MS = 1500;
  const DOTS = [0, 1, 2, 3];

  const steps = $derived.by(() => {
    const say = (key: string) => t(dict, `tools.shareForm.demo.${key}`);
    const list: { look: Look; text: string }[] = [{ look: 'shut', text: say('arrives') }];
    if (later) list.push({ look: 'waiting', text: say('wait').replace('{time}', later) });
    if (contacts) list.push({ look: 'asking', text: say('contacts') });
    else if (apart) list.push({ look: 'asking', text: say('password') });
    list.push({ look: 'open', text: say('opens') });
    if (once) list.push({ look: 'gone', text: say('gone') });
    return list;
  });
  const stamps = $derived(([[later, 'clock'], [apart, 'key'], [contacts, 'users'], [once, 'flame']] as [unknown, IconName][]).filter(([on]) => on).map(([, icon]) => icon));

  let at = $state(-1);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const step = $derived(steps[at]);
  const look = $derived(step?.look ?? 'shut');
  const words = $derived(sample.trim().split('\n')[0].slice(0, 24));

  function next() {
    at = at + 1 < steps.length ? at + 1 : -1;
    clearTimeout(timer);
    if (at >= 0) timer = setTimeout(next, STEP_MS);
  }

  export function play() {
    at = -1;
    if (!document.hidden) next();
  }

  export function stop() {
    clearTimeout(timer);
    at = -1;
  }

  onDestroy(() => clearTimeout(timer));
</script>

<div class="demo demo--{look}">
  <div class="demo__art" aria-hidden="true">
    <span class="demo__back"></span>
    <span class="demo__flap"></span>
    <span class="demo__paper">
      {#if filed}<Icon name="file" />{/if}
      {#if words}<span class="demo__ink">{words}</span>{:else}<span class="demo__lines"></span>{/if}
    </span>
    <span class="demo__front"></span>
    <span class="demo__foot">
      {#each stamps as icon (icon)}<Icon name={icon} class="swap-in" />{/each}
    </span>
    {#if look === 'asking' && !contacts}
      <span class="demo__code">{#each DOTS as dot (dot)}<span class="demo__dot" style:--n={dot}></span>{/each}</span>
    {/if}
    <span class="demo__seal"><Icon name={look === 'waiting' ? 'clock' : 'lock'} /></span>
  </div>
  <div class="demo__words">
    <div class="demo__says" class:demo__says--away={step}>{@render children()}</div>
    {#if step}{#key at}<p class="demo__step swap-in" aria-hidden="true">{step.text}</p>{/key}{/if}
  </div>
  <button type="button" class="btn-link demo__play" onclick={play}><Icon name="play" />{t(dict, 'tools.shareForm.demo.play')}</button>
</div>
