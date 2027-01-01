<script lang="ts">
  import { onMount } from 'svelte';
  import CopyButton from '../CopyButton.svelte';
  import Icon from '../Icon.svelte';
  import Disclosure from '../ui/Disclosure.svelte';
  import LockIcon from '../ui/LockIcon.svelte';
  import Odometer from '../ui/Odometer.svelte';
  import HandOff from './HandOff.svelte';
  import LinkCard from './LinkCard.svelte';
  import Receipt from './Receipt.svelte';
  import ShareLinkFacts from './ShareLinkFacts.svelte';
  import { t } from '../../lib/t';
  import { formatDistance, formatMoment } from '../../lib/when';

  interface Props {
    dict: Record<string, string>;
    locale: string;
    appMode?: boolean;
    /** `one` carries the password after `#`, `plain` asks for it, `full` is the long link behind a short one. */
    urls: { one: string; plain: string; short: string; full: string };
    password: string;
    /** Names of the contacts it was sealed for. With any, there is no password to hand over. */
    recipients: string[];
    separate: boolean;
    /** What was sealed: the message, or the name of the first file. */
    sealFrom: string;
    /** The file, or how many of them. Empty for a message. */
    name: string;
    /** Bytes before sealing. */
    size: number;
    facts: { expires?: number; burn: boolean; unlock?: number; stored: boolean };
    drop: { url: string; name: string };
    shorten: { available: boolean; busy: boolean; failed: boolean };
    onshorten: () => void;
    /** Back to an empty form. */
    onreset: () => void;
  }

  let { dict, locale, appMode = false, urls, password, recipients, separate = $bindable(), sealFrom, name, size, facts, drop, shorten, onshorten, onreset }: Props = $props();

  const DAY_MS = 86_400_000;
  const at = Date.now();
  let now = $state(at);
  let shut = $state(false);
  /** The link with the password in it has left the page. Nothing chosen later can take it back. */
  let handed = $state(false);
  let root = $state<HTMLElement>();

  const ends = $derived(facts.expires === undefined ? 0 : facts.expires * 1000);
  const people = $derived(new Intl.ListFormat(locale, { type: 'conjunction' }).format(recipients));
  const onlyNames = $derived(t(dict, 'tools.shareForm.result.onlyNames').replace('{names}', people));
  /** What to do with the link, then who can open it. */
  const says = $derived.by(() => {
    const say = (key: string) => t(dict, `tools.shareForm.result.${key}`);
    if (separate && password) return [say('sendApart'), say(handed ? 'earlier' : 'both')];
    return [
      facts.unlock ? say('sendNow').replace('{time}', formatMoment(facts.unlock, locale, at, 'short')) : say(facts.burn ? 'sendOnce' : 'send'),
      recipients.length ? say('names').replace('{names}', people) : say(facts.burn ? 'first' : 'anyone'),
    ];
  });
  const shortHint = $derived(t(dict, facts.unlock ? 'tools.shareForm.shortenLockedHint' : 'tools.shareForm.shortenStoresHint'));
  // Only a share that opens again, and that this browser can open, is worth a look.
  const canTry = $derived(!appMode && !facts.burn && !facts.unlock && !recipients.length && !!urls.full);

  onMount(() => {
    // The button that made the link is gone, and the focus went with it.
    if (document.activeElement === document.body) root?.querySelector<HTMLElement>('[data-handoff-copy]')?.focus({ preventScroll: true });
  });

  $effect(() => {
    if (!ends) return;
    const timer = setInterval(() => { if (!document.hidden) now = Date.now(); }, 1000);
    return () => clearInterval(timer);
  });
</script>

{#snippet lead()}
  <span class="icon-tile icon-tile--accent"><LockIcon locked={appMode ? shut : true} size={20} /></span>
{/snippet}

{#snippet receipt()}
  <Receipt {dict} {locale} {name} {size} {at} {lead} />
{/snippet}

{#snippet hand()}
  <HandOff
    {dict}
    {appMode}
    {sealFrom}
    id="share-result-link"
    one={urls.one}
    plain={urls.plain}
    password={recipients.length ? '' : password}
    bind:separate
    copyLabel={t(dict, 'tools.shareForm.result.copyLink')}
    note={appMode && recipients.length ? onlyNames : ''}
    onsealed={() => { shut = true; }}
    onhanded={() => { handed = true; }}
  />
{/snippet}

<div class="share-result" bind:this={root}>
  <p class="sr-only" role="status">{t(dict, 'tools.shareForm.result.readyTitle')}</p>
  {#if appMode}
    {@render receipt()}
    {@render hand()}
  {:else}
    <LinkCard closing>
      <div>
        <h2 class="link-card__title">{t(dict, 'tools.shareForm.result.readyTitle')}</h2>
        {#if name}<p class="link-card__text sealed__file">{name}</p>{/if}
        <p class="link-card__text">{#each says as sentence, i (i)}{#if i}{' '}{/if}<span class="inline-block">{sentence}</span>{/each}</p>
      </div>
      {@render hand()}
    </LinkCard>
  {/if}
  <div class="share-result__facts">
    {#if urls.short && !facts.stored}
      <p class="hint">{shortHint}</p>
    {/if}
    <ShareLinkFacts {dict} {locale} expires={ends > now ? undefined : facts.expires} burn={facts.burn} unlock={facts.unlock} always={!facts.stored && !urls.short} />
    {#if ends > now}
      <p class="facts"><span class="tabular-nums"><Icon name="trash" /><span><Odometer text={t(dict, 'tools.shareForm.result.timeLeft').replace('{time}', formatDistance(ends, locale, now))} />{' '}({formatMoment(ends, locale, now, 'short')})</span></span></p>
    {/if}
    {#if ends - at > DAY_MS * 1.5}
      <p class="hint">{t(dict, 'tools.shareForm.result.storageNote')}</p>
    {/if}
    {#if facts.unlock}
      <p class="hint">{t(dict, 'tools.shareForm.options.opensAlone')}</p>
    {/if}
  </div>
  <Disclosure title={t(dict, 'tools.shareForm.result.moreTitle')} bodyClass="share-result__more">
    {#if !appMode}
      {@render receipt()}
      {#if recipients.length}<p class="hint">{onlyNames}</p>{/if}
    {/if}
    {#if urls.short}
      <div class="field">
        <div class="output-head">
          <label class="label" for="share-result-full">{t(dict, 'tools.shareForm.fullLink')}</label>
          <CopyButton text={urls.full} label={t(dict, 'common.copy')} copiedLabel={t(dict, 'common.copied')} errorLabel={t(dict, 'common.uploadChallenge.retry')} />
        </div>
        <input id="share-result-full" class="input input--mono" type="text" readonly value={urls.full} onfocus={(e) => e.currentTarget.select()} />
      </div>
    {/if}
    {#if drop.url}
      <div class="field">
        <a href={drop.url} download={drop.name} class="btn-secondary justify-self-start" aria-describedby="share-drop-hint"><Icon name="download" />{t(dict, 'tools.shareForm.offlineDropDownload')}</a>
        <p id="share-drop-hint" class="hint">{t(dict, 'tools.shareForm.offlineDropHint')}</p>
      </div>
    {/if}
    {#if shorten.available && !urls.short && (shorten.failed || !facts.stored)}
      <div class="field">
        <button type="button" class="btn-secondary justify-self-start" aria-busy={shorten.busy} aria-describedby="share-shorten-status" onclick={onshorten}><Icon name="link" />{t(dict, 'tools.shareForm.shortenLink')}</button>
        <p id="share-shorten-status" class="hint" role="status">{shorten.busy ? '' : shorten.failed ? t(dict, 'tools.shareForm.shortenFailed') : shortHint}</p>
      </div>
    {/if}
  </Disclosure>
  <div class="share-result__next">
    <button type="button" class={appMode ? 'app-sheet-btn app-sheet-btn--tonal w-full' : 'btn-secondary'} onclick={onreset}><Icon name="plus" />{t(dict, 'tools.shareForm.encryptAnother')}</button>
    {#if canTry}
      <a class="btn-ghost" href={urls.full} target="_blank" rel="noopener noreferrer">{t(dict, 'tools.shareForm.result.tryIt')}<Icon name="arrow-up-right" /></a>
    {/if}
  </div>
</div>
