<script lang="ts">
  import Icon from '../Icon.svelte';
  import Button from '../ui/Button.svelte';
  import Field from '../ui/Field.svelte';
  import { pageLocale, plural } from '../../lib/plural';
  import { t } from '../../lib/t';
  import { formatBytes } from '../../lib/transferProgress';
  import { dropFiles, type FileKind } from './dropFiles';
  import PictureThumbs from './PictureThumbs.svelte';
  import type { Picked } from './pictureGuide';

  interface Props {
    dict: Record<string, string>;
    id: string;
    label: string;
    hideLabel?: boolean;
    /** What stands in the empty zone under the invitation to drop something. */
    note: string;
    error?: string;
    multiple?: boolean;
    pictures: Picked[];
    reading?: boolean;
    disabled?: boolean;
    onfiles: (files: File[]) => void;
    onremove?: (picture: Picked) => void;
  }

  let { dict, id, label, hideLabel = false, note, error = '', multiple = false, pictures, reading = false, disabled = false, onfiles, onremove }: Props = $props();

  const TAIL = 9;
  let input = $state<HTMLInputElement>();
  let over = $state(false);

  const only = $derived(pictures.length === 1 ? pictures[0] : null);
  const name = $derived(only ? only.file.name : plural(dict, pageLocale(), 'common.files', pictures.length));
  const facts = $derived(only ? `${only.width} × ${only.height}` : formatBytes(pictures.reduce((sum, picture) => sum + picture.file.size, 0)));

  const onkind = (kind: FileKind | null) => { over = kind !== null; };

  function pick() {
    const files = Array.from(input?.files ?? []);
    if (input) input.value = '';
    if (files.length) onfiles(files);
  }
</script>

<Field {id} {label} {hideLabel} {error} required>
  {#snippet children(control)}
    <div class="dropzone aspect-video" use:dropFiles={{ page: true, onkind }} class:dropzone--active={pictures.length > 0}>
      {#if over || reading || !pictures.length}
        <Icon name="image" size={20} />
        {#if over || reading}
          <span class="dropzone__title">{t(dict, over ? 'common.dropNow' : 'common.working')}</span>
        {:else}
          <span class="dropzone__title dropzone__drop">{t(dict, 'common.dropOrChooseImage')}</span>
          <span class="dropzone__title dropzone__choose">{t(dict, 'common.chooseImage')}</span>
        {/if}
        <span>{note}</span>
      {:else if only}
        <img src={only.url} alt={only.file.name} />
      {/if}
      <input {...control} bind:this={input} type="file" accept="image/*" {multiple} {disabled} onchange={pick} class="sr-only" />
      <label class="absolute inset-0 cursor-pointer" for={control.id} aria-hidden="true"></label>
      {#if pictures.length > 1 && !over && !reading}<PictureThumbs {dict} {pictures} {onremove} />{/if}
    </div>
    {#if pictures.length}
      <div class="wizard__picture-facts">
        <span class="file-name" title={name}><span class="file-name__head">{name.slice(0, -TAIL)}</span><span class="file-name__tail">{name.slice(-TAIL)}</span></span>
        <span class="dropzone__meta">{facts}</span>
        <Button variant="ghost" size="sm" class="flush-end" {disabled} onclick={() => input?.click()}>{t(dict, 'tools.picture.change')}</Button>
      </div>
    {/if}
  {/snippet}
</Field>
