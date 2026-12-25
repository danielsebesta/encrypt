<script module lang="ts">
  // What a field was showing when it was last on screen, so that coming back to a step neither spins the password again
  // nor uncovers a typed one. Only a short check number of the value is kept, never the value.
  const memory = new Map<string, { mark: number; hidden: boolean }>();

  function mark(value: string): number {
    let hash = 0x811c9dc5;
    for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 0x01000193) >>> 0;
    return hash & 0xffff;
  }
</script>

<script lang="ts">
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import { copyText } from '../lib/clipboard';
  import { prefersReducedMotion } from '../lib/appPrefs';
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
  let shownByUser = false;
  let typing = false;
  let seen = untrack(() => value);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  let rollTimer: ReturnType<typeof setTimeout> | undefined;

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

  function remember() {
    if (mode !== 'new') return;
    if (value) memory.set(id, { mark: mark(value), hidden: !revealed });
    else memory.delete(id);
  }

  // What we made is readable; what someone typed is hidden until they press the eye.
  $effect.pre(() => {
    const next = value;
    if (next === seen) return;
    untrack(() => {
      const made = !!next && !typing && mode === 'new';
      seen = next;
      typing = false;
      if (made) {
        shownByUser = false;
        revealed = true;
        roll();
      } else stopRoll();
      remember();
    });
  });

  onMount(() => {
    if (mode === 'new' && value) {
      const last = memory.get(id);
      if (last?.mark === mark(value)) revealed = plain || !last.hidden;
      else {
        revealed = true;
        roll();
      }
      remember();
    }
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
    if (next === revealed) return;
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
    if (control && control.value !== value) control.value = value;
    if ((event as InputEvent).isComposing || mode !== 'new' || shownByUser || plain) return;
    void show(false);
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.key !== 'Enter' || event.isComposing || event.ctrlKey || event.metaKey) return;
    if (onsubmit) {
      event.preventDefault();
      onsubmit();
    } else if (revealed) {
      event.preventDefault();
      const button = control?.form?.querySelector<HTMLButtonElement>('button[type="submit"], button:not([type])');
      if (button) button.click();
      else control?.form?.requestSubmit();
    }
  }

  function toggle() {
    shownByUser = !revealed;
    void show(!revealed);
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

<div class="passphrase" class:passphrase--rolling={rolling}>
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
    aria-pressed={revealed}
    aria-controls={id}
    title={t(dict, revealed ? 'common.hidePassword' : 'common.peekPassword')}
  >
    <Icon name={revealed ? 'eye-off' : 'eye'} />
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
        onclick={() => { typing = false; value = generate(); }}
        {disabled}
        aria-label={t(dict, 'common.generatePassphrase')}
        title={t(dict, 'common.generatePassphrase')}
      >
        <Icon name="dices" />
      </button>
    {/if}
  {/if}
</div>
