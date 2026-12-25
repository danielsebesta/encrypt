<script lang="ts">
  import Icon from '../Icon.svelte';
  import { t } from '../../lib/t';
  import type { Picked } from './pictureGuide';

  interface Props {
    dict: Record<string, string>;
    pictures: Picked[];
    /** Those that are finished. */
    done?: Picked[];
    max?: number;
    small?: boolean;
    onremove?: (picture: Picked) => void;
  }

  let { dict, pictures, done = [], max = 6, small = false, onremove }: Props = $props();

  const shown = $derived(pictures.slice(0, max));
  const rest = $derived(pictures.length - shown.length);
</script>

<ul class="thumbs" class:thumbs--small={small}>
  {#each shown as picture (picture.url)}
    <li>
      {#if onremove}
        {@const label = t(dict, 'tools.picture.remove').replace('{name}', () => picture.file.name)}
        <button type="button" class="btn-ghost btn-icon thumbs__item" aria-label={label} title={label} onclick={() => onremove(picture)}>
          <img class="thumbs__image" src={picture.url} alt="" />
          <span class="thumbs__mark"><Icon name="x" /></span>
        </button>
      {:else}
        <span class="thumbs__item">
          <img class="thumbs__image" src={picture.url} alt={picture.file.name} />
          {#if done.includes(picture)}<span class="thumbs__mark thumbs__mark--done"><Icon name="check" /></span>{/if}
        </span>
      {/if}
    </li>
  {/each}
  {#if rest}<li class="thumbs__item thumbs__rest">+{rest}</li>{/if}
</ul>
