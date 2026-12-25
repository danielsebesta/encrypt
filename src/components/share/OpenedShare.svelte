<script lang="ts">
  import CopyButton from '../CopyButton.svelte';
  import Icon from '../Icon.svelte';
  import { cardToText, type Card } from '../../lib/identity';
  import type { Contact } from '../../lib/contacts';
  import { pixelReveal } from '../../lib/motion';
  import { playFrames, scrambleTail } from '../../lib/scramble';
  import { t } from '../../lib/t';

  interface Props {
    dict: Record<string, string>;
    /** Who signed it: `null` for nobody, `undefined` when the share was opened with a password and there is nothing to say. */
    sender: { card: Card; print: string; contact: Contact | null; own: boolean } | null | undefined;
    /** The message, or with a file the text of its preview. */
    text: string;
    file: { name: string; url: string; size: number } | null;
    /** What the link said about itself; `null` for a file or picture opened without a link. */
    facts: { expires?: number; burn: boolean; unlock?: number } | null;
    preview: {
      type: 'none' | 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'code' | 'csv' | 'zip' | 'env';
      truncated: boolean;
      /** Escaped and coloured by the parent. Nothing else may be put here. */
      code: { html: string; language: string };
      rows: string[][];
      zip: { files: number; tree: { label: string; depth: number; isDir: boolean; size: number }[] };
    };
    env: { key: string; value: string; visible: boolean; isComment: boolean }[];
    ondownload: () => void;
    /** Forgets this share and goes back to the choice of link, file and picture. */
    onanother: () => void;
  }

  let { dict, sender, text, file, preview, env = $bindable(), ondownload }: Props = $props();

  const REVEAL_MS = 320;
  const message = $derived(file ? '' : text);
  let revealText = $state('');
  let revealOn = $state(false);

  $effect.pre(() => {
    const source = message;
    if (!source || window.matchMedia('(prefers-reduced-motion: reduce)').matches || source.length > 2000) return;
    const cap = Math.min(source.length, 400);
    const stop = () => {
      revealOn = false;
      revealText = '';
    };
    revealOn = true;
    const cancel = playFrames(REVEAL_MS, (progress) => { revealText = scrambleTail(source, Math.floor(progress * cap), cap); }, stop);
    return () => {
      cancel();
      stop();
    };
  });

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

{#if sender !== undefined && (text || file)}
  {#if !sender}
    <p class="status">{t(dict, 'tools.decryptForm.key.unsigned')}</p>
  {:else if sender.own}
    <p class="status status--ok">{t(dict, 'tools.decryptForm.key.fromYou')}</p>
  {:else if sender.contact}
    <p class="status {sender.contact.verified ? 'status--ok' : 'status--warn'}">{t(dict, sender.contact.verified ? 'tools.decryptForm.key.fromContact' : 'tools.decryptForm.key.fromUnverified').replace('{name}', sender.contact.name)}</p>
  {:else}
    <div class="status status--warn">
      <div>
        <p class="status__title">{t(dict, 'tools.decryptForm.key.fromUnknown').replace('{name}', sender.card.name || '–')}</p>
        <p>{t(dict, 'keys.fingerprint')}: <span class="font-mono tabular-nums">{sender.print}</span></p>
      </div>
    </div>
    <a href="/keys#{cardToText(sender.card)}" class="btn-link justify-self-start" target="_blank" rel="noopener"><Icon name="user-key" />{t(dict, 'tools.decryptForm.key.addSender')}</a>
  {/if}
{/if}

{#if text && !file}
  <div class="field">
    <div class="output-head">
      <span class="label">{t(dict, 'tools.decryptForm.decryptedMessage')}</span>
      <CopyButton {text} label={t(dict, 'common.copy')} copiedLabel={t(dict, 'common.copied')} />
    </div>
    <div class="output output--ok decrypt-reveal">{text}{#if revealOn}<span class="decrypt-reveal-veil" aria-hidden="true">{revealText}</span>{/if}</div>
    {#if preview.truncated}
      <p class="hint">{t(dict, 'tools.decryptForm.previewTruncated')}</p>
    {/if}
  </div>
{/if}

{#if file}
  <div class="stack">
    <p class="status status--ok">{t(dict, 'tools.decryptForm.fileDecrypted')} {file.name}</p>
    {#if preview.type === 'image'}
      <img src={file.url} alt={file.name} use:pixelReveal class="max-w-full rounded-lg border border-line-soft" />
    {:else if preview.type === 'video' && file.url}
      {#key file.url}
        <video controls class="max-w-full rounded-lg border border-line-soft" use:loadMedia={file.url}></video>
      {/key}
    {:else if preview.type === 'audio' && file.url}
      {#key file.url}
        <audio controls class="w-full" use:loadMedia={file.url}></audio>
      {/key}
    {:else if preview.type === 'pdf'}
      <iframe sandbox="" src={file.url} title={file.name} class="h-[70vh] w-full rounded-lg border border-line-soft"></iframe>
    {:else if preview.type === 'zip' && preview.zip.tree.length > 0}
      <div class="decrypt-preview">
        <div class="decrypt-preview__head">
          <Icon name="folder" />
          <span>{preview.zip.files} {t(dict, 'tools.decryptForm.upload.files')}</span>
        </div>
        <ul class="decrypt-preview__body m-0 list-none p-0 font-mono text-sm">
          {#each preview.zip.tree as node}
            <li class="flex items-center gap-1.5 py-1 pr-3" style="padding-left: {12 + node.depth * 16}px">
              {#if node.isDir}
                <Icon name="folder" class="shrink-0 text-warn" />
                <span class="font-semibold text-text">{node.label}</span>
              {:else}
                <Icon name="file" class="shrink-0 text-muted" />
                <span class="flex-1 truncate text-text">{node.label}</span>
                <span class="shrink-0 text-xs text-muted tabular-nums">{node.size < 1024 ? `${node.size} B` : node.size < 1048576 ? `${(node.size / 1024).toFixed(1)} KB` : `${(node.size / 1048576).toFixed(1)} MB`}</span>
              {/if}
            </li>
          {/each}
        </ul>
      </div>
      {#if preview.truncated}
        <p class="hint">{t(dict, 'tools.decryptForm.previewTruncated')}</p>
      {/if}
    {:else if preview.type === 'env' && env.length > 0}
      <div class="decrypt-preview">
        <div class="decrypt-preview__head">
          <Icon name="lock" class="text-warn" />
          <span>{t(dict, 'tools.decryptForm.upload.envHeader')}</span>
        </div>
        <div class="decrypt-preview__body font-mono text-sm">
          {#each env as entry, i}
            {#if entry.isComment}
              <div class="px-4 py-1 text-muted">{entry.key}</div>
            {:else}
              <div class="flex items-center">
                <span class="shrink-0 px-4 py-1.5 font-semibold text-accent">{entry.key}</span>
                <span class="text-muted">=</span>
                {#if entry.visible}
                  <span class="flex-1 break-all px-2 py-1.5 text-text">{entry.value}</span>
                {:else}
                  <span class="flex-1 px-2 py-1.5 text-muted">••••••••</span>
                {/if}
                <button
                  type="button"
                  class="btn-ghost btn-sm btn-icon shrink-0"
                  onclick={() => { env = env.map((other, at) => (at === i ? { ...other, visible: !other.visible } : other)); }}
                  aria-label={`${t(dict, 'tools.decryptForm.showSecret')}: ${entry.key}`}
                  aria-pressed={entry.visible}
                  title={t(dict, entry.visible ? 'tools.decryptForm.hideSecret' : 'tools.decryptForm.showSecret')}
                >
                  <Icon name={entry.visible ? 'eye-off' : 'eye'} />
                </button>
              </div>
            {/if}
          {/each}
        </div>
      </div>
    {:else if preview.type === 'csv'}
      <div class="decrypt-preview">
        <div class="decrypt-preview__body">
          <table class="min-w-full text-sm">
            {#if preview.rows.length}
              <thead>
                <tr class="bg-surface-2">
                  {#each preview.rows[0] as cell}
                    <th scope="col" class="max-w-[240px] whitespace-pre-wrap break-words px-3 py-2 text-left align-top font-mono font-semibold text-text">{cell}</th>
                  {/each}
                </tr>
              </thead>
            {/if}
            <tbody>
              {#each preview.rows.slice(1) as row}
                <tr class="border-t border-line-soft">
                  {#each row as cell}
                    <td class="max-w-[240px] whitespace-pre-wrap break-words px-3 py-2 align-top font-mono text-text">{cell}</td>
                  {/each}
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </div>
      {#if preview.truncated}
        <p class="hint">{t(dict, 'tools.decryptForm.previewTruncated')}</p>
      {/if}
    {:else if preview.type === 'code'}
      <div class="decrypt-preview">
        <div class="decrypt-preview__head justify-between">
          <span>{t(dict, 'tools.decryptForm.previewCode')}</span>
          <span class="font-mono">{preview.code.language}</span>
        </div>
        <pre class="decrypt-preview__body m-0 whitespace-pre-wrap break-words p-4 font-mono text-sm leading-6 text-text"><code class="decrypt-code" data-language={preview.code.language}>{@html preview.code.html}</code></pre>
      </div>
      {#if preview.truncated}
        <p class="hint">{t(dict, 'tools.decryptForm.previewTruncated')}</p>
      {/if}
    {:else if preview.type === 'text'}
      <div class="output output--scroll max-h-[70vh]">{text}</div>
      {#if preview.truncated}
        <p class="hint">{t(dict, 'tools.decryptForm.previewTruncated')}</p>
      {/if}
    {/if}
    {#if file.url}
      <div class="actions max-sm:flex-col max-sm:items-stretch">
        <button type="button" class="btn max-w-full min-w-0" onclick={ondownload}><Icon name="download" /><span class="min-w-0 truncate">{t(dict, 'tools.decryptForm.download')} {file.name}</span></button>
      </div>
    {/if}
  </div>
{/if}

<style>
  .decrypt-reveal {
    position: relative;
  }

  .decrypt-reveal-veil {
    position: absolute;
    inset: 0;
    background: inherit;
    padding: inherit;
    font: inherit;
    white-space: inherit;
    word-break: inherit;
    pointer-events: none;
  }
</style>
