<script lang="ts">
  import type { Snippet } from 'svelte';
  import { pageLocale } from '../../lib/plural';
  import { t } from '../../lib/t';
  import { formatBytes } from '../../lib/transferProgress';

  interface Props {
    dict: Record<string, string>;
    /** The name of the file, or how many of them. Empty for a message. */
    name?: string;
    size: number;
    state: 'sealed' | 'opened';
    /** When it happened, in milliseconds. */
    at: number;
    locale?: string;
    /** The picture at the start of the row. */
    lead: Snippet;
    /** The one action of the row. */
    action?: Snippet;
  }

  let { dict, name = '', size, state: stage, at, locale = pageLocale(), lead, action }: Props = $props();

  const TAIL = 10;
  // The end of a long name holds the extension, so the middle gives way.
  const letters = $derived(Array.from(name));
  const cut = $derived.by(() => {
    if (letters.length <= TAIL * 2) return letters.length;
    const at = letters.length - TAIL;
    return letters[at] === ' ' ? at + 1 : at;
  });
  const time = $derived(new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(at));
  const facts = $derived([t(dict, `common.receipt.${stage}`).replace('{time}', time), formatBytes(size, locale), 'AES-256-GCM']);
</script>

<div class="share-receipt" class:share-receipt--action={!!action}>
  {@render lead()}
  <div class="share-receipt__text">
    <h2 class="share-receipt__name" title={name || undefined}>
      {#if cut < letters.length}
        <span class="sr-only">{name}</span><span class="overflow-hidden text-ellipsis whitespace-pre" aria-hidden="true">{letters.slice(0, cut).join('')}</span><span class="shrink-0" aria-hidden="true">{letters.slice(cut).join('')}</span>
      {:else}
        <span class="truncate">{name || t(dict, 'common.receipt.message')}</span>
      {/if}
    </h2>
    <p class="share-receipt__line">{#each facts as fact (fact)}<span>{fact}</span>{/each}</p>
  </div>
  {#if action}<div class="share-receipt__action">{@render action()}</div>{/if}
</div>
