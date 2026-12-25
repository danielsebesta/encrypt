<script lang="ts">
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import { copyText } from '../lib/clipboard';
  import { prefersReducedMotion } from '../lib/appPrefs';
  import { afterTyping, madePassword, markMade } from '../lib/madePassword';
  import { t } from '../lib/t';
  import Icon from './Icon.svelte';
  import MorphIcon from './ui/MorphIcon.svelte';
  import { peek } from './ui/peek';
  import Reel from './ui/Reel.svelte';

  interface Props {
    dict: Record<string, string>;
    id: string;
    value?: string;
    /** "new": someone chooses a password (eye, copy, dice). "enter": they type one they already have (eye only). */
    mode?: 'new' | 'enter';
    placeholder?: string;
    describedby?: string;
    invalid?: boolean;
    required?: boolean;
    disabled?: boolean;
    autocomplete?: AutoFill;
    generate?: () => string;
    /** Stays readable, also while someone types their own. The eye still hides it. */
    plain?: boolean;
    revealed?: boolean;
    /** Enter. Without it, Enter sends the form the field stands in. */
    onsubmit?: () => void;
  }

  let {
    dict, id, value = $bindable(''), mode = 'new', placeholder = '', describedby, invalid = false, required = false, disabled = false,
    autocomplete = 'off', generate, plain = false, revealed = $bindable(plain), onsubmit,
  }: Props = $props();

  const SPIN_MS = 280;
  let control = $state<HTMLInputElement | HTMLTextAreaElement>();
  let copied = $state(false);
  let rolling = $state(false);
  let masked = $state(false);
  let shownByUser = false;
  let typing = false;
  let seen = untrack(() => value);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  let rollTimer: ReturnType<typeof setTimeout> | undefined;

  const readable = $derived(revealed && !masked);

  // Whatever the page around it remembers, a field that appears uncovers only what this page has generated itself.
  untrack(() => {
    const made = mode === 'new' ? madePassword(value) : undefined;
    const start = plain || (!!made && !made.hidden);
    if (revealed !== start) revealed = start;
  });

  const privacy = $derived(mode === 'new' ? { 'data-lpignore': 'true', 'data-1p-ignore': true, 'data-bwignore': 'true' } : {});

  function stopRoll() {
    clearTimeout(rollTimer);
    rolling = false;
  }

  function roll() {
    stopRoll();
    if (prefersReducedMotion()) return;
    rolling = true;
    rollTimer = setTimeout(stopRoll, SPIN_MS);
  }

  function rollOnce() {
    const made = mode === 'new' ? madePassword(value) : undefined;
    if (!made || made.shown) return;
    made.shown = true;
    roll();
  }

  function remember() {
    const made = mode === 'new' ? madePassword(value) : undefined;
    if (made) made.hidden = !readable;
  }

  // What we made is readable; what someone typed is hidden until they press the eye.
  $effect.pre(() => {
    const next = value;
    if (next === seen) return;
    untrack(() => {
      const byHand = typing;
      seen = next;
      typing = false;
      stopRoll();
      if (byHand) return;
      shownByUser = masked = false;
      revealed = plain || (mode === 'new' && !!madePassword(next));
      rollOnce();
    });
  });

  onMount(() => {
    if (readable) rollOnce();
    const form = control?.form;
    const hide = () => { if (mode === 'enter') revealed = false; };
    form?.addEventListener('submit', hide);
    return () => form?.removeEventListener('submit', hide);
  });

  onDestroy(() => {
    clearTimeout(copiedTimer);
    clearTimeout(rollTimer);
  });

  // The readable value needs several lines and the hidden one a password field, so the control is swapped under the caret.
  async function show(next: boolean) {
    masked = false;
    if (next === revealed) return remember();
    const focused = !!control && control === document.activeElement;
    const range = focused ? [control!.selectionStart, control!.selectionEnd] : null;
    revealed = next;
    remember();
    if (!range) return;
    await tick();
    control?.focus({ preventScroll: true });
    control?.setSelectionRange(range[0], range[1]);
  }

  // The value changes before the input event arrives, so this is the place that knows a person did it.
  function write(next: string) {
    const text = next.replace(/[\r\n]+/g, '');
    if (text === value) return;
    typing = true;
    value = text;
  }

  function typed(event: Event) {
    stopRoll();
    const composing = (event as InputEvent).isComposing === true;
    if (!composing && control && control.value !== value) control.value = value;
    const next = mode === 'new' ? afterTyping({ readable: revealed, composing, shownByUser, plain }) : 'keep';
    if (next === 'mask') masked = true;
    else if (next === 'hide') void show(false);
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.key !== 'Enter' || event.isComposing || event.ctrlKey || event.metaKey) return;
    if (onsubmit) {
      event.preventDefault();
      if (mode === 'enter') void show(false);
      onsubmit();
    } else if (revealed) {
      event.preventDefault();
      const button = control?.form?.querySelector<HTMLButtonElement>('button[type="submit"], button:not([type])');
      if (button) button.click();
      else control?.form?.requestSubmit();
    }
  }

  function toggle() {
    shownByUser = !readable;
    void show(!readable);
  }

  async function copyValue() {
    if (!value) return;
    copied = await copyText(value);
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => { copied = false; }, 1500);
  }

  $effect(() => {
    if (!revealed || !control || CSS.supports('field-sizing', 'content')) return;
    void value;
    control.style.height = 'auto';
    control.style.height = `${control.scrollHeight}px`;
  });
</script>

<div class="passphrase" class:passphrase--rolling={rolling} class:passphrase--masked={masked}>
  <div class="passphrase__field">
    {#if revealed}
      <textarea
        {id} {placeholder} {disabled} {autocomplete}
        class="input"
        rows="1"
        bind:this={control}
        bind:value={() => value, write}
        oninput={typed}
        oncompositionend={typed}
        {onkeydown}
        autocapitalize="off"
        spellcheck="false"
        aria-describedby={describedby}
        aria-invalid={invalid ? 'true' : undefined}
        aria-required={required || undefined}
        {...privacy}
      ></textarea>
    {:else}
      <input
        {id} {placeholder} {disabled} {autocomplete}
        class="input"
        type="password"
        bind:this={control}
        bind:value={() => value, write}
        oninput={typed}
        {onkeydown}
        autocapitalize="off"
        spellcheck="false"
        aria-describedby={describedby}
        aria-invalid={invalid ? 'true' : undefined}
        aria-required={required || undefined}
        {...privacy}
      />
    {/if}
    {#if rolling}
      {#key value}<span class="passphrase__spin" aria-hidden="true"><Reel text={value} onmount wrap /></span>{/key}
    {/if}
  </div>
  <button
    type="button"
    class="btn-ghost btn-sm btn-icon"
    onclick={toggle}
    use:peek={{ onpeek: (shown) => { shownByUser = shown; void show(shown); } }}
    {disabled}
    aria-label={t(dict, 'common.showPassword')}
    aria-pressed={readable}
    aria-controls={id}
    title={t(dict, readable ? 'common.hidePassword' : 'common.peekPassword')}
  >
    <Icon name={readable ? 'eye-off' : 'eye'} />
  </button>
  {#if mode === 'new'}
    <button
      type="button"
      class="btn-ghost btn-sm btn-icon passphrase__copy"
      disabled={!value}
      onclick={copyValue}
      aria-label={t(dict, 'common.copy')}
      title={t(dict, copied ? 'common.copied' : 'common.copy')}
    >
      <MorphIcon done={copied} />
    </button>
    <span class="sr-only" role="status">{copied ? t(dict, 'common.copied') : ''}</span>
    {#if generate}
      <button
        type="button"
        class="btn-ghost btn-sm btn-icon"
        onclick={() => { typing = false; value = markMade(generate()); }}
        {disabled}
        aria-label={t(dict, 'common.generatePassphrase')}
        title={t(dict, 'common.generatePassphrase')}
      >
        <Icon name="dices" />
      </button>
    {/if}
  {/if}
</div>
