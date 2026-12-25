<script lang="ts">
  interface Props {
    checked?: boolean;
    label: string;
    hint?: string;
    /** A setting that acts at once is a switch and stands at the end of the row. */
    role?: 'switch';
    disabled?: boolean;
    id?: string;
    onchange?: (checked: boolean) => void;
  }

  let { checked = $bindable(false), label, hint = '', role, disabled = false, id, onchange }: Props = $props();

  const autoId = $props.id();
  const uid = $derived(id ?? `check-${autoId}`);
</script>

<label class="check" class:check--hint={!!hint} class:check--switch={role === 'switch'}>
  <input
    id={uid}
    type="checkbox"
    {role}
    {disabled}
    bind:checked
    onchange={() => onchange?.(checked)}
    aria-labelledby="{uid}-label"
    aria-describedby={hint ? `${uid}-hint` : undefined}
  />
  <span class="check__text">
    <span id="{uid}-label">{label}</span>
    {#if hint}<span id="{uid}-hint" class="check__hint">{hint}</span>{/if}
  </span>
</label>
