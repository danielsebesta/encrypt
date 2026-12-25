<script lang="ts">
  import { haptic } from '../../lib/haptics';
  import { hapticTap } from '../../lib/hapticTap';
  import { tick, untrack } from 'svelte';
  import { List, ListItem, Sheet } from 'konsta/svelte';
  import { t } from '../../lib/t';
  import { arrive } from '../../lib/motion';
  import Icon from '../Icon.svelte';
  import ChatVoiceRecorder from './ChatVoiceRecorder.svelte';
  import LockIcon from '../ui/LockIcon.svelte';
  import MorphIcon from '../ui/MorphIcon.svelte';
  import { menu } from '../ui/menu';
  import type { VoiceRecording } from '../../lib/voiceMessage';
  import type { SchedulePreset } from '../../lib/chatSchedule';

  let {
    dict,
    connected,
    verified,
    allowQueue = false,
    appMode = false,
    inputText = $bindable(''),
    inputEl = $bindable<HTMLInputElement | HTMLTextAreaElement | undefined>(undefined),
    fileInputEl = $bindable<HTMLInputElement | undefined>(undefined),
    composerMenuOpen = $bindable(false),
    voiceRecording = $bindable(false),
    onceEnabled = $bindable(false),
    scheduleMenuOpen = $bindable(false),
    hasReply = false,
    schedulePresets = [],
    fileLimits = '',
    onsend,
    ontyping,
    onchoosefile,
    oncreatewhiteboard,
    onfileselect,
    onvoicerecorded,
    onvoiceerror,
    onclearreply,
    onschedule,
    emojiOpen = false,
    onemoji,
  }: {
    dict: Record<string, string>;
    connected: boolean;
    verified: boolean;
    allowQueue?: boolean;
    appMode?: boolean;
    inputText?: string;
    inputEl?: HTMLInputElement | HTMLTextAreaElement;
    fileInputEl?: HTMLInputElement;
    composerMenuOpen?: boolean;
    voiceRecording?: boolean;
    onceEnabled?: boolean;
    scheduleMenuOpen?: boolean;
    hasReply?: boolean;
    schedulePresets?: SchedulePreset[];
    /** How big a file may be and how long it is kept, in words. */
    fileLimits?: string;
    onsend: () => void;
    ontyping: () => void;
    onchoosefile: () => void;
    oncreatewhiteboard: () => void;
    onfileselect: (e: Event) => void;
    onvoicerecorded: (recording: VoiceRecording) => void;
    onvoiceerror: (message: string) => void;
    onclearreply: () => void;
    onschedule: (offsetMs: number) => void;
    emojiOpen?: boolean;
    onemoji?: (anchor: HTMLElement) => void;
  } = $props();

  const LINES = 6;
  const SECOND_TAP_MS = 500;

  let recorder = $state<ReturnType<typeof ChatVoiceRecorder>>();
  let voiceSupported = $state(true);
  let slotEl = $state<HTMLButtonElement>();
  let scrolled = $state(false);
  let sealed = $state(false);
  let keepFocus = false;
  let turnedAt = 0;

  const closed = $derived(!connected && !allowQueue);
  const hasText = $derived(Boolean(inputText.trim()));
  const sends = $derived(voiceRecording || hasText || !voiceSupported);
  const slotLabel = $derived(t(dict, voiceRecording ? 'chat.voiceStop' : sends ? 'chat.send' : 'chat.voiceRecord'));

  $effect(() => {
    if (!sends) turnedAt = performance.now();
  });
  $effect(() => {
    const on = onceEnabled;
    const frame = requestAnimationFrame(() => { sealed = on; });
    return () => cancelAnimationFrame(frame);
  });

  function presetLabel(id: string): string {
    return t(dict, `chat.schedule.${id}`);
  }

  function closeMenus() {
    composerMenuOpen = false;
    scheduleMenuOpen = false;
  }

  /** Up to six whole lines, so the first one on screen is never cut in half. */
  function fit(el: HTMLTextAreaElement | null | undefined) {
    if (!(el instanceof HTMLTextAreaElement) || !el.isConnected) return;
    const cs = getComputedStyle(el);
    const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const inset = cs.boxSizing === 'content-box' ? pad : 0;
    const most = parseFloat(cs.lineHeight) * LINES + pad - inset;
    const before = el.offsetHeight - inset;
    el.style.transition = 'none';
    el.style.height = 'auto';
    const natural = el.scrollHeight - inset;
    const next = Math.min(natural, most);
    el.style.height = `${before}px`;
    void el.offsetHeight;
    el.style.transition = '';
    el.style.height = `${next}px`;
    el.style.overflowY = natural > most + 1 ? 'auto' : 'hidden';
    scrolled = natural > most + 1 && el.scrollTop > 0;
  }

  function oninputText(e: Event) {
    fit(e.currentTarget as HTMLTextAreaElement);
    ontyping();
  }

  function onkeyComposer(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); onsend(); }
    else if (e.key === 'Escape' && hasReply) onclearreply();
  }

  function pressSlot(e: MouseEvent) {
    if (voiceRecording) { void recorder?.stop(); return; }
    if (sends) {
      if (appMode) haptic('light');
      const keep = keepFocus || document.activeElement === inputEl || e.detail === 0;
      keepFocus = false;
      if (keep) inputEl?.focus();
      if (!hasText) { inputEl?.focus(); return; }
      onsend();
      if (keep) setTimeout(() => inputEl?.focus(), 60);
      return;
    }
    // Sending turns the button back into a microphone, and the second tap of a double tap must not start a recording.
    if (performance.now() - turnedAt < SECOND_TAP_MS) return;
    closeMenus();
    void recorder?.start();
  }

  let attachBtnEl: HTMLButtonElement | undefined = $state();
  let attachMenuRoot: HTMLDivElement | undefined = $state();
  let scheduleItemEl: HTMLButtonElement | undefined = $state();
  let scheduleGroupEl: HTMLDivElement | undefined = $state();
  let attachMenuWasOpen = false;

  function openSchedule() {
    scheduleMenuOpen = true;
    void tick().then(() => (appMode
      ? attachMenuRoot?.querySelectorAll<HTMLElement>('.chat-attach-sheet button')[1]
      : scheduleGroupEl?.querySelector<HTMLElement>('[role="menuitem"]'))?.focus());
  }

  function closeSchedule() {
    scheduleItemEl?.focus();
    scheduleMenuOpen = false;
  }

  function onScheduleItemKeys(e: KeyboardEvent) {
    if (scheduleMenuOpen && (e.key === 'Escape' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      e.stopPropagation();
      closeSchedule();
      return;
    }
    if (e.key !== 'ArrowRight' || scheduleMenuOpen || !hasText) return;
    e.preventDefault();
    openSchedule();
  }

  function onScheduleGroupKeys(e: KeyboardEvent) {
    if (e.key !== 'ArrowLeft' && e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    closeSchedule();
  }

  function onAttachMenuFocusout(e: FocusEvent) {
    // In the sheet of the app the pressed row leaves the page with its focus. The backdrop and Back close the sheet there.
    if (appMode && !e.relatedTarget) return;
    if (composerMenuOpen && !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) closeMenus();
  }

  $effect(() => {
    const wasOpen = attachMenuWasOpen;
    attachMenuWasOpen = composerMenuOpen;
    if (!appMode) return;
    if (!composerMenuOpen) {
      if (wasOpen) attachBtnEl?.focus();
      return;
    }
    void tick().then(() => {
      attachMenuRoot?.querySelector<HTMLElement>('.chat-attach-sheet button:not([disabled])')?.focus();
    });
  });
  $effect(() => {
    void inputText;
    const el = untrack(() => inputEl);
    queueMicrotask(() => fit(el as HTMLTextAreaElement));
  });
</script>

{#snippet attachMenu()}
  <div class="chat-attach-menu" bind:this={attachMenuRoot} onfocusout={onAttachMenuFocusout}>
    <button
      type="button"
      class={appMode ? 'chat-attach-btn' : 'btn-ghost btn-icon'}
      class:chat-attach-btn--active={composerMenuOpen}
      bind:this={attachBtnEl}
      use:hapticTap
      onclick={() => { composerMenuOpen = !composerMenuOpen; scheduleMenuOpen = false; }}
      disabled={closed}
      aria-haspopup="menu"
      aria-expanded={composerMenuOpen}
      aria-label={t(dict, 'chat.addMenu')}
      title={t(dict, 'chat.addMenu')}
    >
      <Icon name="plus" size={20} class="chat-attach-plus" />
    </button>
    {#if composerMenuOpen && !appMode}
      <div
        class="menu menu--open chat-attach-dropdown"
        role="menu"
        tabindex="-1"
        aria-label={t(dict, 'chat.addMenu')}
        use:menu={{ open: composerMenuOpen, onclose: closeMenus, trigger: attachBtnEl }}
      >
        <button type="button" class="menu__item" role="menuitem" onclick={() => { closeMenus(); onchoosefile(); }}>
          <Icon name="file" />
          <span class="chat-attach-text">{t(dict, 'chat.uploadFile')}<span class="chat-attach-sub">{fileLimits}</span></span>
        </button>
        <button type="button" class="menu__item" role="menuitem" onclick={() => { closeMenus(); oncreatewhiteboard(); }} disabled={!verified}>
          <Icon name="presentation" />
          <span class="chat-attach-text">{t(dict, 'chat.createWhiteboard')}</span>
        </button>
        {#if onemoji}
          <button type="button" class="menu__item chat-attach-emoji" role="menuitem" onclick={() => { closeMenus(); if (attachBtnEl) onemoji(attachBtnEl); }}>
            <Icon name="smile" />
            <span class="chat-attach-text">{t(dict, 'emoji.label')}</span>
          </button>
        {/if}
        <div class="menu__sep" role="separator"></div>
        <button type="button" class="menu__item" role="menuitemcheckbox" aria-checked={onceEnabled} title={t(dict, 'chat.onceHint')} onclick={() => { onceEnabled = !onceEnabled; }}>
          <LockIcon locked={onceEnabled} />
          <span class="chat-attach-text">{t(dict, 'chat.once')}</span>
          <span class="menu__switch" aria-hidden="true"></span>
        </button>
        <button
          type="button"
          class="menu__item"
          role="menuitem"
          aria-expanded={scheduleMenuOpen}
          aria-controls="chat-schedule-menu"
          bind:this={scheduleItemEl}
          disabled={!hasText}
          onkeydown={onScheduleItemKeys}
          onclick={() => { if (scheduleMenuOpen) scheduleMenuOpen = false; else openSchedule(); }}
        >
          <Icon name="clock" />
          <span class="chat-attach-text">{t(dict, 'chat.schedule')}{#if !hasText}<span class="chat-attach-sub">{t(dict, 'chat.scheduleEmpty')}</span>{/if}</span>
          {#if hasText}<Icon name={scheduleMenuOpen ? 'chevron-up' : 'chevron-down'} />{/if}
        </button>
        {#if scheduleMenuOpen}
          <div class="chat-attach-submenu" role="group" id="chat-schedule-menu" aria-label={t(dict, 'chat.schedule')} bind:this={scheduleGroupEl} onkeydown={onScheduleGroupKeys}>
            {#each schedulePresets as preset (preset.id)}
              <button type="button" class="menu__item" role="menuitem" onclick={() => { closeMenus(); onschedule(preset.offsetMs); }}>
                <span>{presetLabel(preset.id)}</span>
              </button>
            {/each}
          </div>
        {/if}
      </div>
    {/if}
    {#if appMode}
      <Sheet opened={composerMenuOpen} inert={!composerMenuOpen} role="dialog" aria-modal="true" aria-label={t(dict, 'chat.addMenu')} onBackdropClick={closeMenus} class="chat-attach-sheet app-sheet pb-[env(safe-area-inset-bottom)]">
        <div class="app-sheet__handle"></div>
        <List strongIos insetIos class="mt-2! mb-3!">
          {#if !scheduleMenuOpen}
            <ListItem link linkComponent="button" linkProps={{ type: 'button' }} chevron={false} title={t(dict, 'chat.uploadFile')} subtitle={fileLimits} onClick={() => { closeMenus(); onchoosefile(); }}>
              {#snippet media()}
                <span class="attach-badge attach-badge--file"><Icon name="file" size={20} /></span>
              {/snippet}
            </ListItem>
            <ListItem link linkComponent="button" linkProps={{ type: 'button', disabled: !verified }} chevron={false} title={t(dict, 'chat.createWhiteboard')} onClick={() => { closeMenus(); oncreatewhiteboard(); }}>
              {#snippet media()}
                <span class="attach-badge attach-badge--board"><Icon name="pen-tool" size={20} /></span>
              {/snippet}
            </ListItem>
            <ListItem link linkComponent="button" linkProps={{ type: 'button', role: 'switch', 'aria-checked': onceEnabled }} chevron={false} title={t(dict, 'chat.once')} onClick={() => { onceEnabled = !onceEnabled; }}>
              {#snippet media()}
                <span class="attach-badge attach-badge--once"><LockIcon locked={onceEnabled} size={20} /></span>
              {/snippet}
              {#snippet after()}<span class="menu__switch" aria-hidden="true"></span>{/snippet}
            </ListItem>
            <ListItem link chevronMaterial={false} chevron={hasText} class={hasText ? '' : 'chat-attach-off'} linkComponent="button" linkProps={{ type: 'button', disabled: !hasText }} title={t(dict, 'chat.schedule')} subtitle={hasText ? undefined : t(dict, 'chat.scheduleEmpty')} onClick={openSchedule}>
              {#snippet media()}
                <span class="attach-badge attach-badge--schedule"><Icon name="clock" size={20} /></span>
              {/snippet}
            </ListItem>
          {:else}
            <ListItem link linkComponent="button" linkProps={{ type: 'button' }} chevron={false} title={t(dict, 'chat.schedule')} onClick={() => { scheduleMenuOpen = false; }}>
              {#snippet media()}
                <Icon name="chevron-left" size={20} />
              {/snippet}
            </ListItem>
            {#each schedulePresets as preset (preset.id)}
              <ListItem link linkComponent="button" linkProps={{ type: 'button' }} chevron={false} title={presetLabel(preset.id)} onClick={() => { closeMenus(); onschedule(preset.offsetMs); }} />
            {/each}
          {/if}
        </List>
      </Sheet>
    {/if}
  </div>
{/snippet}

{#snippet field()}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class={appMode ? 'app-composer__field' : 'input chat-field'}
    class:chat-field--once={onceEnabled}
    class:chat-field--scrolled={scrolled}
    onpointerdown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); inputEl?.focus(); } }}
  >
    <textarea
      id="chat-compose-input"
      class={appMode ? 'app-composer__input' : 'chat-input-field'}
      name="encrypt-chat-compose"
      aria-label={t(dict, 'chat.messagePlaceholder')}
      placeholder={t(dict, 'chat.messagePlaceholder')}
      bind:value={inputText}
      bind:this={inputEl}
      oninput={oninputText}
      onkeydown={onkeyComposer}
      onfocus={closeMenus}
      onscroll={(e) => { scrolled = e.currentTarget.scrollTop > 0; }}
      disabled={closed}
      autocomplete="off"
      autocorrect="on"
      autocapitalize="sentences"
      spellcheck="true"
      enterkeyhint="send"
      inputmode="text"
      data-form-type="other"
      data-lpignore="true"
      data-1p-ignore
      data-bwignore
      rows="1"
    ></textarea>
    {#if onemoji}
      <button
        type="button"
        class={appMode ? 'app-composer__emoji' : 'btn-ghost btn-sm btn-icon chat-emoji-btn'}
        class:chat-emoji-btn--active={emojiOpen}
        use:hapticTap
        aria-label={t(dict, 'emoji.label')}
        title={t(dict, 'emoji.label')}
        aria-haspopup="dialog"
        aria-expanded={emojiOpen}
        disabled={closed}
        onpointerdown={(e) => e.preventDefault()}
        onclick={(e) => onemoji?.(e.currentTarget)}
      >
        <Icon name="smile" size={20} />
      </button>
    {/if}
  </div>
{/snippet}

{#snippet row()}
  {#if !voiceRecording}
    {@render attachMenu()}
    {@render field()}
  {/if}
  <ChatVoiceRecorder
    bind:this={recorder}
    {dict}
    {appMode}
    bind:recording={voiceRecording}
    bind:supported={voiceSupported}
    onrecorded={onvoicerecorded}
    onerror={onvoiceerror}
    onend={() => { turnedAt = performance.now(); slotEl?.focus({ preventScroll: true }); }}
  />
  <button
    type="button"
    bind:this={slotEl}
    class={appMode ? 'chat-send-btn app-composer__slot' : sends ? 'btn btn-icon' : 'btn-ghost btn-icon'}
    class:chat-send-btn--ready={appMode && (voiceRecording || hasText)}
    data-waiting={!appMode && sends && !hasText && !voiceRecording ? '' : undefined}
    aria-label={slotLabel}
    title={slotLabel}
    use:hapticTap
    onmousedown={(e) => e.preventDefault()}
    onpointerdown={() => { keepFocus = document.activeElement === inputEl; }}
    onclick={pressSlot}
    disabled={closed || (!sends && !verified)}
  >
    <MorphIcon done={sends} name="mic" to="send" />
  </button>
{/snippet}

<div class="chat-input" class:chat-input--site={!appMode}>
  <input id="chat-file" type="file" multiple class="sr-only" tabindex="-1" aria-label={t(dict, 'chat.uploadFile')} bind:this={fileInputEl} onchange={onfileselect} />
  {#if onceEnabled}
    <div class="chat-once-bar" class:app-composer__bar={appMode} role="status" title={t(dict, 'chat.onceHint')} {@attach (node) => arrive(node, { y: 4 })}>
      <LockIcon locked={sealed} />
      <span class="chat-once-bar__text">{t(dict, 'chat.once')}</span>
      <button type="button" class="btn-ghost btn-sm btn-icon" aria-label={t(dict, 'chat.onceOff')} title={t(dict, 'chat.onceOff')} onclick={() => { onceEnabled = false; inputEl?.focus(); }}>
        <Icon name="x" />
      </button>
    </div>
  {/if}
  {#if appMode}
    <div class="app-composer">{@render row()}</div>
  {:else}
    {@render row()}
  {/if}
</div>

<style>
  .chat-input {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 0.5rem;
    padding: 0.75rem var(--chat-pad);
    border-top: 1px solid var(--line-soft);
  }
  @media (max-width: 639px) {
    .chat-input { padding-block: 0.5rem; }
  }
  /* Beside a call the talk can be very narrow. The words keep their room, and emoji move into the menu. */
  .chat-input--site { container: composer / inline-size; border-top: 0; }
  .chat-input--site .chat-once-bar { padding-inline-end: var(--note-end); }
  .chat-attach-dropdown .chat-attach-emoji { display: none; }
  @container composer (max-width: 17.5rem) {
    .chat-field .chat-emoji-btn { display: none; }
    .chat-attach-dropdown .chat-attach-emoji { display: flex; }
    .chat-field { margin-inline: -0.375rem; }
  }
  .chat-field {
    position: relative;
    flex: 1 1 0;
    display: flex;
    align-items: flex-end;
    width: auto;
    padding: 0 3px 0 0;
    cursor: text;
  }
  .chat-field:has(.chat-input-field:focus) {
    border-color: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent), 0 0 0 3px var(--ring);
    transition: border-color var(--duration-fast) var(--ease-out), box-shadow var(--duration-fast) var(--ease-out);
  }
  .chat-field--once { border-color: var(--accent-line); }
  .chat-field--scrolled::before {
    content: "";
    position: absolute;
    inset: 6px 0.75rem auto;
    height: 1px;
    background: var(--line);
  }
  .chat-input-field {
    flex: 1;
    min-width: 0;
    height: 1.5rem;
    margin-block: 7px;
    margin-inline-start: 0.75rem;
    padding: 0;
    border: 0;
    outline: none;
    background: transparent;
    color: inherit;
    font-size: 1rem;
    line-height: 1.5rem;
    resize: none;
    overflow-y: hidden;
    scrollbar-width: thin;
    transition: height var(--duration-fast) var(--ease-out);
  }
  .chat-input-field::placeholder { color: var(--placeholder); }
  .chat-field .chat-emoji-btn {
    flex: none;
    margin-block: 3px;
  }
  .chat-field .chat-emoji-btn.chat-emoji-btn--active {
    --btn-fg: var(--accent);
    background: transparent;
  }
  @media (pointer: coarse) {
    .chat-field { padding-inline-end: 0; }
    .chat-input-field { margin-block: 9px; }
    .chat-field .chat-emoji-btn { margin-block: -1px; }
  }
  @media (forced-colors: active) {
    .chat-field:has(.chat-input-field:focus) { outline: 2px solid Highlight; }
  }

  .chat-once-bar {
    flex: 1 0 100%;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 2rem;
    padding-inline-start: 0.75rem;
    border-radius: var(--radius-md);
    background: var(--accent-weak);
    color: var(--accent-strong);
    font-size: 0.875rem;
    line-height: 1.25rem;
    font-weight: 500;
  }
  .chat-once-bar__text { flex: 1; min-width: 0; }
  .chat-once-bar .btn-ghost { --btn-fg: var(--accent-strong); }

  .chat-attach-menu {
    position: relative;
    flex-shrink: 0;
  }
  .chat-input--site :global(.chat-attach-plus) { transition: rotate var(--duration-spring) var(--ease-spring); }
  .chat-input--site :global([aria-expanded="true"] > .chat-attach-plus) { rotate: 45deg; }
  .chat-attach-dropdown {
    --menu-from: 0.25rem;
    top: auto;
    bottom: calc(100% + 0.5rem);
    margin: 0;
    width: max-content;
    min-width: min(17rem, calc(100vw - 2rem));
    max-width: min(22rem, calc(100vw - 2rem));
    max-height: min(70dvh, 28rem);
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .chat-attach-dropdown .menu__item { width: 100%; }
  .chat-attach-text {
    flex: 1;
    min-width: 0;
    display: grid;
  }
  .chat-attach-sub {
    font-size: 0.75rem;
    font-weight: 400;
    line-height: 1rem;
    color: var(--muted);
  }
  .chat-attach-submenu {
    display: grid;
    gap: 0.125rem;
    margin-inline-start: 1.25rem;
    padding-inline-start: 0.5rem;
    border-inline-start: 1px solid var(--line);
  }
  .chat-attach-menu :global(.chat-attach-off :is(.attach-badge, button > div > div:first-child > div:first-child)) { opacity: 0.38; }
</style>
