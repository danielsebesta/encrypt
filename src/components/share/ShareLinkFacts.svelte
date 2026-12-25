<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from '../../lib/t';
  import { formatMoment } from '../../lib/when';
  import Icon from '../Icon.svelte';
  import type { IconName } from '../../lib/iconManifest';

  interface Props {
    dict: Record<string, string>;
    locale?: string;
    /** Seconds. */
    expires?: number;
    burn?: boolean;
    /** Milliseconds. */
    unlock?: number;
    /** Also says what is true when nothing limits the link: stored nowhere, opens any number of times. */
    always?: boolean;
    /** One line of words with dots between them, for a row that already has an icon. */
    inline?: boolean;
  }

  let { dict, locale = 'en', expires, burn = false, unlock, always = false, inline = false }: Props = $props();

  let now = $state(Date.now());
  onMount(() => {
    const timer = setInterval(() => { now = Date.now(); }, 15_000);
    return () => clearInterval(timer);
  });

  const expired = $derived(expires !== undefined && expires * 1000 <= now);
  const locked = $derived(unlock !== undefined && unlock > now);
  const say = (key: string, at?: number) => t(dict, key).replace('{time}', at === undefined ? '' : formatMoment(at, locale, now, 'short'));

  type Fact = { icon: IconName; text: string; tone?: 'warn' };
  const facts = $derived.by(() => {
    const list: Fact[] = [];
    if (locked) list.push({ icon: 'lock', text: say('shareLink.fact.locked', unlock) });
    if (expires !== undefined) list.push({ icon: 'clock', text: say('shareLink.fact.until', expires * 1000) });
    else if (always) list.push({ icon: 'database-x', text: say('shareLink.fact.nowhere') });
    if (burn) list.push({ icon: 'flame', text: say('shareLink.fact.once'), tone: 'warn' });
    else if (always) list.push({ icon: 'infinity', text: say('shareLink.fact.often') });
    return list;
  });
</script>

{#if expired}
  <p class="status status--error">{say('shareLink.expired', expires! * 1000)}</p>
{:else if facts.length && inline}
  <span class="facts facts--inline">{#each facts as fact (fact.icon)}<span>{fact.text}</span>{/each}</span>
{:else if facts.length}
  <ul class="facts">
    {#each facts as fact (fact.icon)}<li class={fact.tone ? 'facts__item--warn' : undefined}><Icon name={fact.icon} />{fact.text}</li>{/each}
  </ul>
{/if}
