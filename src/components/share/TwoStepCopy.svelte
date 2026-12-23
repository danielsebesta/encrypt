<script lang="ts">
  import Icon from '../Icon.svelte';
  import { copyText } from '../../lib/clipboard';
  import { haptic } from '../../lib/haptics';
  import { t } from '../../lib/t';

  interface Props {
    dict: Record<string, string>;
    link: string;
    password: string;
    appMode?: boolean;
    firstLabel?: string;
    doneNote?: string;
  }

  let { dict, link, password, appMode = false, firstLabel = '', doneNote = '' }: Props = $props();

  let linkDone = $state(false);
  let passwordDone = $state(false);
  let passwordButton = $state<HTMLButtonElement>();

  $effect(() => {
    void link;
    void password;
    linkDone = false;
    passwordDone = false;
  });

  async function copyLink() {
    if (!(await copyText(link))) return;
    linkDone = true;
    haptic('light');
    passwordButton?.focus();
  }

  async function copyPassword() {
    if (!(await copyText(password))) return;
    passwordDone = true;
    haptic(linkDone ? 'success' : 'light');
  }

  const onPassword = $derived(linkDone && !passwordDone);
  const note = $derived(linkDone && passwordDone ? doneNote || t(dict, 'common.send.done') : linkDone ? t(dict, 'common.send.next') : '');
</script>

<div class="two-step">
  <button type="button" class={appMode ? (linkDone ? 'app-sheet-btn app-sheet-btn--tonal w-full' : 'app-sheet-btn w-full') : linkDone ? 'btn-secondary btn-block two-step__done' : 'btn btn-block'} onclick={copyLink}>
    <Icon name={linkDone ? 'check' : 'copy'} />{firstLabel || t(dict, 'common.send.step1')}
  </button>
  <button type="button" class={appMode ? (onPassword ? 'app-sheet-btn w-full' : 'app-sheet-btn app-sheet-btn--tonal w-full') : onPassword ? 'btn btn-block' : 'btn-secondary btn-block'} class:two-step__done={passwordDone && !appMode} bind:this={passwordButton} onclick={copyPassword}>
    <Icon name={passwordDone ? 'check' : 'key'} />{t(dict, 'common.send.step2')}
  </button>
  <p class="hint two-step__note" role="status">{note}</p>
</div>

<style>
  .two-step {
    display: grid;
    gap: 0.5rem;
  }
  .two-step__note {
    min-height: 1.25rem;
  }
  .two-step :global(.two-step__done) {
    border-color: var(--accent-line);
    background: var(--accent-weak);
    color: var(--accent-strong);
  }
</style>
