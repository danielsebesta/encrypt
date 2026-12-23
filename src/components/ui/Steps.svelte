<script lang="ts" generics="T extends string">
  import { tick, type Snippet } from 'svelte';
  import Icon from '../Icon.svelte';
  import { focusFirstInvalid } from '../../lib/focusInvalid';
  import { t } from '../../lib/t';

  interface Step {
    id: T;
    title: string;
    sub: string;
    /** The defaults already answer this step, so focus lands on the button and Enter moves on. */
    ready?: boolean;
  }

  interface Props {
    dict: Record<string, string>;
    steps: Step[];
    step?: number;
    /** The last step shows what came out instead of asking, so the one before it finishes. */
    result?: boolean;
    done?: boolean;
    busy?: boolean;
    finishLabel: string;
    level?: 2 | 3;
    check?: (id: T) => boolean;
    onfinish: () => void | Promise<void>;
    children: Snippet<[T]>;
  }

  let { dict, steps, step = $bindable(0), result = false, done = false, busy = false, finishLabel, level = 2, check, onfinish, children }: Props = $props();

  let form = $state<HTMLFormElement>();
  let heading = $state<HTMLElement>();
  let submitButton = $state<HTMLButtonElement>();

  const finishAt = $derived(steps.length - (result ? 2 : 1));
  const onResult = $derived(result && step === steps.length - 1);
  const current = $derived(steps[step]);

  function passes(index: number): boolean {
    if (!check || check(steps[index].id)) return true;
    step = index;
    void tick().then(() => form && focusFirstInvalid(form));
    return false;
  }

  function go(index: number) {
    if (busy || index === step) return;
    for (let i = step; i < index; i++) if (!passes(i)) return;
    step = index;
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy || onResult || !passes(step)) return;
    if (step < finishAt) step += 1;
    else await onfinish();
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    event.stopPropagation();
    form?.requestSubmit();
  }

  let shown = -1;
  $effect(() => {
    const next = step;
    if (shown === next) return;
    const first = shown === -1;
    shown = next;
    if (first) return;
    void tick().then(() => {
      const resultAction = result && next === steps.length - 1 ? form?.querySelector<HTMLElement>('.wizard__body button') : null;
      if (resultAction) resultAction.focus();
      else if (steps[next].ready && submitButton) submitButton.focus();
      else (form?.querySelector<HTMLElement>('.wizard__body :is(input:not([type=hidden], .sr-only), textarea, select):not(:disabled)') ?? heading)?.focus();
    });
  });
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<form class="wizard" bind:this={form} novalidate onsubmit={submit} onkeydown={onKeydown}>
  <ol class="wizard__nav">
    {#each steps as item, i (item.id)}
      <li>
        <button
          type="button"
          class="chip wizard__dot"
          aria-current={i === step ? 'step' : undefined}
          aria-label={t(dict, 'common.step.label').replace('{n}', String(i + 1)).replace('{title}', item.title)}
          disabled={busy || (result && i === steps.length - 1 && !done)}
          onclick={() => go(i)}
        >{#if i < step}<Icon name="check" />{:else}{i + 1}{/if}</button>
      </li>
    {/each}
  </ol>
  {#key current.id}
    <div class="wizard__page">
      <div class="wizard__head">
        <svelte:element this={`h${level}`} class="wizard__title" tabindex="-1" bind:this={heading}>{current.title}</svelte:element>
        <p class="wizard__sub">{current.sub}</p>
      </div>
      <div class="wizard__body">{@render children(current.id)}</div>
    </div>
  {/key}
  {#if !onResult}
    <div class="wizard__actions">
      {#if step > 0}
        <button type="button" class="btn-ghost" disabled={busy} onclick={() => go(step - 1)}>{t(dict, 'common.back')}</button>
      {/if}
      <button type="submit" class="btn wizard__next" bind:this={submitButton} aria-busy={busy || undefined}>{step < finishAt ? t(dict, 'common.step.next') : finishLabel}</button>
    </div>
  {/if}
</form>
