<script lang="ts">
  import { onDestroy, type Snippet } from 'svelte';
  import Icon from '../Icon.svelte';
  import type { IconName } from '../../lib/iconManifest';
  import { t } from '../../lib/t';

  interface Props {
    dict: Record<string, string>;
    /** The message, or the name of the file. It is what comes out. */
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

  /** The page the recipient will get, in small. It looks as the options make it look, and plays what will happen on it. */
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
  const marks = $derived<IconName[]>([later && look !== 'asking' ? 'clock' : 'lock', ...(contacts ? ['users' as const] : []), ...(once ? ['flame' as const] : [])]);

  let at = $state(-1);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const step = $derived(steps[at]);
  const look = $derived(step?.look ?? 'shut');
  const words = $derived(sample.trim().slice(0, 90));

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

<div class="demo">
  <div class="demo__page" aria-hidden="true">
    {#if look === 'open'}
      <span class="demo__inside swap-in">{#if filed}<Icon name="file" class="mr-1 inline align-text-bottom text-accent" />{/if}{words || '…'}</span>
    {:else if look === 'gone'}
      <span class="demo__gone swap-in"><Icon name="flame" size={20} /></span>
    {:else}
      <span class="demo__marks">{#each marks as icon (icon)}<Icon name={icon} class="swap-in" />{/each}</span>
      {#if apart && !contacts}
        <span class="demo__code">{#if look === 'asking'}{#each DOTS as dot (dot)}<span class="demo__dot" style:--n={dot}></span>{/each}{/if}</span>
      {:else}
        <span class="demo__line"></span>
      {/if}
      {#if later && look !== 'asking'}<span class="demo__go demo__go--waits">{later}</span>{:else}<span class="demo__go">{t(dict, 'tools.shareForm.demo.open')}</span>{/if}
    {/if}
  </div>
  <div class="demo__words">
    <div class="demo__says" class:demo__says--away={step}>{@render children()}</div>
    {#if step}{#key at}<p class="demo__step swap-in" aria-hidden="true">{step.text}</p>{/key}{/if}
  </div>
  <button type="button" class="btn-link demo__play" onclick={play}><Icon name="play" />{t(dict, 'tools.shareForm.demo.play')}</button>
</div>
