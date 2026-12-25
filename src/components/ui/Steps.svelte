<script lang="ts" generics="T extends string">
  import LockIcon from './LockIcon.svelte';
  import { haptic } from '../../lib/haptics';
  import { pulse } from '../../lib/motion';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import { getContext, onDestroy, tick, type Snippet } from 'svelte';
  import { MODAL_GUIDE, type ModalGuide } from './modalGuide';
  import FormActions from './FormActions.svelte';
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
    busy?: boolean;
    finishLabel: string;
    /** The result is something locked: a padlock snaps shut beside its title. */
    seal?: boolean;
    level?: 2 | 3;
    check?: (id: T) => boolean;
    /** One quiet row above the question with what the last step decided. */
    recap?: Snippet<[T]>;
    onfinish: () => void | Promise<void>;
    children: Snippet<[T]>;
  }

  let { dict, steps, step = $bindable(0), result = false, busy = false, finishLabel, seal = false, level = 2, check, recap, onfinish, children }: Props = $props();

  let form = $state<HTMLFormElement>();
  let heading = $state<HTMLElement>();
  let submitButton = $state<HTMLButtonElement>();

  const finishAt = $derived(steps.length - (result ? 2 : 1));
  const onResult = $derived(result && step === steps.length - 1);
  const current = $derived(steps[step]);

  // In a dialog the count stands where its title would be, and the question is the only title on screen.
  const guide = getContext<ModalGuide | undefined>(MODAL_GUIDE);
  const autoId = $props.id();
  const titleId = `wizard-${autoId}`;
  const count = $derived(steps.length < 2 ? '' : t(dict, 'common.step.of').replace('{n}', String(step + 1)).replace('{total}', String(steps.length)));
  $effect.pre(() => { guide?.set({ step: count, titleId }); });
  onDestroy(() => guide?.set(null));

  let from = 0;
  let at = -1;
  let backwards = $state(false);
  $effect.pre(() => {
    const next = step;
    if (at !== -1 && at !== next) {
      backwards = next < at;
      from = form?.offsetHeight ?? 0;
      void tick().then(settleHeight);
    }
    at = next;
  });

  let moving: Animation | undefined;

  function settleHeight() {
    moving?.cancel();
    if (!form || !from || prefersReducedMotion()) return;
    const height = form.offsetHeight;
    if (Math.abs(height - from) < 2) return;
    const node = form;
    node.classList.add('wizard--moving');
    const run = (moving = node.animate([{ height: `${from}px` }, { height: `${height}px` }], { duration: 180, easing: 'cubic-bezier(0.2, 0, 0, 1)' }));
    run.onfinish = run.oncancel = () => { if (moving === run) node.classList.remove('wizard--moving'); };
  }

  function passes(index: number): boolean {
    if (!check || check(steps[index].id)) return true;
    step = index;
    void tick().then(() => form && focusFirstInvalid(form));
    return false;
  }

  function back() {
    if (!busy && step > 0) step -= 1;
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

  let shut = $state(false);
  $effect(() => {
    if (!onResult || !seal) return;
    shut = false;
    const timer = setTimeout(() => {
      shut = true;
      haptic('medium');
      pulse(form?.closest('.panel'));
    }, 140);
    return () => clearTimeout(timer);
  });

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
<form class="wizard" data-dir={backwards ? 'back' : undefined} data-single={steps.length < 2 || undefined} bind:this={form} novalidate onsubmit={submit} onkeydown={onKeydown}>
  {#key current.id}
    <div class="wizard__page">
      <div class="wizard__head">
        <svelte:element this={`h${guide ? 2 : level}`} id={titleId} class="wizard__title" tabindex="-1" bind:this={heading}>{#if seal && onResult}<span class="wizard__seal"><LockIcon locked={shut} size={20} /></span>{/if}{current.title}</svelte:element>
        {#if !guide && count}<p class="wizard__step">{count}</p>{/if}
        <p class="wizard__sub">{current.sub}</p>
      </div>
      {#if recap && step > 0 && !onResult}<div class="wizard__recap">{@render recap(current.id)}</div>{/if}
      <div class="wizard__body">{@render children(current.id)}</div>
    </div>
  {/key}
  {#if !onResult}
    <FormActions back={step > 0 ? t(dict, 'common.back') : ''} onback={back} disabled={busy}>
      <button type="submit" class="btn wizard__next" bind:this={submitButton} aria-busy={busy || undefined}>{step < finishAt ? t(dict, 'common.step.next') : finishLabel}</button>
    </FormActions>
  {/if}
</form>
