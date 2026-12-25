<script lang="ts">
  import { t } from '../../../lib/t';
  import { aliasGradient, aliasKey, aliasName, type Alias } from '../../../lib/alias';
  import { hop } from '../../../lib/motion';
  import Icon from '../../Icon.svelte';
  import Field from '../../ui/Field.svelte';
  import FormActions from '../../ui/FormActions.svelte';
  import Reel from '../../ui/Reel.svelte';

  interface Props {
    dict: Record<string, string>;
    name: string;
    alias: Alias;
    /** The picture being tried on while the form is open. */
    draft: Alias;
    code: string;
    editing: boolean;
    value: string;
    error: string;
    input: HTMLInputElement | null;
    onedit: () => void;
    oncancel: () => void;
    onsave: () => void;
    onroll: () => void;
  }

  let {
    dict, name, alias, draft, code, editing, value = $bindable(), error, input = $bindable(), onedit, oncancel, onsave, onroll,
  }: Props = $props();

  const typed = $derived(value.trim());
</script>

<section class="chat-me room-me" aria-label={t(dict, 'chat.yourProfile')}>
  {#if editing}
    <form class="room-me__form" novalidate onsubmit={(e) => { e.preventDefault(); onsave(); }}>
      <div class="room-me__face">
        <span class="avatar chat-avatar" use:hop={aliasKey(draft)} style="background: {aliasGradient(draft, typed || aliasName(dict, draft))}" aria-hidden="true"></span>
        <button type="button" class="btn-secondary btn-sm" onclick={onroll}><Icon name="dices" />{t(dict, 'chat.rerollAvatar')}</button>
      </div>
      <Field label={t(dict, 'chat.yourName')} hint={t(dict, 'chat.nicknameHint')} {error} id="chat-me-input" optional={t(dict, 'common.optional')}>
        {#snippet children(control)}
          <input class="input" bind:this={input} bind:value maxlength="24" placeholder={t(dict, 'common.ifEmpty').replace('{name}', aliasName(dict, draft))} autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" {...control} onkeydown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); oncancel(); } }} />
        {/snippet}
      </Field>
      <FormActions back={t(dict, 'chat.cancel')} onback={oncancel}>
        <button type="submit" class="btn">{t(dict, 'chat.nicknameSave')}</button>
      </FormActions>
    </form>
  {:else}
    <div class="person">
      <span class="avatar chat-avatar" use:hop={aliasKey(alias)} style="background: {aliasGradient(alias, name)}" aria-hidden="true"></span>
      <div class="person__text">
        <p class="person__name"><Reel text={name} /> <span class="room-me__you">· {t(dict, 'chat.you')}</span></p>
        {#if code}<p class="person__sub room-me__code"><span class="room-me__mark">{t(dict, 'chat.keyCode')}</span> <span class="room-me__emoji">{code}</span></p>{/if}
      </div>
      <button type="button" class="btn-ghost btn-icon" aria-label={t(dict, 'chat.changeName')} title={t(dict, 'chat.changeName')} onclick={onedit}><Icon name="pencil" size={20} /></button>
    </div>
  {/if}
</section>

<style>
  .room-me {
    container-type: inline-size;
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
  }
  .room-me__form {
    display: grid;
    gap: 1rem;
    padding: 0.75rem;
  }
  .room-me__face {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }
  .person__name,
  .person__sub { margin: 0; }
  .person { padding-inline-end: 0.25rem; }
  .room-me__you {
    font-weight: 400;
    color: var(--muted);
  }
  .room-me__code {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    min-height: 1.25rem;
  }
  .room-me__emoji {
    font-size: 0.875rem;
    letter-spacing: 0.06em;
  }
  @container (max-width: 20rem) {
    .room-me__mark {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
  }
</style>
