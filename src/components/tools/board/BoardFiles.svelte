<script lang="ts" module>
  export type SavedFile = { name: string; size: number };
  /** Choosing what to save, giving it a password, saved, or a file that asks for its password. */
  export type FilesView = 'save' | 'lock' | 'sealed' | 'open';
</script>

<script lang="ts">
  import { tick, untrack } from 'svelte';
  import CopyButton from '../../CopyButton.svelte';
  import Icon from '../../Icon.svelte';
  import PassphraseField from '../../PassphraseField.svelte';
  import PasswordChecklist, { type PasswordRule } from '../../PasswordChecklist.svelte';
  import ToolStatus from '../ToolStatus.svelte';
  import BoardDialog from './BoardDialog.svelte';
  import Field from '../../ui/Field.svelte';
  import LockIcon from '../../ui/LockIcon.svelte';
  import MorphIcon from '../../ui/MorphIcon.svelte';
  import type { IconName } from '../../../lib/iconManifest';
  import { arrive } from '../../../lib/motion';
  import { formatBytes } from '../../../lib/transferProgress';
  import { t } from '../../../lib/t';

  type Kind = 'picture' | 'copy';

  interface Props {
    dict: Record<string, string>;
    locale: string;
    appMode?: boolean;
    open: boolean;
    view: FilesView;
    password: string;
    weakOk: boolean;
    fieldsEl: HTMLElement | undefined;
    rules: PasswordRule[];
    passwordError: string;
    error: string;
    busy: boolean;
    /** The locked file: the one just saved, or the one that waits for its password. */
    file: SavedFile | null;
    /** The password was right. */
    unlocked: boolean;
    generate: () => string;
    /** Saves a plain file and says what it was called. Nothing comes back when that failed. */
    onsave: (kind: Kind) => Promise<SavedFile | undefined> | SavedFile | undefined;
    onlock: () => void;
    onback: () => void;
    onretype: () => void;
    onsubmit: () => void;
    onclose: () => void;
  }

  let {
    dict, locale, appMode = false, open = $bindable(), view, password = $bindable(), weakOk = $bindable(), fieldsEl = $bindable(),
    rules, passwordError, error, busy, file, unlocked, generate, onsave, onlock, onback, onretype, onsubmit, onclose,
  }: Props = $props();

  const KINDS: { id: Kind; icon: IconName }[] = [{ id: 'picture', icon: 'image' }, { id: 'copy', icon: 'presentation' }];
  const TITLES = { save: 'title', lock: 'lockTitle', sealed: 'sealedTitle', open: 'openTitle' } as const;
  const ABOUT = { save: '', lock: 'lockText', sealed: 'sealedText', open: 'openText' } as const;
  const FOCUS = { save: '#board-file-locked', lock: '#board-file-lock', sealed: '.board-files__copy button', open: '#board-file-password' } as const;

  let saved = $state<Partial<Record<Kind, SavedFile>>>({});
  let working = $state<Kind | ''>('');
  let shut = $state(false);
  let body = $state<HTMLElement>();

  const receipt = (made: SavedFile) => `${made.name} · ${formatBytes(made.size, locale)}`;

  $effect(() => {
    if (!open) return;
    untrack(() => { saved = {}; });
  });

  let last: FilesView | '' = '';
  $effect(() => {
    const now = open ? view : '';
    untrack(() => {
      const before = last;
      last = now;
      if (!before || !now || before === now) return;
      void tick().then(() => {
        arrive(body, { x: now === 'save' ? -8 : 8 });
        document.querySelector<HTMLElement>(FOCUS[now])?.focus({ preventScroll: true });
      });
    });
  });

  // Drops once the row is on screen, so the shackle is seen moving.
  $effect(() => {
    shut = false;
    if (view !== 'sealed') return;
    const frame = requestAnimationFrame(() => { shut = true; });
    return () => cancelAnimationFrame(frame);
  });

  async function save(kind: Kind) {
    if (working) return;
    working = kind;
    try {
      const made = await onsave(kind);
      if (made) saved[kind] = made;
    } finally {
      working = '';
    }
  }
</script>

{#snippet lockedFile(locked: boolean)}
  {#if file}
    <div class="person board-files__file">
      <span class="icon-tile icon-tile--accent"><LockIcon {locked} size={20} /></span>
      <span class="person__text">
        <span class="person__name board-files__name font-mono">{file.name}</span>
        <span class="person__sub font-mono">{formatBytes(file.size, locale)} · AES-256-GCM</span>
      </span>
    </div>
  {/if}
{/snippet}

<BoardDialog
  bind:open
  {dict}
  {appMode}
  {busy}
  title={t(dict, `whiteboard.files.${TITLES[view]}`)}
  description={ABOUT[view] && t(dict, `whiteboard.files.${ABOUT[view]}`)}
  initialFocus={view === 'open' ? FOCUS.open : undefined}
  onsubmit={() => { if (view === 'lock' || view === 'open') onsubmit(); }}
  {onclose}
  actions={view === 'save' ? undefined : buttons}
>
  <div class="board-files" class:board-files--choose={view === 'save' && !appMode} class:board-files--app={appMode} bind:this={body}>
    {#if view === 'save'}
      <ul class="board-files__list">
        {#each KINDS as { id, icon } (id)}
          {@const made = saved[id]}
          <li>
            <button type="button" class="person" aria-busy={working === id || undefined} onclick={() => save(id)}>
              <span class="icon-tile"><Icon name={icon} size={20} /></span>
              <span class="person__text">
                <span class="person__name board-files__name">{t(dict, `whiteboard.files.${id}`)}</span>
                {#if made}<span class="person__sub board-files__receipt swap-in font-mono"><span>{made.name}</span><span>{formatBytes(made.size, locale)}</span></span>
                {:else}<span class="person__sub board-files__sub">{t(dict, `whiteboard.files.${id}Hint`)}</span>{/if}
              </span>
              {#if working === id}<span class="spinner" aria-hidden="true"></span>{:else}<MorphIcon done={!!made} name="download" />{/if}
            </button>
          </li>
        {/each}
        <li>
          <button type="button" id="board-file-locked" class="person" onclick={onlock}>
            <span class="icon-tile icon-tile--accent"><Icon name="lock" size={20} /></span>
            <span class="person__text">
              <span class="person__name board-files__name">{t(dict, 'whiteboard.files.locked')}</span>
              <span class="person__sub board-files__sub">{t(dict, 'whiteboard.files.lockedHint')}</span>
            </span>
            <Icon name="chevron-right" class="board-files__more" />
          </button>
        </li>
      </ul>
      <span class="sr-only" role="status">{Object.values(saved).map(receipt).join(', ')}</span>
    {:else if view === 'lock'}
      <div class="board-files__fields" bind:this={fieldsEl}>
        <Field label={t(dict, 'whiteboard.password')} id="board-file-new-password" required>
          {#snippet children(control)}
            <PassphraseField {dict} id={control.id} bind:value={password} describedby="wb-backup-pw-rules" invalid={!!passwordError} required disabled={busy} {generate} />
          {/snippet}
          {#snippet below()}
            <PasswordChecklist id="wb-backup-pw-rules" label={t(dict, 'common.passwordRules')} {rules} {dict} invalid={!!passwordError} reason={passwordError} filled={!!password.trim()} {password} bind:weakOk />
          {/snippet}
        </Field>
        {#if error}<ToolStatus tone="error">{error}</ToolStatus>{/if}
      </div>
    {:else if view === 'sealed'}
      {@render lockedFile(shut)}
    {:else}
      {@render lockedFile(!unlocked)}
      <div class="board-files__fields" bind:this={fieldsEl} oninput={onretype}>
        <Field label={t(dict, 'whiteboard.password')} id="board-file-password" error={passwordError} required>
          {#snippet children(control)}
            <PassphraseField {dict} mode="enter" id={control.id} bind:value={password} autocomplete="current-password" describedby={control['aria-describedby']} invalid={!!passwordError} required disabled={busy} />
          {/snippet}
        </Field>
        {#if error}<ToolStatus tone="error">{error}</ToolStatus>{/if}
      </div>
    {/if}
  </div>
</BoardDialog>

{#snippet buttons()}
  {#if view === 'sealed'}
    <button type="button" class={appMode ? 'app-sheet-btn app-sheet-btn--tonal' : 'btn-secondary'} onclick={() => { open = false; }}>{t(dict, 'common.done')}</button>
    <span class="board-files__copy"><CopyButton text={password} variant="primary" block label={t(dict, 'whiteboard.files.copyPassword')} copiedLabel={t(dict, 'common.copied')} /></span>
  {:else}
    <button type="button" class={appMode ? 'app-sheet-btn app-sheet-btn--tonal' : 'btn-secondary'} disabled={busy} onclick={view === 'lock' ? onback : () => { open = false; }}>{t(dict, view === 'lock' ? 'common.back' : 'rooms.cancel')}</button>
    <button type="submit" id="board-file-lock" class={appMode ? 'app-sheet-btn' : 'btn'} aria-busy={busy || undefined}><Icon name={view === 'lock' ? 'lock' : 'lock-open'} />{t(dict, view === 'lock' ? 'whiteboard.files.lockAction' : 'whiteboard.files.openAction')}</button>
  {/if}
{/snippet}

<style>
  .board-files,
  .board-files__fields {
    display: grid;
    gap: 1rem;
  }
  .board-files--choose { padding-block-end: max(1.25rem, env(safe-area-inset-bottom)); }
  .board-files__list {
    list-style: none;
    margin: 0;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    overflow: hidden;
    background: var(--surface);
  }
  .board-files__list > li + li { border-top: 1px solid var(--line-soft); }
  .board-files__list > li > .person { min-height: 4rem; }
  .board-files__sub,
  .board-files__name {
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .board-files__receipt {
    display: flex;
    flex-wrap: wrap;
    column-gap: 0.75rem;
  }
  .board-files__receipt > :first-child {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .board-files__list :global(:is(.morph, .board-files__more)) { flex: none; color: var(--muted); }
  .board-files__list :global(.morph--done) { color: var(--accent); }
  .board-files__file {
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
  }
  .board-files__copy {
    display: grid;
    flex: 1 1 auto;
  }
</style>
