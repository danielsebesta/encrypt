<script lang="ts">
  import MorphIcon from '../ui/MorphIcon.svelte';
  import Icon from '../Icon.svelte';
  import { peek } from '../ui/peek';
  import type { IconName } from '../../lib/iconManifest';
  import { copyText } from '../../lib/clipboard';
  import { haptic } from '../../lib/haptics';
  import { t } from '../../lib/t';

  interface Props {
    dict: Record<string, string>;
    /** What the first button copies, unless `first` puts something else there. */
    link?: string;
    first?: { icon: IconName; text: string; done: boolean; ticked: boolean; run: () => void };
    password: string;
    appMode?: boolean;
    firstLabel?: string;
    /** What stands under the buttons before anything is copied. */
    startNote?: string;
    doneNote?: string;
    /** Shows the password from the start instead of waiting for the eye. */
    shown?: boolean;
    /** The link is on the clipboard. Not called for the password. */
    oncopied?: () => void;
  }

  let { dict, link = '', first, password, appMode = false, firstLabel = '', startNote = '', doneNote = '', shown = $bindable(false), oncopied }: Props = $props();

  const DOTS = '•'.repeat(16);

  let linkDone = $state(false);
  let passwordDone = $state(false);
  let peeking = $state(false);
  let firstButton = $state<HTMLButtonElement>();
  let passwordButton = $state<HTMLButtonElement>();

  export function focusStep(step: 1 | 2) {
    (step === 1 ? firstButton : passwordButton)?.focus({ preventScroll: true });
  }

  $effect(() => {
    void link;
    void password;
    linkDone = false;
    passwordDone = false;
  });

  const firstDone = $derived(first ? first.done : linkDone);
  const ticked = $derived(first ? first.ticked : linkDone);

  async function copyLink() {
    if (!(await copyText(link))) return;
    linkDone = true;
    haptic('light');
    passwordButton?.focus();
    oncopied?.();
  }

  async function copyPassword() {
    if (!(await copyText(password))) return;
    passwordDone = true;
    haptic(firstDone ? 'success' : 'light');
  }

  const visible = $derived(shown || peeking);
  const onPassword = $derived(firstDone && !passwordDone);
  const firstText = $derived(first?.text || firstLabel || t(dict, linkDone ? 'common.send.step1Done' : 'common.send.step1'));
  const secondText = $derived(t(dict, passwordDone ? 'common.send.step2Done' : 'common.send.step2'));
  const note = $derived(firstDone && passwordDone ? doneNote || t(dict, 'common.send.done') : firstDone ? t(dict, 'common.send.next') : startNote);
</script>

<div class="two-step">
  <button type="button" data-handoff-copy={first ? undefined : ''} bind:this={firstButton} class={appMode ? (firstDone ? 'app-sheet-btn app-sheet-btn--tonal w-full' : 'app-sheet-btn w-full') : firstDone ? 'btn-secondary btn-block two-step__done' : 'btn btn-block'} onclick={first ? first.run : copyLink}>
    <MorphIcon done={ticked} name={first?.icon} />{#key firstText}<span class:swap-in={ticked}>{firstText}</span>{/key}
  </button>
  <div class="two-step__secret">
    <code class:two-step__hidden={!visible} aria-hidden={!visible}>{visible ? password : DOTS}</code>
    <button type="button" class="btn-ghost btn-sm btn-icon" aria-label={t(dict, 'common.showPassword')} title={t(dict, shown ? 'common.hidePassword' : 'common.showPassword')} aria-pressed={shown} use:peek={{ onpeek: (on) => { peeking = on; } }} onclick={() => { shown = !shown; }}><Icon name={shown ? 'eye-off' : 'eye'} /></button>
  </div>
  <button type="button" class={appMode ? (onPassword ? 'app-sheet-btn w-full' : 'app-sheet-btn app-sheet-btn--tonal w-full') : onPassword ? 'btn btn-block' : 'btn-secondary btn-block'} class:two-step__done={passwordDone && !appMode} bind:this={passwordButton} onclick={copyPassword}>
    <MorphIcon done={passwordDone} name="key" />{#key secondText}<span class:swap-in={passwordDone}>{secondText}</span>{/key}
  </button>
  <p class="hint two-step__note" role="status">{note}</p>
</div>
