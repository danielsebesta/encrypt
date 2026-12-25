<script lang="ts">
  import { tick } from 'svelte';
  import { pageLocale, plural } from '../../lib/plural';
  import { t } from '../../lib/t';
  import { formatBytes } from '../../lib/transferProgress';
  import Icon from '../Icon.svelte';
  import { dropFiles, type FileKind } from '../tools/dropFiles';
  import Field from './Field.svelte';
  import MorphIcon from './MorphIcon.svelte';
  import Odometer from './Odometer.svelte';

  interface Props {
    dict: Record<string, string>;
    label: string;
    accept: string;
    kind?: FileKind;
    multiple?: boolean;
    file?: File | null;
    files?: File[];
    error?: string;
    hint?: string;
    /** Catches a file that is let go anywhere on the page. Only for the one field a page is about. */
    page?: boolean;
    disabled?: boolean;
    id?: string;
    onchange?: (files: File[]) => void;
  }

  let {
    dict, label, accept, kind = 'file', multiple = false, file = $bindable(null), files = $bindable([]), error = '', hint = '', page = false, disabled = false, id, onchange,
  }: Props = $props();

  const WORDS = { file: 'common.dropOrChoose', image: 'common.dropOrChooseImage', audio: 'common.dropOrChooseAudio' } as const;
  const TOUCH = { file: 'common.chooseFile', image: 'common.chooseImage', audio: 'common.chooseAudio' } as const;
  const ICON = { file: 'file', image: 'image', audio: 'audio-lines' } as const;
  const TAIL = 9;

  let input = $state<HTMLInputElement>();
  let over = $state<FileKind | null>(null);
  let size = $state('');

  const chosen = $derived(multiple ? files : file ? [file] : []);
  const total = $derived(chosen.reduce((sum, item) => sum + item.size, 0));
  const name = $derived(chosen.length > 1 ? plural(dict, pageLocale(), 'common.files', chosen.length) : chosen[0]?.name ?? '');
  const extension = $derived(/^\.\w+$/.test(accept) ? accept : '');

  // The digits roll up from nothing to the real size: the app has the file, and this is how big it is.
  $effect(() => {
    const text = chosen.length ? formatBytes(total) : '';
    size = text.replace(/\d/g, '0');
    void tick().then(() => { size = text; });
  });

  function take(list: File[]) {
    files = list;
    file = list[0] ?? null;
    onchange?.(list);
  }

  function pick() {
    const list = Array.from(input?.files ?? []);
    if (input) input.value = '';
    if (list.length) take(list);
  }

  async function clear() {
    take([]);
    await tick();
    input?.focus();
  }
</script>

<Field {label} {error} {hint} {id}>
  {#snippet children(control)}
    <div class="dropzone dropzone--row" class:dropzone--active={chosen.length > 0} use:dropFiles={{ page, onkind: (next) => { over = next; } }}>
      <input {...control} type="file" bind:this={input} {accept} {multiple} {disabled} onchange={pick} title={name || undefined} />
      <MorphIcon done={chosen.length > 0} name="upload" to={ICON[kind]} />
      {#if over}
        <span class="min-w-0 flex-1">{t(dict, 'common.dropNow')}</span>
      {:else if chosen.length}
        <span class="file-name" title={name}><span class="file-name__head">{name.slice(0, -TAIL)}</span><span class="file-name__tail">{name.slice(-TAIL)}</span></span>
        <span class="dropzone__meta"><Odometer text={size} /></span>
        <button type="button" class="btn-ghost btn-sm btn-icon" {disabled} aria-label={t(dict, 'common.removeFile')} title={t(dict, 'common.removeFile')} onclick={clear}><Icon name="x" /></button>
      {:else}
        <span class="dropzone__drop min-w-0 flex-1">{t(dict, WORDS[kind])}</span>
        <span class="dropzone__choose min-w-0 flex-1">{t(dict, TOUCH[kind])}</span>
        {#if extension}<span class="dropzone__meta">{extension}</span>{/if}
      {/if}
      <span class="sr-only" role="status">{chosen.length ? `${name}, ${formatBytes(total)}` : ''}</span>
    </div>
  {/snippet}
</Field>
