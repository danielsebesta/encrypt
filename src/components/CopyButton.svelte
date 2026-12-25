<script lang="ts">
  import { onDestroy } from 'svelte';
  import { copyText } from '../lib/clipboard';
  import { buttonClass, type ButtonSize, type ButtonVariant } from './ui/button';
  import MorphIcon from './ui/MorphIcon.svelte';

  interface Props {
    text?: string;
    label?: string;
    copiedLabel?: string;
    errorLabel?: string;
    variant?: ButtonVariant;
    size?: ButtonSize;
    block?: boolean;
  }

  let { text = '', label = '', copiedLabel = '', errorLabel = '', variant = 'ghost', size, block = false }: Props = $props();

  const HOLD_MS = 1500;
  let status = $state<'idle' | 'copied' | 'error'>('idle');
  let timeout: ReturnType<typeof setTimeout> | undefined;
  onDestroy(() => clearTimeout(timeout));

  async function copy() {
    if (!text) return;
    clearTimeout(timeout);
    status = (await copyText(text)) ? 'copied' : 'error';
    timeout = setTimeout(() => { status = 'idle'; }, HOLD_MS);
  }

  const words = $derived({ idle: label, copied: copiedLabel || label, error: errorLabel || label });
  const failed = $derived(status === 'error' && (variant === 'ghost' || variant === 'secondary'));
</script>

<button type="button" class={buttonClass({ variant, size: size ?? (variant === 'ghost' ? 'sm' : 'md'), block, class: failed ? 'text-danger' : '' })} onclick={copy} disabled={!text}>
  <MorphIcon done={status !== 'idle'} to={status === 'error' ? 'x' : 'check'} />
  <span class="swap">
    {#each new Set(Object.values(words)) as word (word)}<span class="swap__hold" aria-hidden="true">{word}</span>{/each}
    {#key status}<span class:swap-in={status !== 'idle'}>{words[status]}</span>{/key}
  </span>
</button>
<span class="sr-only" role="status">{status === 'idle' ? '' : words[status]}</span>
