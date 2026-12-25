<script lang="ts">
  import type { Snippet } from 'svelte';
  import { ListItem, MenuList, MenuListItem, Popover } from 'konsta/svelte';
  import Icon from '../../Icon.svelte';
  import Modal from '../../Modal.svelte';
  import PasswordChecklist from '../../PasswordChecklist.svelte';
  import ToolStatus from '../ToolStatus.svelte';
  import Field from '../../ui/Field.svelte';
  import { menu } from '../../ui/menu';
  import { t } from '../../../lib/t';

  type Rules = { ok: boolean; label: string }[];
  type Action = () => unknown;

  interface Props {
    dict: Record<string, string>;
    appMode?: boolean;
    open: boolean;
    /** The button in the bar that opens the menu. It stays with the bar. */
    trigger: HTMLElement | undefined;
    shapeCount: number;
    entryCount: number;
    gridOn: boolean;
    isFullscreen: boolean;
    fullscreenSupported: boolean;
    backupMode: 'export' | 'import';
    backupOpen: boolean;
    backupPassword: string;
    backupPasswordConfirm: string;
    backupWeakOk: boolean;
    backupFieldsEl: HTMLElement | undefined;
    backupPasswordRules: Rules;
    backupPasswordError: string;
    backupRules: Rules;
    backupConfirmError: string;
    backupError: string;
    backupBusy: boolean;
    clearConfirmOpen: boolean;
    commands: Record<
      | 'exportPng' | 'exportBoard' | 'chooseEncryptedExport' | 'chooseImport' | 'chooseEncryptedImport' | 'zoomFit' | 'toggleGrid' | 'toggleFullscreen' | 'clearAll'
      | 'confirmBackupPassword' | 'closeBackupDialog' | 'retypeBackupPassword' | 'confirmClear' | 'closeClear',
      Action
    >;
    /** The row that saves the board. The board draws it, so its password never comes here. */
    saveRoom: Snippet<['menu' | 'konsta']>;
  }

  let {
    dict,
    appMode = false,
    open = $bindable(),
    trigger,
    shapeCount,
    entryCount,
    gridOn,
    isFullscreen,
    fullscreenSupported,
    backupMode,
    backupOpen = $bindable(),
    backupPassword = $bindable(),
    backupPasswordConfirm = $bindable(),
    backupWeakOk = $bindable(),
    backupFieldsEl = $bindable(),
    backupPasswordRules,
    backupPasswordError,
    backupRules,
    backupConfirmError,
    backupError,
    backupBusy,
    clearConfirmOpen = $bindable(),
    commands,
    saveRoom,
  }: Props = $props();
</script>

{#if appMode}
  <Popover id="wb-menu" opened={open} inert={!open} target={trigger} angle onBackdropClick={() => { open = false; }}>
    <MenuList>
      <MenuListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button', disabled: shapeCount === 0 }} title={t(dict, 'whiteboard.exportPng')} onClick={commands.exportPng}>
        {#snippet media()}<Icon name="download" size={20} />{/snippet}
      </MenuListItem>
      <MenuListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button', disabled: shapeCount === 0 }} title={t(dict, 'whiteboard.exportBoard')} onClick={commands.exportBoard}>
        {#snippet media()}<Icon name="save" size={20} />{/snippet}
      </MenuListItem>
      <MenuListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button', disabled: shapeCount === 0 }} title={t(dict, 'whiteboard.exportEncrypted')} onClick={commands.chooseEncryptedExport}>
        {#snippet media()}<Icon name="save" size={20} />{/snippet}
      </MenuListItem>
      <MenuListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button' }} title={t(dict, 'whiteboard.importBoard')} onClick={commands.chooseImport}>
        {#snippet media()}<Icon name="upload" size={20} />{/snippet}
      </MenuListItem>
      <MenuListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button' }} title={t(dict, 'whiteboard.importEncrypted')} onClick={commands.chooseEncryptedImport}>
        {#snippet media()}<Icon name="upload" size={20} />{/snippet}
      </MenuListItem>
      <ListItem text={t(dict, 'whiteboard.backupHint')} />
      <div onclick={() => { open = false; }} role="presentation">
        {@render saveRoom('konsta')}
      </div>
      <MenuListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button', disabled: shapeCount === 0 }} title={t(dict, 'whiteboard.zoomFit')} onClick={commands.zoomFit}>
        {#snippet media()}<Icon name="maximize" size={20} />{/snippet}
      </MenuListItem>
      <MenuListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button', role: 'menuitemcheckbox', 'aria-checked': gridOn }} title={t(dict, 'whiteboard.grid')} onClick={commands.toggleGrid}>
        {#snippet media()}<Icon name="grid-3x3" size={20} />{/snippet}
        {#snippet after()}{#if gridOn}<Icon name="check" size={20} />{/if}{/snippet}
      </MenuListItem>
      {#if fullscreenSupported}
        <MenuListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button' }} title={t(dict, isFullscreen ? 'whiteboard.exitFullscreen' : 'whiteboard.fullscreen')} onClick={commands.toggleFullscreen}>
          {#snippet media()}<Icon name={isFullscreen ? 'minimize-2' : 'maximize-2'} size={20} />{/snippet}
        </MenuListItem>
      {/if}
      <MenuListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button', disabled: !shapeCount && !entryCount }} title={t(dict, 'whiteboard.clear')} colors={{ menuListItemTextIos: 'text-ios-danger', menuListItemTextMaterial: 'text-md-light-error dark:text-md-dark-error' }} onClick={commands.clearAll}>
        {#snippet media()}<Icon name="trash" size={20} />{/snippet}
      </MenuListItem>
    </MenuList>
  </Popover>
{:else}
  <div
    id="wb-menu"
    class="menu menu--end wb-menu-panel"
    class:menu--open={open}
    role="menu"
    tabindex="-1"
    aria-label={t(dict, 'whiteboard.menu')}
    use:menu={{ open, onclose: () => { open = false; }, trigger }}
  >
    <button type="button" class="menu__item" role="menuitem" onclick={commands.exportPng} disabled={shapeCount === 0}>
      <Icon name="download" />{t(dict, 'whiteboard.exportPng')}
    </button>
    <button type="button" class="menu__item" role="menuitem" onclick={commands.exportBoard} disabled={shapeCount === 0} aria-describedby="wb-backup-hint">
      <Icon name="save" />{t(dict, 'whiteboard.exportBoard')}
    </button>
    <button type="button" class="menu__item" role="menuitem" onclick={commands.chooseEncryptedExport} disabled={shapeCount === 0} aria-describedby="wb-backup-hint">
      <Icon name="save" />{t(dict, 'whiteboard.exportEncrypted')}
    </button>
    <button type="button" class="menu__item" role="menuitem" onclick={commands.chooseImport} aria-describedby="wb-backup-hint">
      <Icon name="upload" />{t(dict, 'whiteboard.importBoard')}
    </button>
    <button type="button" class="menu__item" role="menuitem" onclick={commands.chooseEncryptedImport} aria-describedby="wb-backup-hint">
      <Icon name="upload" />{t(dict, 'whiteboard.importEncrypted')}
    </button>
    <p id="wb-backup-hint" class="hint wb-menu-hint" role="presentation">{t(dict, 'whiteboard.backupHint')}</p>
    {@render saveRoom('menu')}
    <button type="button" class="menu__item" role="menuitem" onclick={commands.zoomFit} disabled={shapeCount === 0}>
      <Icon name="maximize" />{t(dict, 'whiteboard.zoomFit')}
    </button>
    <button type="button" class="menu__item" role="menuitemcheckbox" aria-checked={gridOn} onclick={commands.toggleGrid}>
      <Icon name="grid-3x3" />{t(dict, 'whiteboard.grid')}
      {#if gridOn}<Icon name="check" class="wb-menu-check" />{/if}
    </button>
    {#if fullscreenSupported}
      <button type="button" class="menu__item" role="menuitem" onclick={commands.toggleFullscreen}>
        <Icon name={isFullscreen ? 'minimize-2' : 'maximize-2'} />{t(dict, isFullscreen ? 'whiteboard.exitFullscreen' : 'whiteboard.fullscreen')}
      </button>
    {/if}
    <button type="button" class="menu__item menu__item--danger" role="menuitem" onclick={commands.clearAll} disabled={!shapeCount && !entryCount}>
      <Icon name="trash" />{t(dict, 'whiteboard.clear')}
    </button>
  </div>
{/if}

<Modal
  bind:open={backupOpen}
  {dict}
  icon="lock"
  title={t(dict, backupMode === 'export' ? 'whiteboard.exportEncrypted' : 'whiteboard.importEncrypted')}
  description={t(dict, 'whiteboard.passwordPrompt')}
  busy={backupBusy}
  onsubmit={commands.confirmBackupPassword}
  onclose={commands.closeBackupDialog}
>
  <div class="stack" bind:this={backupFieldsEl}>
    <Field label={t(dict, 'whiteboard.password')} error={backupPasswordError} required>
      {#snippet children(control)}
        <input {...control} aria-describedby={[control['aria-describedby'], backupMode === 'export' && 'wb-backup-pw-rules'].filter(Boolean).join(' ') || undefined} class="input" type="password" bind:value={backupPassword} oninput={commands.retypeBackupPassword} autocomplete={backupMode === 'export' ? 'new-password' : 'current-password'} spellcheck="false" disabled={backupBusy} />
      {/snippet}
      {#snippet below()}
        {#if backupMode === 'export'}
          <PasswordChecklist id="wb-backup-pw-rules" label={t(dict, 'common.passwordRules')} rules={backupPasswordRules} {dict} invalid={!!backupPasswordError} filled={!!backupPassword.trim()} password={backupPassword} bind:weakOk={backupWeakOk} />
        {/if}
      {/snippet}
    </Field>
    {#if backupMode === 'export'}
      <Field label={t(dict, 'whiteboard.passwordConfirm')} error={backupConfirmError} required>
        {#snippet children(control)}
          <input {...control} aria-describedby={[control['aria-describedby'], 'wb-backup-rules'].filter(Boolean).join(' ')} class="input" type="password" bind:value={backupPasswordConfirm} autocomplete="new-password" spellcheck="false" disabled={backupBusy} />
        {/snippet}
        {#snippet below()}
          <PasswordChecklist id="wb-backup-rules" label={t(dict, 'common.passwordRules')} rules={backupRules} {dict} invalid={!!backupConfirmError} />
        {/snippet}
      </Field>
    {/if}
    {#if backupError}
      <ToolStatus tone="error">{backupError}</ToolStatus>
    {/if}
  </div>
  {#snippet actions()}
    <button type="button" class="btn-secondary" disabled={backupBusy} onclick={commands.closeBackupDialog}>{t(dict, 'rooms.cancel')}</button>
    <button type="submit" class="btn" aria-busy={backupBusy} disabled={backupBusy}>{t(dict, backupMode === 'export' ? 'whiteboard.encryptedExportAction' : 'whiteboard.encryptedImportAction')}</button>
  {/snippet}
</Modal>
<Modal
  bind:open={clearConfirmOpen}
  {dict}
  role="alertdialog"
  tone="danger"
  icon="trash"
  size="sm"
  title={t(dict, 'whiteboard.clearConfirm')}
  initialFocus=".modal__actions .btn-secondary"
  onsubmit={commands.confirmClear}
  onclose={commands.closeClear}
>
  {#snippet actions()}
    <button type="button" class="btn-secondary" onclick={() => { clearConfirmOpen = false; }}>{t(dict, 'rooms.cancel')}</button>
    <button type="submit" class="btn-danger">{t(dict, 'whiteboard.clear')}</button>
  {/snippet}
</Modal>

<style>
  .wb-menu-panel {
    min-width: 16rem;
    max-width: calc(100cqw - 1rem);
    max-height: calc(var(--wb-stage-h, 70dvh) - 4.25rem);
    overflow-y: auto;
    overscroll-behavior: contain;
    text-align: left;
  }
  .wb-menu-panel :global(.menu__item .wb-menu-check) { margin-left: auto; color: var(--accent); }
  .wb-menu-hint {
    max-width: 15rem;
    padding: 0 0.75rem 0.375rem;
    font-size: 0.75rem;
  }
</style>
