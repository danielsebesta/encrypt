<script lang="ts">
  import type { Snippet } from 'svelte';
  import { MenuList, MenuListItem, Popover } from 'konsta/svelte';
  import Icon from '../../Icon.svelte';
  import Modal from '../../Modal.svelte';
  import { menu } from '../../ui/menu';
  import { asMenu } from '../../../lib/konstaA11y';
  import { t } from '../../../lib/t';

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
    clearConfirmOpen: boolean;
    /** What everyone is about to lose. */
    clearText: string;
    commands: Record<'saveFile' | 'openFile' | 'zoomFit' | 'toggleGrid' | 'toggleFullscreen' | 'clearAll' | 'confirmClear' | 'closeClear', () => unknown>;
    /** The row that saves the board. The board draws it, so its password never comes here. */
    saveRoom: Snippet<['menu' | 'konsta']>;
  }

  let {
    dict, appMode = false, open = $bindable(), trigger, shapeCount, entryCount, gridOn, isFullscreen, fullscreenSupported,
    clearConfirmOpen = $bindable(), clearText, commands, saveRoom,
  }: Props = $props();
</script>

{#if appMode}
  <Popover id="wb-menu" class="board-menu-app w-72!" opened={open} inert={!open} target={trigger} angle onBackdropClick={() => { open = false; }}>
    <MenuList {@attach asMenu} aria-label={t(dict, 'whiteboard.menu')}>
      <MenuListItem role="none" link chevron={false} linkComponent="button" linkProps={{ type: 'button', role: 'menuitem', disabled: shapeCount === 0 }} title={t(dict, 'whiteboard.files.save')} onClick={commands.saveFile}>
        {#snippet media()}<Icon name="download" size={20} />{/snippet}
      </MenuListItem>
      <MenuListItem role="none" link chevron={false} linkComponent="button" linkProps={{ type: 'button', role: 'menuitem' }} title={t(dict, 'whiteboard.files.load')} onClick={commands.openFile}>
        {#snippet media()}<Icon name="folder" size={20} />{/snippet}
      </MenuListItem>
      {@render saveRoom('konsta')}
      <MenuListItem class="board-menu-app__next" role="none" link chevron={false} linkComponent="button" linkProps={{ type: 'button', role: 'menuitemcheckbox', 'aria-checked': gridOn }} title={t(dict, 'whiteboard.grid')} onClick={commands.toggleGrid}>
        {#snippet media()}<Icon name="grid-3x3" size={20} />{/snippet}
        {#snippet after()}<span class="menu__switch" aria-hidden="true"></span>{/snippet}
      </MenuListItem>
      {#if fullscreenSupported}
        <MenuListItem role="none" link chevron={false} linkComponent="button" linkProps={{ type: 'button', role: 'menuitem' }} title={t(dict, isFullscreen ? 'whiteboard.exitFullscreen' : 'whiteboard.fullscreen')} onClick={commands.toggleFullscreen}>
          {#snippet media()}<Icon name={isFullscreen ? 'minimize-2' : 'maximize-2'} size={20} />{/snippet}
        </MenuListItem>
      {/if}
      <MenuListItem role="none" link chevron={false} linkComponent="button" linkProps={{ type: 'button', role: 'menuitem', disabled: shapeCount === 0 }} title={t(dict, 'whiteboard.zoomFit')} onClick={commands.zoomFit}>
        {#snippet media()}<Icon name="maximize" size={20} />{/snippet}
      </MenuListItem>
      <MenuListItem class="board-menu-app__next app-menu-danger" role="none" link chevron={false} linkComponent="button" linkProps={{ type: 'button', role: 'menuitem', disabled: !shapeCount && !entryCount }} title={t(dict, 'whiteboard.clear')} onClick={commands.clearAll}>
        {#snippet media()}<Icon name="trash" size={20} />{/snippet}
      </MenuListItem>
    </MenuList>
  </Popover>
{:else}
  <div
    id="wb-menu"
    class="menu menu--end board-menu"
    class:menu--open={open}
    role="menu"
    tabindex="-1"
    aria-label={t(dict, 'whiteboard.menu')}
    use:menu={{ open, onclose: () => { open = false; }, trigger }}
  >
    <button type="button" class="menu__item" role="menuitem" aria-haspopup="dialog" onclick={commands.saveFile} disabled={shapeCount === 0}>
      <Icon name="download" />{t(dict, 'whiteboard.files.save')}
    </button>
    <button type="button" class="menu__item" role="menuitem" onclick={commands.openFile}>
      <Icon name="folder" /><span class="menu__text">{t(dict, 'whiteboard.files.load')}<span class="menu__sub">{t(dict, 'whiteboard.files.loadHint')}</span></span>
    </button>
    {@render saveRoom('menu')}
    <div class="menu__sep" role="separator"></div>
    <button type="button" class="menu__item" role="menuitemcheckbox" aria-checked={gridOn} onclick={commands.toggleGrid}>
      <Icon name="grid-3x3" /><span class="menu__text">{t(dict, 'whiteboard.grid')}</span><span class="menu__switch" aria-hidden="true"></span>
    </button>
    {#if fullscreenSupported}
      <button type="button" class="menu__item" role="menuitem" onclick={commands.toggleFullscreen}>
        <Icon name={isFullscreen ? 'minimize-2' : 'maximize-2'} />{t(dict, isFullscreen ? 'whiteboard.exitFullscreen' : 'whiteboard.fullscreen')}
      </button>
    {/if}
    <button type="button" class="menu__item board-menu__fit" role="menuitem" onclick={commands.zoomFit} disabled={shapeCount === 0}>
      <Icon name="maximize" />{t(dict, 'whiteboard.zoomFit')}
    </button>
    <div class="menu__sep" role="separator"></div>
    <button type="button" class="menu__item menu__item--danger" role="menuitem" aria-haspopup="dialog" onclick={commands.clearAll} disabled={!shapeCount && !entryCount}>
      <Icon name="trash" />{t(dict, 'whiteboard.clear')}
    </button>
  </div>
{/if}

<Modal
  bind:open={clearConfirmOpen}
  {dict}
  role="alertdialog"
  tone="danger"
  icon="trash"
  size="sm"
  title={t(dict, 'whiteboard.clear.title')}
  description={clearText}
  initialFocus=".modal__actions .btn-secondary"
  onsubmit={commands.confirmClear}
  onclose={commands.closeClear}
>
  {#snippet actions()}
    <button type="button" class="btn-secondary" onclick={() => { clearConfirmOpen = false; }}>{t(dict, 'rooms.cancel')}</button>
    <button type="submit" class="btn-danger">{t(dict, 'whiteboard.clear.confirm')}</button>
  {/snippet}
</Modal>

<style>
  .board-menu {
    min-width: min(17rem, calc(100cqw - 1rem));
    max-width: min(22rem, calc(100cqw - 1rem));
    max-height: calc(var(--wb-stage-h, 70dvh) - 4.25rem);
    overflow-y: auto;
    overscroll-behavior: contain;
    text-align: left;
  }
  @container (min-width: 640px) {
    .board-menu__fit { display: none; }
  }
</style>
