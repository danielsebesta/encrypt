<script lang="ts">
  import { tick } from 'svelte';
  import Reel from '../ui/Reel.svelte';
  import { hop } from '../../lib/motion';
  import Icon from '../Icon.svelte';
  import { aliasGradient, aliasKey, aliasName, cleanNickname, newAlias, type Alias } from '../../lib/alias';
  import { t } from '../../lib/t';

  let { dict, alias = $bindable(), nick = $bindable('') }: { dict: Record<string, string>; alias: Alias; nick?: string } = $props();

  let input = $state<HTMLInputElement>();
  let typing = $state(Boolean(nick));
  const random = $derived(aliasName(dict, alias));

  function reroll() {
    typing = false;
    nick = '';
    alias = newAlias();
  }

  async function type() {
    typing = true;
    await tick();
    input?.focus();
  }

  function clean() {
    if (!input) return;
    const next = cleanNickname(input.value);
    if (next !== input.value) {
      const caret = cleanNickname(input.value.slice(0, input.selectionStart ?? undefined)).length;
      input.value = next;
      input.setSelectionRange(caret, caret);
    }
    nick = next;
  }
</script>

<div class="alias-picker">
  <span class="alias-picker__face" use:hop={aliasKey(alias)} style="background: {aliasGradient(alias, nick || random)}" aria-hidden="true"></span>
  {#if typing}
    <input class="input" bind:this={input} value={nick} oninput={(event) => { if (!(event as InputEvent).isComposing) clean(); }} oncompositionend={clean} placeholder={random} aria-label={t(dict, 'chat.yourName')} aria-describedby="alias-picker-hint" autocomplete="off" autocapitalize="words" spellcheck="false" enterkeyhint="go" />
  {:else}
    <p class="alias-picker__name" role="status"><Reel text={random} /></p>
  {/if}
  <div class="alias-picker__actions">
    <button type="button" class="btn-ghost btn-sm flush-start" onclick={reroll}><Icon name="dices" />{t(dict, 'chat.empty.reroll')}</button>
    {#if !typing}<button type="button" class="btn-ghost btn-sm flush-start" onclick={type}><Icon name="pencil" />{t(dict, 'common.setup.ownName')}</button>{/if}
  </div>
  {#if typing}<p id="alias-picker-hint" class="hint alias-picker__hint">{t(dict, 'chat.nicknameHint')}</p>{/if}
</div>
