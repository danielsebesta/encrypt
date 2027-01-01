<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import CopyButton from '../CopyButton.svelte';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import Disclosure from '../ui/Disclosure.svelte';
  import Fingerprint from '../ui/Fingerprint.svelte';
  import MorphIcon from '../ui/MorphIcon.svelte';
  import Settle from '../ui/Settle.svelte';
  import { peek } from '../ui/peek';
  import ShareLinkFacts from './ShareLinkFacts.svelte';
  import { parseMarkdown, revealSpoilers } from '../../lib/chatMarkdown';
  import { copyText } from '../../lib/clipboard';
  import { identiconBackground } from '../../lib/identicon';
  import { cardToText, type Card } from '../../lib/identity';
  import type { Contact } from '../../lib/contacts';
  import type { IconName } from '../../lib/iconManifest';
  import { isSecretValue, splitLinks } from '../../lib/messageLinks';
  import { pixelReveal } from '../../lib/motion';
  import { pageLocale, plural } from '../../lib/plural';
  import { t } from '../../lib/t';
  import { formatBytes } from '../../lib/transferProgress';

  interface Props {
    dict: Record<string, string>;
    /** Who signed it: `null` for nobody, `undefined` when the share was opened with a password and there is nothing to say. */
    sender: { card: Card; print: string; contact: Contact | null; own: boolean } | null | undefined;
    /** The message, or with a file the text of its preview. */
    text: string;
    /** The ciphertext of the link, for the first line to turn out of. */
    sealed?: string;
    /** That this was the only time it opens. Stands where the way to save it is. */
    notice?: string;
    file: { name: string; url: string; size: number } | null;
    /** What the link said about itself; `null` for a file or picture opened without a link. */
    facts: { expires?: number; burn: boolean; unlock?: number } | null;
    preview: {
      type: 'none' | 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'code' | 'csv' | 'zip' | 'env';
      truncated: boolean;
      /** Escaped and coloured by the parent. Nothing else may be put here. */
      code: { html: string; language: string };
      rows: string[][];
      /** The text of the table as it came, for Copy. */
      raw?: string;
      zip: { files: number; tree: { label: string; depth: number; isDir: boolean; size: number }[] };
    };
    env: { key: string; value: string; visible: boolean; isComment: boolean }[];
    ondownload: () => void;
    /** Forgets this share and goes back to the choice of link, file and picture. */
    onanother: () => void;
  }

  let { dict, sender, text, sealed = '', notice = '', file, facts, preview, env = $bindable(), ondownload, onanother }: Props = $props();

  const SAVED_MS = 1500;
  const NAME_TAIL = 9;
  const SHORT_CHARS = 280;
  const LONG_CHARS = 600;
  const LONG_LINES = 12;
  const DOUBLE_PRESS_MS = 500;
  const ICONS: Partial<Record<Props['preview']['type'], IconName>> = { image: 'image', video: 'video', audio: 'audio-lines', zip: 'folder', env: 'file-lock', text: 'file-text', code: 'code' };

  const locale = pageLocale();
  const message = $derived(file ? '' : text);
  // The parent passes a new object with every change of its own; only another share may move the focus.
  const subject = $derived(file ? `${file.name}/${file.url}` : message);
  const firstEnd = $derived(message.includes('\n') ? message.indexOf('\n') : message.length);
  const first = $derived(message.slice(0, firstEnd));
  const short = $derived(message.length <= SHORT_CHARS);
  // What does not fit the screen has the way to save it above, where it can be seen.
  const long = $derived(!!file || message.length > LONG_CHARS || message.split('\n').length > LONG_LINES);
  const time = $derived(new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(at));
  const markdown = $derived(!!file && preview.type === 'text' && /\.(?:md|markdown)$/i.test(file.name));
  const kind = $derived(file && /\.\w+$/.test(file.name) ? file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase() : 'txt');
  const secrets = $derived(env.filter((entry) => !entry.isComment));
  const allShown = $derived(secrets.length > 0 && secrets.every((entry) => entry.visible));
  const unpacked = $derived(preview.zip.tree.reduce((sum, node) => sum + (node.isDir ? 0 : node.size), 0));

  let head = $state<HTMLElement>();
  let at = $state(0);
  let started = $state(false);
  let peeked = $state(-1);
  let copiedRow = $state(-1);
  let picture = $state('');
  let pictureOpen = $state(false);
  let codeEl = $state<HTMLElement>();
  let code = $state('');
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let savedTimer: ReturnType<typeof setTimeout> | undefined;

  $effect(() => {
    if (!subject) return;
    at = Date.now();
    started = pictureOpen = false;
    peeked = -1;
    picture = '';
    void tick().then(() => head?.focus({ preventScroll: true }));
  });

  $effect(() => {
    void preview.code.html;
    code = codeEl?.textContent ?? '';
  });

  onDestroy(() => { clearTimeout(savedTimer); clearTimeout(copyTimer); });

  /** The second half of a double click on Open lands here, and a message that opens once would be gone. */
  const meant = () => Date.now() - at > DOUBLE_PRESS_MS;

  function download() {
    ondownload();
    started = true;
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => { started = false; }, SAVED_MS);
  }

  async function copyValue(index: number, value: string) {
    if (!(await copyText(value))) return;
    clearTimeout(copyTimer);
    copiedRow = index;
    copyTimer = setTimeout(() => { copiedRow = -1; }, SAVED_MS);
  }

  const show = (visible: (index: number, now: boolean) => boolean) => { env = env.map((entry, i) => ({ ...entry, visible: visible(i, entry.visible) })); };

  function loadMedia(node: HTMLMediaElement, src: string) {
    node.src = src;
    node.load();
    return {
      update(newSrc: string) {
        node.src = newSrc;
        node.load();
      }
    };
  }
</script>

{#snippet actions()}
  {#if notice}<p class="status status--warn"><Icon name="flame" /><span>{notice}</span></p>{/if}
  {#if !file}
    <CopyButton {text} variant="primary" block label={t(dict, 'common.copy')} copiedLabel={t(dict, 'common.copied')} />
  {:else if file.url}
    <button type="button" class="btn btn-block" onclick={download}>
      <MorphIcon done={started} name="download" />
      {#key started}<span class:swap-in={started}>{t(dict, started ? 'tools.decryptForm.downloadStarted' : 'tools.decryptForm.download')}</span>{/key}
    </button>
  {/if}
{/snippet}

{#snippet words(value: string)}{#each splitLinks(value) as part}{#if part.href}<a class="link" href={part.href} target="_blank" rel="noopener noreferrer">{part.text}</a>{:else}{part.text}{/if}{/each}{/snippet}

{#snippet firstLine()}{@render words(first)}{/snippet}

{#snippet copyAll(value: string)}
  {#if value && !preview.truncated}<CopyButton text={value} label={t(dict, 'common.copy')} copiedLabel={t(dict, 'common.copied')} />{/if}
{/snippet}

{#if text || file}
  <div class="opened">
    {#if sender}
      {@const known = sender.own || !!sender.contact?.verified}
      {@const name = sender.contact?.name ?? sender.card.name}
      <div class="opened__sender">
        <div class="opened__person">
          {#if sender.own || sender.contact}
            <span class="avatar" style="--avatar-size: 2.5rem; background: {identiconBackground(name)}" aria-hidden="true"></span>
          {:else}
            <span class="icon-tile"><Icon name="user-x" size={20} /></span>
          {/if}
          <p class="opened__from">{sender.own ? t(dict, 'tools.decryptForm.key.fromYou') : t(dict, sender.contact ? 'tools.decryptForm.key.from' : 'tools.decryptForm.key.fromCalled').replace('{name}', name || '–')}</p>
          <span class="badge {known ? 'badge--accent' : 'badge--warn'}">{t(dict, known ? 'tools.decryptForm.key.verified' : sender.contact ? 'tools.decryptForm.key.unverified' : 'tools.decryptForm.key.unknown')}</span>
        </div>
        {#if !known}
          <p class="hint">{t(dict, sender.contact ? 'tools.decryptForm.key.compareFirst' : 'tools.decryptForm.key.selfNamed')}</p>
          <div class="opened__key">
            <Fingerprint value={sender.print} {dict} size="sm" />
            {#if !sender.contact}
              <a href="/keys#{cardToText(sender.card)}" class="btn-secondary btn-sm" target="_blank" rel="noopener"><Icon name="user-key" />{t(dict, 'tools.decryptForm.key.addSender')}</a>
            {/if}
          </div>
        {/if}
      </div>
    {/if}

    <div class="opened__head" tabindex="-1" bind:this={head}>
      {#if file}
        <span class="icon-tile icon-tile--accent"><Icon name={ICONS[preview.type] ?? 'file'} size={20} /></span>
        <div class="opened__what">
          <h1 class="opened__name">{file.name}</h1>
          <p class="opened__size">{formatBytes(file.size, locale)}</p>
        </div>
      {:else}
        <h1 class="opened__title">{t(dict, 'tools.decryptForm.opened.title')}</h1>
      {/if}
    </div>

    {#if long}{@render actions()}{/if}

    {#if text && !file}
      <div class="output output--prose opened__message" class:opened__message--short={short} class:opened__message--value={isSecretValue(message)}>
        {#key message}{#if first.trim()}<Settle from={sealed} to={first} run reverse children={firstLine} />{:else}{first}{/if}{@render words(message.slice(firstEnd))}{/key}
      </div>
    {:else if file}
      {#if preview.type === 'image'}
        <div class="decrypt-preview">
          <div class="decrypt-preview__head">
            <span class="font-mono whitespace-nowrap tabular-nums">{picture}</span>
            <button type="button" class="btn-ghost btn-sm" onclick={() => { pictureOpen = true; }}><Icon name="expand" /><span class="whitespace-nowrap max-[24rem]:sr-only">{t(dict, 'tools.decryptForm.pictureFull')}</span></button>
          </div>
          {#key file.url}
            <div class="opened__picture"><img src={file.url} alt={file.name} use:pixelReveal onload={(e) => { const img = e.currentTarget as HTMLImageElement; if (img.naturalWidth) picture = `${img.naturalWidth} × ${img.naturalHeight}`; }} /></div>
          {/key}
        </div>
      {:else if preview.type === 'video' && file.url}
        {#key file.url}
          <!-- svelte-ignore a11y_media_has_caption -->
          <video controls class="opened__media" use:loadMedia={file.url}></video>
        {/key}
      {:else if preview.type === 'audio' && file.url}
        {#key file.url}
          <audio controls class="w-full" use:loadMedia={file.url}></audio>
        {/key}
      {:else if preview.type === 'zip' && preview.zip.tree.length > 0}
        <div class="decrypt-preview">
          <div class="decrypt-preview__head">
            <span>{plural(dict, locale, 'tools.decryptForm.previewFiles', preview.zip.files)}</span>
            {#if !preview.truncated}<span class="font-mono tabular-nums">{formatBytes(unpacked, locale)}</span>{/if}
          </div>
          <ul class="decrypt-preview__body opened__tree">
            {#each preview.zip.tree as node}
              <li style="padding-left: {16 + node.depth * 16}px">
                <Icon name={node.isDir ? 'folder' : 'file'} class="shrink-0 text-muted" />
                <span class="file-name" class:font-medium={node.isDir} title={node.label}><span class="file-name__head">{node.label.slice(0, -NAME_TAIL)}</span><span class="file-name__tail">{node.label.slice(-NAME_TAIL)}</span></span>
                {#if !node.isDir}<span class="shrink-0 text-xs text-muted tabular-nums">{formatBytes(node.size, locale)}</span>{/if}
              </li>
            {/each}
          </ul>
        </div>
      {:else if preview.type === 'env' && env.length > 0}
        <div class="decrypt-preview">
          <div class="decrypt-preview__head">
            <span>{plural(dict, locale, 'tools.decryptForm.previewValues', secrets.length)}</span>
            {#if secrets.length}
              <button type="button" class="btn-ghost btn-sm" onclick={() => { const next = !allShown; show(() => next); }}><Icon name={allShown ? 'eye-off' : 'eye'} />{t(dict, allShown ? 'tools.decryptForm.hideAll' : 'tools.decryptForm.showAll')}</button>
            {/if}
          </div>
          <div class="decrypt-preview__body opened__env">
            {#each env as entry, i}
              {#if entry.isComment}
                {#if entry.key.trim()}<p class="opened__env-note">{entry.key}</p>{/if}
              {:else}
                {@const visible = entry.visible || peeked === i}
                <div class="opened__env-row">
                  <span class="opened__env-key">{entry.key}</span>
                  <span class="opened__env-value" class:opened__env-value--hidden={!visible}>{visible ? entry.value : '••••••••'}</span>
                  <span class="opened__env-tools">
                    <button
                      type="button"
                      class="btn-ghost btn-sm btn-icon"
                      use:peek={{ onpeek: (on) => { peeked = on ? i : -1; } }}
                      onclick={() => show((index, now) => (index === i ? !now : now))}
                      aria-label={`${t(dict, 'tools.decryptForm.showSecret')}: ${entry.key}`}
                      aria-pressed={entry.visible}
                      title={t(dict, entry.visible ? 'tools.decryptForm.hideSecret' : 'tools.decryptForm.showSecret')}
                    ><Icon name={entry.visible ? 'eye-off' : 'eye'} /></button>
                    <button type="button" class="btn-ghost btn-sm btn-icon" onclick={() => copyValue(i, entry.value)} aria-label={`${t(dict, 'tools.decryptForm.copySecret')}: ${entry.key}`} title={t(dict, 'tools.decryptForm.copySecret')}><MorphIcon done={copiedRow === i} /></button>
                  </span>
                </div>
              {/if}
            {/each}
          </div>
          <span class="sr-only" role="status">{copiedRow < 0 ? '' : t(dict, 'common.copied')}</span>
        </div>
      {:else if preview.type === 'csv'}
        <div class="decrypt-preview">
          <div class="decrypt-preview__head"><span class="font-mono">{kind}</span>{@render copyAll(preview.raw ?? '')}</div>
          <div class="decrypt-preview__body opened__table">
            <table>
              {#if preview.rows.length}
                <thead><tr>{#each preview.rows[0] as cell}<th scope="col"><div>{cell}</div></th>{/each}</tr></thead>
              {/if}
              <tbody>
                {#each preview.rows.slice(1) as row}
                  <tr>{#each row as cell}<td><div>{cell}</div></td>{/each}</tr>
                {/each}
              </tbody>
            </table>
          </div>
        </div>
      {:else if preview.type === 'code'}
        <div class="decrypt-preview">
          <div class="decrypt-preview__head"><span class="font-mono">{preview.code.language}</span>{@render copyAll(code)}</div>
          <pre class="decrypt-preview__body opened__code"><code class="decrypt-code" data-language={preview.code.language} bind:this={codeEl}>{@html preview.code.html}</code></pre>
        </div>
      {:else if preview.type === 'text'}
        <div class="decrypt-preview">
          <div class="decrypt-preview__head"><span class="font-mono">{kind}</span>{@render copyAll(text)}</div>
          {#if markdown}
            <div class="decrypt-preview__body opened__note chat-md" use:revealSpoilers>{@html parseMarkdown(text)}</div>
          {:else}
            <pre class="decrypt-preview__body opened__code">{text}</pre>
          {/if}
        </div>
      {/if}
    {/if}
    {#if preview.truncated}
      <p class="hint">{t(dict, 'tools.decryptForm.previewTruncated')}</p>
    {/if}

    {#if !long}{@render actions()}{/if}

    {#if sender === null}<p class="facts"><span class="facts__item--warn"><Icon name="user-x" />{t(dict, 'tools.decryptForm.key.unsigned')}</span></p>{/if}
    <div class="opened__next">
      <button type="button" class="btn-secondary" onclick={() => { if (meant()) onanother(); }}><Icon name="x" />{t(dict, notice ? 'tools.decryptForm.closeForGood' : file ? 'tools.decryptForm.closeFile' : 'tools.decryptForm.closeMessage')}</button>
      <a class="btn-ghost" href="/share" onclick={(e) => { if (!meant()) e.preventDefault(); }}><Icon name="corner-down-left" />{t(dict, 'tools.decryptForm.reply')}</a>
    </div>
    <Disclosure title={t(dict, 'tools.decryptForm.details')}>
      <p class="sealed__line"><span>{t(dict, 'tools.decryptForm.opened.at').replace('{time}', time)}</span><span>{formatBytes(file ? file.size : new TextEncoder().encode(message).byteLength, locale)}</span><span>AES-256-GCM</span></p>
      {#if facts?.expires && !facts.burn}<ShareLinkFacts {dict} {locale} expires={facts.expires} />{/if}
    </Disclosure>
  </div>

  {#if file && preview.type === 'image'}
    <Modal bind:open={pictureOpen} {dict} title={file.name} size="lg" class="opened-full"><img src={file.url} alt={file.name} /></Modal>
  {/if}
{/if}
