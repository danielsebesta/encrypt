<script lang="ts" generics="T extends string | number">
  import Icon from '../Icon.svelte';

  interface Props {
    label: string;
    options: { id: T; text: string; note?: string }[];
    value: T | undefined;
    onpick: (id: T) => void;
  }

  /** One answer out of a few, as the rows of a menu: a check in front of the one that holds. */
  let { label, options, value, onpick }: Props = $props();

  const uid = $props.id();
</script>

<div class="picks" role="radiogroup" aria-label={label}>
  {#each options as option (option.id)}
    <label class="pick">
      <input type="radio" class="sr-only" name={uid} value={option.id} checked={value === option.id} onchange={() => onpick(option.id)} />
      <Icon name="check" class="pick__mark" />
      <span>{option.text}</span>
      {#if option.note}<span class="pick__note">{option.note}</span>{/if}
    </label>
  {/each}
</div>
