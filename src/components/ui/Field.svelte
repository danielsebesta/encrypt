<script lang="ts" module>
  export interface FieldControl {
    id: string;
    'aria-describedby': string | undefined;
    'aria-invalid': 'true' | undefined;
    'aria-errormessage': string | undefined;
    required: boolean | undefined;
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';

  interface Props {
    label: string;
    hint?: string;
    error?: string;
    required?: boolean;
    /** "optional" in the page language. Everything else is required and needs no mark. */
    optional?: string;
    /** The hint holds a rule needed to fix the error, so it stays beside it. */
    keepHint?: boolean;
    hideLabel?: boolean;
    id?: string;
    class?: string;
    aside?: Snippet;
    below?: Snippet;
    children: Snippet<[FieldControl]>;
  }

  let { label, hint = '', error = '', required = false, optional = '', keepHint = false, hideLabel = false, id, class: className = '', aside, below, children }: Props = $props();

  const autoId = $props.id();
  const controlId = $derived(id ?? `field-${autoId}`);
  const hintId = $derived(`${controlId}-hint`);
  const errorId = $derived(`${controlId}-error`);

  const showHint = $derived(!!hint && (!error || keepHint));

  const control = $derived<FieldControl>({
    id: controlId,
    'aria-describedby': [error && errorId, showHint && hintId].filter(Boolean).join(' ') || undefined,
    'aria-invalid': error ? 'true' : undefined,
    'aria-errormessage': error ? errorId : undefined,
    required: required || undefined,
  });
</script>

<div class="field {className}">
  {#if aside}
    <div class="flex items-center justify-between gap-2">
      <label class="label" class:sr-only={hideLabel} for={controlId}>{label}{#if optional}<span class="label__optional">{optional}</span>{/if}</label>
      {@render aside()}
    </div>
  {:else}
    <label class="label" class:sr-only={hideLabel} for={controlId}>{label}{#if optional}<span class="label__optional">{optional}</span>{/if}</label>
  {/if}
  {@render children(control)}
  {#if error}<p id={errorId} class="field-error">{error}</p>{/if}
  {@render below?.()}
  {#if showHint}<p id={hintId} class="hint">{hint}</p>{/if}
</div>
