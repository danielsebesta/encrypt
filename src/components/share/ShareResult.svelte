<script lang="ts">
  import CopyButton from '../CopyButton.svelte';
  import Icon from '../Icon.svelte';
  import Disclosure from '../ui/Disclosure.svelte';
  import HandOff from './HandOff.svelte';
  import ShareLinkFacts from './ShareLinkFacts.svelte';
  import { t } from '../../lib/t';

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
    facts: { expires?: number; burn: boolean; unlock?: number; stored: boolean; deadMan: boolean };
    drop: { url: string; name: string };
    shorten: { available: boolean; busy: boolean; failed: boolean };
    onshorten: () => void;
    /** Back to an empty form. */
    onreset: () => void;
  }

  let { dict, locale, appMode = false, urls, password, recipients, separate = $bindable(), sealFrom, facts, drop, shorten, onshorten }: Props = $props();
</script>

<div class="stack">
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
    note={recipients.length ? `${t(dict, 'tools.shareForm.settled.contacts').replace('{names}', recipients.join(', '))} ${t(dict, 'tools.shareForm.result.recipientsNote')}` : ''}
  />
  <ShareLinkFacts {dict} {locale} expires={facts.expires} burn={facts.burn} unlock={facts.unlock} />
  {#if facts.deadMan && facts.unlock}
    <p class="status status--warn">{t(dict, 'tools.shareForm.options.deadManResult').replace('{time}', new Date(facts.unlock).toLocaleString(locale))}</p>
  {/if}
  <Disclosure title={t(dict, 'tools.shareForm.result.moreTitle')}>
    {#if urls.short}
      <div class="field">
        <div class="output-head">
          <label class="label" for="share-result-full">{t(dict, 'tools.shareForm.fullLink')}</label>
          <CopyButton text={urls.full} label={t(dict, 'common.copy')} copiedLabel={t(dict, 'common.copied')} errorLabel={t(dict, 'common.uploadChallenge.retry')} />
        </div>
        <input id="share-result-full" class="input input--mono" type="text" readonly value={urls.full} />
        {#if !facts.stored}<p class="hint">{t(dict, 'tools.shareForm.shortenStoresHint')}</p>{/if}
      </div>
    {/if}
    {#if facts.stored}
      <p class="hint">{t(dict, 'tools.shareForm.result.storageNote')}</p>
    {/if}
    {#if drop.url}
      <div class="field">
        <a href={drop.url} download={drop.name} class="btn-secondary justify-self-start" aria-describedby="share-drop-hint"><Icon name="download" />{t(dict, 'tools.shareForm.offlineDropDownload')}</a>
        <p id="share-drop-hint" class="hint">{t(dict, 'tools.shareForm.offlineDropHint')}</p>
      </div>
    {/if}
    {#if shorten.available && !urls.short && (shorten.failed || !facts.stored)}
      <div class="field">
        <button type="button" class="btn-secondary justify-self-start" aria-busy={shorten.busy} aria-describedby="share-shorten-status" onclick={onshorten}>{t(dict, 'tools.shareForm.shortenLink')}</button>
        <p id="share-shorten-status" class="hint" role="status">{shorten.busy ? '' : t(dict, shorten.failed ? 'tools.shareForm.shortenFailed' : 'tools.shareForm.shortenStoresHint')}</p>
      </div>
    {/if}
  </Disclosure>
</div>
