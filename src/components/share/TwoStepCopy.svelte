<script lang="ts">
  import MorphIcon from '../ui/MorphIcon.svelte';
  import SecretLine from './SecretLine.svelte';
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
    firstDoneLabel?: string;
    /** What stands under the buttons before anything is copied. */
    startNote?: string;
    doneNote?: string;
    /** A password this page generated is readable from the start instead of waiting for the eye. */
    shown?: boolean;
    /** The link is on the clipboard. Not called for the password. */
    oncopied?: () => void;
  }

  let { dict, link = '', first, password, appMode = false, firstLabel = '', firstDoneLabel = '', startNote = '', doneNote = '', shown = false, oncopied }: Props = $props();

  let linkDone = $state(false);
  let passwordDone = $state(false);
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

  const onPassword = $derived(firstDone && !passwordDone);
  const firstText = $derived(first?.text || (linkDone ? firstDoneLabel : firstLabel) || t(dict, linkDone ? 'common.send.step1Done' : 'common.send.step1'));
  const secondText = $derived(t(dict, passwordDone ? 'common.send.step2Done' : 'common.send.step2'));
  const note = $derived(firstDone && passwordDone ? doneNote || t(dict, 'common.send.done') : firstDone ? t(dict, 'common.send.next') : startNote);
</script>

<div class="two-step">
  <button type="button" data-handoff-copy={first ? undefined : ''} bind:this={firstButton} class={appMode ? (firstDone ? 'app-sheet-btn app-sheet-btn--tonal w-full' : 'app-sheet-btn w-full') : firstDone ? 'btn-secondary btn-block two-step__done' : 'btn btn-block'} onclick={first ? first.run : copyLink}>
    <MorphIcon done={ticked} name={first?.icon} />{#key firstText}<span class:swap-in={ticked}>{firstText}</span>{/key}
  </button>
  <SecretLine {dict} value={password} open={shown} />
  <button type="button" class={appMode ? (onPassword ? 'app-sheet-btn w-full' : 'app-sheet-btn app-sheet-btn--tonal w-full') : onPassword ? 'btn btn-block' : 'btn-secondary btn-block'} class:two-step__done={passwordDone && !appMode} bind:this={passwordButton} onclick={copyPassword}>
    <MorphIcon done={passwordDone} name="key" />{#key secondText}<span class:swap-in={passwordDone}>{secondText}</span>{/key}
  </button>
  <p class="hint two-step__note" role="status">{note}</p>
</div>
