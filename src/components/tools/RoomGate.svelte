<script lang="ts" module>
  export type GateState = 'unsupported' | 'changed' | 'locked' | 'full' | 'missing' | 'opening' | 'password';
</script>

<script lang="ts">
  import Icon from '../Icon.svelte';
  import Field from '../ui/Field.svelte';
  import ToolStatus from './ToolStatus.svelte';
  import { t } from '../../lib/t';

  interface Props {
    dict: Record<string, string>;
    kind: 'chat' | 'board';
    room: string;
    /** A board that does not exist asks for the password again, a chat does not. Only a chat can be `unsupported` or `changed`. */
    state: GateState;
    appMode?: boolean;
    password: string;
    /** The password input of a board, for the parent to focus. */
    field?: HTMLInputElement;
    error?: string;
    /** What is being waited for while opening. */
    note?: string;
    onsubmit: () => void;
    onretry: () => void;
    /** Leaves the room in the app, where there is no page to link to. */
    onleave: () => void;
    /** Present when a passkey can fill in the password. */
    onpasskey?: () => void;
  }

  let { dict, kind, room, state: gate, appMode = false, password = $bindable(), field = $bindable(), error = '', note = '', onsubmit, onretry, onleave, onpasskey }: Props = $props();

  const texts = $derived(kind === 'chat' ? 'chat' : 'whiteboard');

  function submit(event: SubmitEvent) {
    event.preventDefault();
    onsubmit();
  }
</script>

{#snippet chatSkeleton(caption: string)}
  <div class="app-skel-chat" role="status" aria-live="polite" aria-label={caption}>
    <div class="app-skel-chat__bar" aria-hidden="true">
      <span class="app-skel app-skel-chat__back"></span>
      <span class="app-skel app-skel--title"></span>
    </div>
    <div class="app-skel-chat__messages" aria-hidden="true">
      <div class="app-skel-chat__row">
        <span class="app-skel app-skel-chat__face"></span>
        <span class="app-skel app-skel-chat__bubble app-skel-chat__bubble--mid"></span>
      </div>
      <div class="app-skel-chat__row app-skel-chat__row--mine">
        <span class="app-skel app-skel-chat__bubble app-skel-chat__bubble--long"></span>
      </div>
      <div class="app-skel-chat__row">
        <span class="app-skel app-skel-chat__face"></span>
        <span class="app-skel app-skel-chat__bubble app-skel-chat__bubble--long"></span>
      </div>
      <div class="app-skel-chat__row app-skel-chat__row--mine">
        <span class="app-skel app-skel-chat__bubble app-skel-chat__bubble--short"></span>
      </div>
      <div class="app-skel-chat__row">
        <span class="app-skel app-skel-chat__face"></span>
        <span class="app-skel app-skel-chat__bubble app-skel-chat__bubble--mid"></span>
      </div>
    </div>
    <p class="app-skel-chat__caption">{caption}</p>
  </div>
{/snippet}

{#snippet glyph(name: 'search' | 'lock' | 'users' | 'lock-keyhole')}
  {#if appMode}<span class="app-state-glyph" aria-hidden="true"><Icon {name} size={20} /></span>{/if}
{/snippet}

{#if kind === 'chat'}
  {#if gate === 'opening' && appMode}
    {@render chatSkeleton(note || t(dict, `${texts}.opening`))}
  {:else}
    <div class="chat-center">
      {#if gate === 'opening'}
        <p class="status status--busy" class:max-w-xs={!!note} role="status">{note || t(dict, 'common.working')}</p>
      {:else if gate === 'password'}
        <div class="stack max-w-xs w-full">
          <div class="text-center space-y-2">
            {@render glyph('lock-keyhole')}
            <h2 class="text-base font-bold text-text">{t(dict, `${texts}.roomRequiresPassword`)}</h2>
            <p id="chat-password-hint" class="hint">{t(dict, `${texts}.roomPasswordHint`)}</p>
          </div>
          <form class="stack" novalidate onsubmit={submit}>
            {#if onpasskey}
              <button type="button" class="btn btn-block" onclick={onpasskey}>{t(dict, 'rooms.unlock')}</button>
            {/if}
            <div class="field">
              <label class="label" class:sr-only={appMode} for="chat-password">{t(dict, `${texts}.password`)}</label>
              <input
                id="chat-password"
                type="password"
                class="input w-full"
                aria-invalid={error ? 'true' : undefined}
                aria-describedby={error ? 'chat-password-error chat-password-hint' : 'chat-password-hint'}
                placeholder={t(dict, `${texts}.roomPasswordPlaceholder`)}
                bind:value={password}
                autocomplete="off"
                data-lpignore="true"
                data-1p-ignore
                data-bwignore="true"
              />
              {#if error}
                <p id="chat-password-error" class="field-error" role="alert">{error}</p>
              {/if}
            </div>
            <button type="submit" class={onpasskey ? 'btn-secondary btn-block' : 'btn btn-block'}>{t(dict, `${texts}.enterRoom`)}</button>
          </form>
        </div>
      {:else}
        <div class="space-y-4 max-w-xs w-full text-center">
          {#if gate === 'unsupported'}
            {@render glyph('search')}
            <p class="status status--error" role="alert">{t(dict, `${texts}.unsupportedBrowser`)}</p>
          {:else if gate === 'changed'}
            {@render glyph('search')}
            <p class="status status--error" role="alert">{t(dict, `${texts}.configChanged`)}</p>
            <p class="hint">{t(dict, `${texts}.configChangedDetail`)}</p>
            {#if appMode}
              <button type="button" class="btn-secondary btn-block" onclick={onleave}>{t(dict, 'common.back')}</button>
            {:else}
              <a class="btn-secondary btn-block" href="/chat">{t(dict, `${texts}.newChat`)}</a>
            {/if}
          {:else if gate === 'missing'}
            {@render glyph('search')}
            <h2 class="text-base font-bold text-text">{t(dict, `${texts}.roomMissing`)}</h2>
            <p class="hint">{t(dict, `${texts}.roomMissingDetail`)}</p>
            {#if appMode}
              <button type="button" class="btn btn-block" onclick={onleave}>{t(dict, 'common.back')}</button>
            {:else}
              <a class="btn btn-block" href={`/chat?room=${encodeURIComponent(room)}`}>{t(dict, `${texts}.roomMissingCreate`)}</a>
            {/if}
            <button type="button" class="btn-secondary btn-block" onclick={onretry}>{t(dict, `${texts}.tryAgain`)}</button>
          {:else}
            {@render glyph(gate === 'locked' ? 'lock' : 'users')}
            <p class="status {gate === 'locked' ? 'status--warn' : 'status--error'}" role="alert">{gate === 'locked' ? t(dict, 'common.roomLock.outTitle') : t(dict, `${texts}.roomFull`)}</p>
            <p class="hint">{gate === 'locked' ? t(dict, 'common.roomLock.outDetail') : t(dict, `${texts}.roomFullDetail`)}</p>
            <button type="button" class="btn btn-block" onclick={onretry}>{t(dict, `${texts}.roomFullRetry`)}</button>
            {#if appMode}
              <button type="button" class="btn-secondary btn-block" onclick={onleave}>{t(dict, 'common.back')}</button>
            {/if}
          {/if}
        </div>
      {/if}
    </div>
  {/if}
{:else}
  <div class="wb-center">
    {#if gate === 'opening'}
      <div class="space-y-2 text-center" role="status" aria-live="polite">
        <span class="spinner" aria-hidden="true"></span>
        <p class="hint">{note}</p>
      </div>
    {:else if gate === 'password' || gate === 'missing'}
      <form class="stack w-full max-w-xs" novalidate onsubmit={submit}>
        <div class="space-y-2 text-center">
          {@render glyph('lock-keyhole')}
          <h2 class="text-base font-bold text-text">{t(dict, `${texts}.roomRequiresPassword`)}</h2>
          <p class="hint">{t(dict, `${texts}.roomPasswordHint`)}</p>
        </div>
        {#if gate === 'missing'}
          <ToolStatus tone="warn">{t(dict, `${texts}.boardMissing`)}</ToolStatus>
          {#if appMode}
            <button type="button" class="btn-secondary btn-block" onclick={onleave}>{t(dict, 'common.back')}</button>
          {:else}
            <a class="btn-secondary btn-block" href={`/whiteboard?name=${encodeURIComponent(room)}`}>{t(dict, `${texts}.boardMissingCreate`)}</a>
          {/if}
        {/if}
        <Field label={t(dict, `${texts}.password`)} hideLabel={appMode} {error}>
          {#snippet children(control)}
            <input
              {...control}
              bind:this={field}
              type="password"
              class="input w-full"
              placeholder={t(dict, `${texts}.roomPasswordPlaceholder`)}
              bind:value={password}
              autocomplete="off"
              data-lpignore="true"
              data-1p-ignore
              data-bwignore="true"
            />
          {/snippet}
        </Field>
        <button type="submit" class="btn btn-block">{t(dict, `${texts}.enterRoom`)}</button>
      </form>
    {:else}
      <div class="stack w-full max-w-xs text-center">
        {@render glyph(gate === 'locked' ? 'lock' : 'users')}
        <ToolStatus tone={gate === 'locked' ? 'warn' : 'error'}>{gate === 'locked' ? t(dict, 'common.roomLock.outTitle') : t(dict, `${texts}.roomFull`)}</ToolStatus>
        <p class="hint">{gate === 'locked' ? t(dict, 'common.roomLock.outDetail') : t(dict, `${texts}.roomFullDetail`)}</p>
        <button type="button" class="btn btn-block" onclick={onretry}>{t(dict, `${texts}.roomFullRetry`)}</button>
        {#if appMode}
          <button type="button" class="btn-secondary btn-block" onclick={onleave}>{t(dict, 'common.back')}</button>
        {/if}
      </div>
    {/if}
  </div>
{/if}

<style>
  .chat-center,
  .wb-center {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .chat-center { padding: 2rem; }
  .wb-center { padding: 2rem 1rem; }
</style>
