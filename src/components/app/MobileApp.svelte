<script lang="ts">
  import { onMount, tick } from 'svelte';
  import {
    App,
    Page,
    Navbar,
    NavbarBackLink,
    Tabbar,
    TabbarLink,
    ToolbarPane,
    Icon,
    BlockTitle,
    List,
    ListItem,
    ListInput,
    Button,
    Searchbar,
    Segmented,
    SegmentedButton,
    Sheet,
    Toggle,
    Dialog,
    DialogButton,
    Fab,
    Toast,
    Popover,
    MenuList,
    MenuListItem,
    Range,
  } from 'konsta/svelte';

  import UiIcon from '../Icon.svelte';
  import AppIcons, { type IconName } from './AppIcons.svelte';
  import ChatRoom from '../tools/ChatRoom.svelte';
  import Whiteboard from '../tools/Whiteboard.svelte';
  import ShareForm from '../tools/ShareForm.svelte';

  import {
    listRooms,
    compareRooms,
    forgetEverything,
    getRoom,
    lockVaultSession,
    saveRoom,
    setRoomPinned,
    setRoomMode,
    renameRoom,
    forgetRoom,
    touchRoom,
    validRoomId,
    handOffPassword,
    notePasswordFromLink,
    vouchForPassword,
    passwordFromLink,
    dropPasswordFromLink,
    encodeVaultBackup,
    decodeVaultBackup,
    importVaultRows,
    vaultState,
    unlockVault,
    warmPasskeyRef,
    revealSecret,
    createPasskey,
    vaultSessionKey,
    type VaultState,
    type RoomEntry,
  } from '../../lib/roomVault';
  import { forgetChatIdentity } from '../../lib/chatIdentity';
  import { loadNotifyPref, saveNotifyPref } from '../../lib/chatAttention';
  import { forgetPushRooms } from '../../lib/pushClient';
  import { unconfirmedIdbDeletions } from '../../lib/idbDelete';
  import { forgetLocalBoards, suppressLocalBoards, allowLocalBoards } from '../../lib/whiteboardLocalStore';
  import { forgetSharePasswords } from '../../lib/sharePasswordVault';
  import { forgetIdentity } from '../../lib/identityVault';
  import { forgetContacts } from '../../lib/contacts';
  import KeysPanel from '../keys/KeysPanel.svelte';
  import { PANIC_FLAG, beginWipeEpoch, clearRoomPasswordHandoffs, endWipeEpoch, isWipeInProgress, renewDeviceMark, watchDeviceWipe, wipeRoomStorage, type WipeStage } from '../../lib/appWipe';
  import { inviteIntro, inviteText } from '../../lib/inviteText';
  import { takeRoomKeyFromHash } from '../../lib/roomLinkKey';
  import { asButton, asFieldError, asMenu, asSlider, asSwitch } from '../../lib/konstaA11y';
  import { identiconBackground } from '../../lib/identicon';
  import { copyText } from '../../lib/clipboard';
  import { acceptWeakBoard, checkRoomPassword, roomPasswordOk, RETENTION_CHOICES, formatDuration, type ChatMode } from '../../lib/chatRoomSettings';
  import PasswordChecklist, { type PasswordRule } from '../PasswordChecklist.svelte';
  import { focusFirstInvalid } from '../../lib/focusInvalid';
  import { genRoomPassphrase } from '../../lib/roomPassphrase';
  import { suggestRoomName } from '../../lib/roomSuggestion';
  import { languages, locales, type Locale } from '../../lib/languages';
  import { t } from '../../lib/t';
  import { installSheetSwipe } from '../../lib/sheetSwipe';
  import SlideToConfirm from './SlideToConfirm.svelte';
  import { haptic, hapticsAvailable, hapticsNeedGestureEnd, installHapticGrant } from '../../lib/haptics';
  import { hapticTap } from '../../lib/hapticTap';
  import { clearLock, enableLock, lockSupported, confirmPresence, prepareLockScreen, shouldLock, storedLock, unlock } from '../../lib/appLock';
  import { installViewportSync } from '../../lib/viewportSync';
  import { CURRENT_VERSION, isDevBuild, fetchLatestVersion, describeVersion, type AppVersion } from '../../lib/appVersion';
  import {
    applyTheme,
    loadThemeState,
    saveThemeState,
    DEFAULT_SEED,
    SEED_PRESETS,
    type AppPlatform,
    type AppAppearance,
    type AppScheme,
  } from '../../lib/appTheme';
  import {
    LOCK_TIMEOUT_OPTIONS,
    applyReduceMotion,
    applyReduceTransparency,
    clearAppCaches,
    clearUserContentCaches,
    loadDefaultRoomMode,
    loadHapticsMode,
    loadKeepAwake,
    loadLockTimeoutMs,
    loadReduceMotion,
    loadReduceTransparency,
    prefersReducedMotion,
    saveDefaultRoomMode,
    loadRememberPasswords,
    saveRememberPasswords,
    resetRememberPasswords,
    saveHapticsMode,
    saveKeepAwake,
    saveLockTimeoutMs,
    saveReduceMotion,
    saveReduceTransparency,
    systemReducedTransparency,
    type DefaultRoomMode,
    type HapticsMode,
    type LockTimeoutMs,
  } from '../../lib/appPrefs';
  import {
    appShotsEnabled,
    shotRooms,
  } from '../../lib/appStoreShots';

  let { locale = 'en', dict = {} }: { locale?: string; dict?: Record<string, string> } = $props();

  type ViewState = 'hub' | 'room' | 'board';
  type TabId = 'chats' | 'files' | 'boards' | 'settings';
  type RoomTarget = { kind: 'chat' | 'whiteboard'; roomId: string; label: string; viaPush: boolean };

  let activeView = $state<ViewState>('hub');
  let activeRoomId = $state('');
  let activeRoomLabel = $state('');
  let activeTab = $state<TabId>('chats');
  let boardReturnRoom = $state<string | null>(null);

  let platform = $state<AppPlatform>('ios');
  let appearance = $state<AppAppearance>('system');
  let amoled = $state(false);
  let scheme = $state<AppScheme>('dark');
  let seed = $state<string>(DEFAULT_SEED);
  let hapticsMode = $state<HapticsMode>('all');
  let hapticsOk = $state(false);
  let reduceMotion = $state(false);
  let reduceTransparency = $state(false);
  let keepAwake = $state(true);
  let defaultRoomMode = $state<DefaultRoomMode>('live');
  let lockTimeoutMs = $state<LockTimeoutMs>(30_000);
  let notifPermission = $state<NotificationPermission | 'unsupported'>('unsupported');
  let clearingCache = $state(false);
  type PrefSheet = 'platform' | 'theme' | 'seed' | 'haptics' | 'lockTimeout' | 'roomMode' | null;
  let prefSheet = $state<PrefSheet>(null);
  let ready = $state(false);

  let rooms = $state<RoomEntry[]>([]);
  let shotsMode = $state(false);

  function withShots(url: string): string {
    if (!shotsMode) return url;
    return url.includes('shots=1') ? url : `${url}${url.includes('?') ? '&' : '?'}shots=1`;
  }
  let searchQuery = $state('');
  let chatFilter = $state<'all' | 'ttl' | 'pinned'>('all');
  let newRoomSheetOpen = $state(false);
  let joinRoomSheetOpen = $state(false);
  let langSheetOpen = $state(false);
  let prefSheetOpen = $derived(prefSheet !== null);
  let panicDialogOpen = $state(false);
  let wipeIssueOpen = $state(false);
  let wipeIssue = $state({ data: false, push: false });
  let vaultExportOpen = $state(false);
  let keysSheetOpen = $state(false);
  let vaultExportPw = $state('');
  let vaultExportBusy = $state(false);
  let vaultExportAttempted = $state(false);
  let vaultExportWeakOk = $state(false);
  let vaultImportOpen = $state(false);
  let vaultImportPw = $state('');
  let vaultImportBusy = $state(false);
  let vaultImportError = $state('');
  let vaultImportInput: HTMLInputElement | null = null;
  let clearBoardDialogOpen = $state(false);
  let pendingClearBoard = $state<(() => void) | null>(null);
  let actionsRoom = $state<RoomEntry | null>(null);
  let actionTarget = $state<RoomEntry | null>(null);
  let notifyEpoch = $state(0);
  let notifyIntent = $state<{ roomId: string; on: boolean } | null>(null);
  const notifyRooms = $derived.by(() => {
    void notifyEpoch;
    if (typeof window === 'undefined' || !('Notification' in window) || Notification.permission !== 'granted') return new Set<string>();
    return new Set(rooms.filter((room) => room.kind !== 'whiteboard' && loadNotifyPref(localStorage, room.roomId)).map((room) => room.roomId));
  });
  let actionsAnchor = $state<HTMLElement | null>(null);
  let roomConn = $state<'connected' | 'connecting' | 'loading' | 'offline'>('connected');
  let roomCall = $state<(() => void) | undefined>(undefined);
  let roomHangup = $state<(() => void) | undefined>(undefined);
  let callRoom = $state<{ id: string; label: string } | null>(null);
  let roomMenu = $state<(() => void) | undefined>(undefined);
  let roomMenuOpen = $state(false);
  let roomInfo = $state<(() => void) | undefined>(undefined);
  let roomCallState = $state<{ ready: boolean; joining: boolean; active: boolean }>({ ready: false, joining: false, active: false });
  let roomReconnect = $state<(() => void) | null>(null);
  let renameDialogOpen = $state(false);
  let renameValue = $state('');
  let renameInput = $state<HTMLInputElement | null>(null);
  let newPwInput = $state<HTMLInputElement | null>(null);
  let deleteDialogOpen = $state(false);
  let lpTimer: ReturnType<typeof setTimeout> | undefined;
  let lpFired = false;
  let lastRowFocus: HTMLElement | null = null;
  let lpX = 0;
  let lpY = 0;

  let newRoomName = $state('');
  let newRoomPassword = $state('');
  let newRoomKind = $state<'chat' | 'whiteboard'>('chat');
  let newRoomAttempted = $state(false);
  let newRoomWeakOk = $state(false);
  const newRoomNameError = $derived(newRoomAttempted && !normalizeRoomId(newRoomName));
  const newPwInvalid = $derived(newRoomAttempted && !roomPasswordOk(newRoomPassword.trim(), normalizeRoomId(newRoomName)) && !(newRoomWeakOk && newRoomPassword.trim()));
  const newPwChecks = $derived(checkRoomPassword(newRoomPassword, normalizeRoomId(newRoomName)));
  const newPwRules = $derived<PasswordRule[]>([
    { ok: newPwChecks.length, label: t(dict, 'common.passwordRuleLength') },
    { ok: newPwChecks.variety, label: t(dict, 'common.passwordRuleVariety') },
    { ok: newPwChecks.strength, label: t(dict, 'common.passwordRuleStrength') },
    { ok: newPwChecks.distinct, label: t(dict, 'common.passwordRuleDistinct') },
  ]);
  const vaultExportPwError = $derived(!vaultExportAttempted ? '' : !vaultExportPw.trim() ? t(dict, 'common.fieldRequired') : !vaultExportWeakOk && !roomPasswordOk(vaultExportPw, '') ? t(dict, 'common.passwordWeak') : '');
  const vaultExportChecks = $derived(checkRoomPassword(vaultExportPw, ''));
  const vaultExportRules = $derived<PasswordRule[]>([
    { ok: vaultExportChecks.length, label: t(dict, 'common.passwordRuleLength') },
    { ok: vaultExportChecks.variety, label: t(dict, 'common.passwordRuleVariety') },
    { ok: vaultExportChecks.strength, label: t(dict, 'common.passwordRuleStrength') },
  ]);
  const fieldColors = { errorText: 'app-danger-text', errorBorder: 'border-[var(--app-error)]' };
  let newRoomMode = $state<'live' | 'ttl'>('live');
  let retentionIndex = $state(RETENTION_CHOICES.indexOf(3600));
  let showNewPw = $state(false);
  let newPwShownByUser = $state(false);
  let newPwCopied = $state(false);
  let newPwCopiedTimer: ReturnType<typeof setTimeout> | undefined;
  const retentionSeconds = $derived(RETENTION_CHOICES[retentionIndex] ?? 3600);
  const retentionLabel = $derived(t(dict, 'chat.retentionTtl').replace('{time}', formatDuration(retentionSeconds, locale)));
  let joinRoomId = $state('');
  let joinRoomPassword = $state('');
  let joinAttempted = $state(false);
  const joinIdError = $derived(joinAttempted && !normalizeRoomId(joinRoomId));
  let roomEnteredViaPush = $state(false);
  let overlayGuard = $state(false);
  let scroller = $state<HTMLElement | null>(null);
  let hubScrolled = $state(false);
  const tabScroll: Record<TabId, number> = { chats: 0, files: 0, boards: 0, settings: 0 };
  let toastMessage = $state('');
  let toastOpen = $state(false);
  let toastTimer: ReturnType<typeof setTimeout> | undefined;

  let openOverlays: Record<string, boolean> = {};
  let childOverlay = $state(false);
  let boardInvite = $state<() => void>();
  let closeChildOverlay = $state<() => boolean>(() => false);
  let childGuardTimer: ReturnType<typeof setTimeout> | undefined;

  function labelSearchButtons(node: HTMLElement, labels: { cancel: string; clear: string }) {
    const apply = () => {
      for (const button of node.querySelectorAll<HTMLButtonElement>('.k-searchbar button')) {
        const cancel = button.parentElement?.classList.contains('k-searchbar');
        const label = cancel ? labels.cancel : labels.clear;
        if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
        if (cancel) syncCancel(button);
      }
    };
    const collapsed = (button: HTMLButtonElement) => /margin-right:\s*-/.test(button.getAttribute('style') ?? '');
    const syncCancel = (button: HTMLButtonElement) => {
      if (collapsed(button)) {
        button.tabIndex = -1;
        return;
      }
      if (button.tabIndex !== -1 || button.dataset.appRevealing) return;
      button.dataset.appRevealing = '1';
      setTimeout(() => {
        delete button.dataset.appRevealing;
        if (!collapsed(button)) button.removeAttribute('tabindex');
      }, 360);
    };
    const observer = new MutationObserver(apply);
    observer.observe(node, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
    apply();
    return {
      update(next: { cancel: string; clear: string }) { labels = next; apply(); },
      destroy() { observer.disconnect(); },
    };
  }

  function segmentHitSlop(node: HTMLElement) {
    const onClick = (event: MouseEvent) => {
      if ((event.target as Element).closest('button')) return;
      const target = [...node.querySelectorAll<HTMLButtonElement>('button')].find((button) => {
        const rect = button.getBoundingClientRect();
        return event.clientX >= rect.left && event.clientX <= rect.right;
      });
      target?.click();
    };
    node.addEventListener('click', onClick);
    return { destroy() { node.removeEventListener('click', onClick); } };
  }

  function onChildOverlay(open: boolean) {
    if (open === childOverlay) return;
    childOverlay = open;
    clearTimeout(childGuardTimer);
    if (open) return;
    childGuardTimer = setTimeout(() => {
      if (!childOverlay && !Object.entries(openOverlays).some(([k, v]) => k !== 'child' && v)) consumeOverlayGuard();
    }, 60);
  }

  $effect(() => {
    const now: Record<string, boolean> = {
      newRoom: newRoomSheetOpen,
      join: joinRoomSheetOpen,
      lang: langSheetOpen,
      pref: prefSheetOpen,
      panic: panicDialogOpen,
      wipeIssue: wipeIssueOpen,
      clearBoard: clearBoardDialogOpen,
      vaultExport: vaultExportOpen,
      vaultImport: vaultImportOpen,
      keys: keysSheetOpen,
      remember: rememberOfferOpen,
      actions: actionsRoom !== null,
      rename: renameDialogOpen,
      del: deleteDialogOpen,
      child: childOverlay,
    };
    const opened = Object.keys(now).filter((key) => now[key] && !openOverlays[key]);
    if (!opened.length) {
      openOverlays = now;
      return;
    }
    pushOverlayGuard();
    const keep = opened[opened.length - 1];
    if (keep !== 'newRoom' && newRoomSheetOpen) closeNewRoomSheet(false);
    if (keep !== 'join' && joinRoomSheetOpen) closeJoinRoomSheet(false);
    if (keep !== 'lang') langSheetOpen = false;
    if (keep !== 'pref') prefSheet = null;
    if (keep !== 'panic') panicDialogOpen = false;
    if (keep !== 'wipeIssue') wipeIssueOpen = false;
    if (keep !== 'clearBoard') clearBoardDialogOpen = false;
    if (keep !== 'vaultExport') vaultExportOpen = false;
    if (keep !== 'vaultImport') vaultImportOpen = false;
    if (keep !== 'keys') keysSheetOpen = false;
    if (keep !== 'remember') rememberOfferOpen = false;
    if (keep !== 'actions') actionsRoom = null;
    if (keep !== 'rename') renameDialogOpen = false;
    if (keep !== 'del') deleteDialogOpen = false;
    if (keep !== 'child' && childOverlay) closeChildOverlay();
    openOverlays = { [keep]: true };
    toastOpen = false;
  });

  const openOverlayKey = $derived(
    newRoomSheetOpen ? 'newRoom'
      : joinRoomSheetOpen ? 'join'
      : langSheetOpen ? 'lang'
      : prefSheetOpen ? 'pref'
      : panicDialogOpen ? 'panic'
      : wipeIssueOpen ? 'wipeIssue'
      : vaultExportOpen ? 'vaultExport'
      : vaultImportOpen ? 'vaultImport'
      : keysSheetOpen ? 'keys'
      : rememberOfferOpen ? 'remember'
      : clearBoardDialogOpen ? 'clearBoard'
      : renameDialogOpen ? 'rename'
      : deleteDialogOpen ? 'del'
      : actionsRoom ? 'actions'
      : null,
  );

  $effect(() => {
    const key = openOverlayKey;
    if (!key) return;
    const opener =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    const overlay = document.querySelector<HTMLElement>(`[data-app-overlay="${key}"]`);
    if (!overlay) return;
    const inerted: [HTMLElement, boolean][] = [];
    for (let edge: HTMLElement | null = overlay, host = edge.parentElement; host && host !== document.body; edge = host, host = host.parentElement) {
      for (const sib of host.children) {
        if (!(sib instanceof HTMLElement) || sib === edge || sib.hasAttribute('data-app-overlay')) continue;
        if (edge === overlay && sib === edge.previousElementSibling) continue;
        inerted.push([sib, sib.inert]);
        sib.inert = true;
      }
    }
    const target =
      overlay.querySelector<HTMLElement>('input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), select:not([disabled])') ??
      overlay.querySelector<HTMLElement>('button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])') ??
      overlay;
    let frames = 0;
    let retry = 0;
    const settle = () => {
      if (overlay.contains(document.activeElement) || frames++ > 30) return;
      target.focus({ preventScroll: true });
      retry = requestAnimationFrame(settle);
    };
    settle();
    return () => {
      cancelAnimationFrame(retry);
      for (const [el, was] of inerted) el.inert = was;
      const active = document.activeElement;
      if (active && active !== document.body && !overlay.contains(active)) return;
      const restore = overlay.getAttribute('data-restore');
      const back = opener?.isConnected ? opener : restore ? document.querySelector<HTMLElement>(restore) : null;
      back?.focus({ preventScroll: true });
      if (document.activeElement !== back && restore) document.querySelector<HTMLElement>(restore)?.focus({ preventScroll: true });
    };
  });

  $effect(() => {
    void mountedRoomId;
    const pop = document.querySelector<HTMLElement>('.app-room-wrapper .k-popover');
    if (!pop) { roomMenuOpen = false; return; }
    if (!pop.id) pop.id = 'chat-room-menu';
    let wasOpen = !pop.hasAttribute('inert');
    roomMenuOpen = wasOpen;
    const mo = new MutationObserver(() => {
      const open = !pop.hasAttribute('inert');
      roomMenuOpen = open;
      if (wasOpen && !open) {
        const active = document.activeElement;
        if (!active || active === document.body || pop.contains(active)) {
          document.getElementById('chat-room-menu-trigger')?.focus({ preventScroll: true });
        }
      }
      wasOpen = open;
    });
    mo.observe(pop, { attributes: true, attributeFilter: ['inert'] });
    return () => mo.disconnect();
  });

  function showToast(message: string, feel: 'warning' | 'success' | false = 'warning') {
    toastMessage = message;
    toastOpen = true;
    if (feel) triggerHaptic(feel);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toastOpen = false), 5000);
  }

  function triggerHaptic(type: 'light' | 'medium' | 'success' | 'warning' = 'light') {
    haptic(type);
  }

  type HistoryEntry = Record<string, unknown>;

  // A reload opens and saves the room its address names, so the entries of a forgotten room carry a mark that outlives the page.
  function markForgotten(entry: HistoryEntry): HistoryEntry {
    const id = `${entry.kind}:${entry.roomId}`;
    if (forgottenRooms.has(id)) return { ...entry, forgotten: true };
    return entry.forgotten && rooms.some((room) => room.id === id) ? withoutForgottenMark(entry) : entry;
  }

  function withoutForgottenMark({ forgotten: _, ...entry }: HistoryEntry): HistoryEntry {
    return entry;
  }

  function leaveForgottenEntry(): TabId | null {
    const here = window.history.state as HistoryEntry | null;
    if (!here?.forgotten) return null;
    const tab = tabForKind(here.kind === 'whiteboard' ? 'whiteboard' : 'chat');
    window.history.replaceState({ view: 'hub', tab }, '', `?tab=${tab}`);
    return tab;
  }

  function pushOverlayGuard() {
    if (overlayGuard) return;
    overlayGuard = true;
    const entry =
      activeView === 'hub'
        ? { view: 'hub', tab: activeTab, overlay: true }
        : { view: activeView, roomId: activeRoomId, kind: activeView === 'board' ? 'whiteboard' : 'chat', label: activeRoomLabel, overlay: true };
    window.history.pushState(markForgotten(entry), '', window.location.href);
  }

  function consumeOverlayGuard() {
    if (!overlayGuard) return;
    overlayGuard = false;
    window.history.back();
  }

  function pushViewState(view: Record<string, string | boolean>, url: string) {
    const entry = markForgotten(view);
    if (overlayGuard) {
      overlayGuard = false;
      window.history.replaceState(entry, '', url);
    } else {
      window.history.pushState(entry, '', url);
    }
  }

  async function loadRooms() {
    if (wiping) return;
    if (appShotsEnabled()) {
      rooms = shotRooms().sort(compareRooms);
      if (activeRoomId && !activeRoomLabel) {
        activeRoomLabel = labelForRoom(activeRoomId, '', activeView === 'board' ? 'whiteboard' : 'chat');
      }
      return;
    }
    try {
      const stored = await listRooms();
      if (wiping) return;
      rooms = stored.sort(compareRooms);
      if (activeRoomId && !activeRoomLabel) {
        activeRoomLabel = labelForRoom(activeRoomId, '', activeView === 'board' ? 'whiteboard' : 'chat');
      }
    } catch {
      rooms = [];
    }
  }

  function tabForKind(kind: 'chat' | 'whiteboard'): TabId {
    return kind === 'whiteboard' ? 'boards' : 'chats';
  }

  function normalizeRoomId(raw: string): string {
    return raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  }

  // Behind the password of a link may be another group, which must not appear under the name the user gave their own room.
  function labelForRoom(id: string, fallback = '', kind?: 'chat' | 'whiteboard'): string {
    if (kind && passwordFromLink(kind, id)) return id;
    const match = (kind ? rooms.find((r) => r.roomId === id && r.kind === kind) : rooms.find((r) => r.roomId === id))?.label;
    return match || fallback;
  }

  function restoreHubScroll() {
    void tick().then(() => {
      if (scroller) scroller.scrollTop = tabScroll[activeTab];
      hubScrolled = (scroller?.scrollTop ?? 0) > 2;
    });
  }

  function boardSessionPassword(id: string): string {
    try {
      return sessionStorage.getItem(`wb-pw:${id}`) || '';
    } catch {
      return '';
    }
  }

  // The lock clears every handoff, so a saved board gets its own back from the already unlocked vault.
  async function handOffSavedBoard(roomId: string) {
    try {
      const room = await getRoom('whiteboard', roomId);
      const secret = room?.secret ? await revealSecret(room) : null;
      if (secret && !locked && !wiping) handOffPassword('whiteboard', roomId, secret.value);
    } catch {}
  }

  $effect(() => {
    if (roomCallState.active) {
      if (activeView === 'room' && activeRoomId && callRoom?.id !== activeRoomId) callRoom = { id: activeRoomId, label: activeRoomLabel };
    } else if (callRoom) {
      callRoom = null;
    }
  });
  let callBarBottom = $state(0);
  $effect(() => {
    if (!callRoom || activeView !== 'hub') return;
    const measure = () => {
      const bar = document.querySelector('.app-main-tabbar');
      callBarBottom = bar ? Math.max(0, window.innerHeight - bar.getBoundingClientRect().top) + 8 : 0;
    };
    const raf = requestAnimationFrame(measure);
    window.addEventListener('resize', measure);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', measure); };
  });
  const mountedRoomId = $derived(activeView === 'room' ? activeRoomId : (callRoom?.id ?? ''));
  let roomAway = $state(false);
  $effect(() => {
    if (locked || !mountedRoomId) roomAway = false;
  });

  function enterRoom(id: string, kind: 'chat' | 'whiteboard' = 'chat', label = '', bump = true) {
    if (wiping) return;
    if (locked) {
      const here = window.history.state;
      // Locked over this very room: reopen its history entry instead of pushing a second one.
      deferredOpen = here?.roomId === id && here.view === (kind === 'whiteboard' ? 'board' : 'room')
        ? () => void reopenRoom({ kind, roomId: id, label, viaPush: true })
        : () => enterRoom(id, kind, label, bump);
      return;
    }
    if (scroller) tabScroll[activeTab] = scroller.scrollTop;
    const keepCall = callRoom?.id === id && kind === 'chat';
    if (callRoom && !keepCall) {
      callRoom = null;
      roomCallState = { ready: false, joining: false, active: false };
    }
    if (!keepCall) {
      roomConn = 'loading';
      roomReconnect = null;
      forgottenRooms.delete(`${kind}:${id}`);
    }
    activeRoomId = id;
    activeRoomLabel = label;
    activeTab = tabForKind(kind);
    activeView = kind === 'whiteboard' ? 'board' : 'room';
    boardReturnRoom = null;
    roomEnteredViaPush = true;
    pushViewState({ view: activeView, roomId: id, kind, label }, withShots(`?room=${encodeURIComponent(id)}&kind=${kind}`));
    if (bump && !shotsMode) void touchRoom(kind, id).then(loadRooms).catch(() => {});
  }

  async function openSavedRoom(room: RoomEntry) {
    if (locked) return;
    let secret: Awaited<ReturnType<typeof revealSecret>> = null;
    if (room.secret && (await unlockVault())) {
      void flushPendingSecrets();
      secret = await revealSecret(room);
    }
    if (locked || wiping) return;
    try {
      if (room.kind !== 'whiteboard') {
        sessionStorage.setItem('chat-room-config', JSON.stringify({ room: room.roomId, mode: room.mode, authMode: 'password', createdAt: Date.now(), v: 3 }));
      }
      if (secret) handOffPassword(room.kind, room.roomId, secret.value);
      else dropPasswordFromLink(room.kind, room.roomId);
    } catch {}
    enterRoom(room.roomId, room.kind, room.label);
  }

  async function savedRoomPassword(): Promise<string | null> {
    const roomId = activeRoomId;
    if (locked || !savedSecretIds.has(`chat:${roomId}`)) return null;
    if (!vaultSessionKey() && !(await unlockVault())) return null;
    void flushPendingSecrets();
    const room = await getRoom('chat', roomId).catch(() => null);
    if (locked || !room?.secret) return null;
    return (await revealSecret(room))?.value ?? null;
  }

  async function openBoardInvite(roomId: string, password: string) {
    if (locked || wiping) return;
    const from = `${activeView}:${activeRoomId}`;
    const saved = await getRoom('whiteboard', roomId);
    const held = passwordFromLink('whiteboard', roomId) ? '' : boardSessionPassword(roomId);
    const own = saved ? held || (await revealSecret(saved).catch(() => null))?.value : '';
    if (locked || wiping || `${activeView}:${activeRoomId}` !== from) return;
    if (own && own !== password) {
      showToast(t(dict, 'app.boardInviteTaken'), 'warning');
      return;
    }
    boardReturnRoom = activeView === 'room' ? activeRoomId : null;
    roomConn = 'loading';
    roomReconnect = null;
    activeRoomId = roomId;
    forgottenRooms.delete(`whiteboard:${roomId}`);
    // The name of a saved board is shown only for a password known to be its own.
    if (own) vouchForPassword('whiteboard', roomId);
    activeRoomLabel = own ? labelForRoom(roomId, roomId, 'whiteboard') : roomId;
    activeView = 'board';
    roomEnteredViaPush = true;
    void (own ? Promise.resolve() : notePasswordFromLink('whiteboard', roomId, password)).then(() => persistRoom('whiteboard', roomId, roomId));
    try { sessionStorage.setItem(`wb-pw:${roomId}`, password); } catch {}
    pushViewState({ view: 'board', roomId, kind: 'whiteboard', label: activeRoomLabel }, `?room=${encodeURIComponent(roomId)}&kind=whiteboard`);
  }

  function leaveRoom() {
    notifyEpoch++;
    if (roomEnteredViaPush) {
      roomEnteredViaPush = false;
      const skip = overlayGuard ? -2 : -1;
      overlayGuard = false;
      window.history.go(skip);
      return;
    }
    activeView = 'hub';
    activeRoomId = '';
    activeRoomLabel = '';
    if (!callRoom) {
      roomConn = 'connected';
      roomReconnect = null;
    }
    boardReturnRoom = null;
    window.history.replaceState({ view: 'hub', tab: activeTab }, '', withShots(`?tab=${activeTab}`));
    loadRooms();
    restoreHubScroll();
  }

  function switchTab(tab: TabId) {
    if (tab === activeTab) {
      scroller?.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      return;
    }
    if (scroller) tabScroll[activeTab] = scroller.scrollTop;
    activeTab = tab;
    searchQuery = '';
    chatFilter = 'all';
    window.history.replaceState({ view: 'hub', tab }, '', withShots(`?tab=${tab}`));
    restoreHubScroll();
  }

  function closeNewRoomSheet(popGuard = true) {
    newRoomSheetOpen = false;
    newRoomName = '';
    newRoomPassword = '';
    newRoomAttempted = false;
    newRoomWeakOk = false;
    newRoomMode = defaultRoomMode;
    showNewPw = false;
    newPwShownByUser = false;
    retentionIndex = RETENTION_CHOICES.indexOf(3600);
    creatingRoom = false;
    if (popGuard) consumeOverlayGuard();
  }

  function openNewRoom(kind: 'chat' | 'whiteboard') {
    newRoomName = suggestRoomName();
    newRoomPassword = genRoomPassphrase();
    newRoomKind = kind;
    newRoomMode = defaultRoomMode;
    newRoomSheetOpen = true;
  }

  function pickNewRoomMode(mode: 'live' | 'ttl') {
    newRoomMode = mode;
    const group = (document.activeElement as HTMLElement | null)?.closest?.('[role="radiogroup"]');
    void tick().then(() => group?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus());
  }

  function onNewRoomModeKeys(e: KeyboardEvent) {
    if ((e.target as Element).getAttribute('role') !== 'radio') return;
    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      pickNewRoomMode(e.key === 'Home' ? 'live' : 'ttl');
    } else if (e.key.startsWith('Arrow')) {
      e.preventDefault();
      pickNewRoomMode(newRoomMode === 'live' ? 'ttl' : 'live');
    }
  }

  function closePrefSheet(popGuard = true) {
    prefSheet = null;
    if (popGuard) consumeOverlayGuard();
  }

  function openPrefSheet(kind: Exclude<PrefSheet, null>) {
    prefSheet = kind;
  }

  function applyAppTheme(next: { platform?: AppPlatform; appearance?: AppAppearance; amoled?: boolean }) {
    if (next.platform) platform = next.platform;
    if (next.appearance) appearance = next.appearance;
    if (next.amoled !== undefined) amoled = next.amoled;
    const state = { platform, appearance, seed, amoled };
    saveThemeState(state);
    scheme = applyTheme(state);
    triggerHaptic('medium');
  }

  function setHapticsMode(mode: HapticsMode) {
    hapticsMode = mode;
    saveHapticsMode(mode);
    if (mode !== 'off') triggerHaptic(mode === 'essential' ? 'medium' : 'light');
    closePrefSheet();
  }

  function setLockTimeout(ms: LockTimeoutMs) {
    lockTimeoutMs = ms;
    saveLockTimeoutMs(ms);
    triggerHaptic('light');
    closePrefSheet();
  }

  function setDefaultRoomMode(mode: DefaultRoomMode) {
    defaultRoomMode = mode;
    saveDefaultRoomMode(mode);
    triggerHaptic('light');
    closePrefSheet();
  }

  function designLabel(): string {
    return platform === 'ios' ? t(dict, 'app.settings.designIos') : t(dict, 'app.settings.designMaterial');
  }

  function themeLabel(): string {
    if (appearance === 'light') return t(dict, 'app.settings.themeLight');
    if (appearance === 'dark') return t(dict, 'app.settings.themeDark');
    return t(dict, 'app.settings.themeSystem');
  }

  function seedLabel(): string {
    const option = SEED_PRESETS.find((o) => o.hex.toLowerCase() === seed.toLowerCase()) ?? SEED_PRESETS[0];
    return t(dict, `app.settings.seed.${option.id}`);
  }

  function pickSeed(hex: string) {
    seed = hex;
    applyAppTheme({});
    closePrefSheet();
  }

  function hapticsLabel(): string {
    if (hapticsMode === 'off') return t(dict, 'app.settings.hapticsOff');
    if (hapticsMode === 'essential') return t(dict, 'app.settings.hapticsEssential');
    return t(dict, 'app.settings.hapticsAll');
  }

  function dialogStack(...labels: string[]): string {
    return platform === 'ios' && labels.some((l) => l.length > 11) ? 'app-dialog--stack' : '';
  }

  function lockTimeoutText(ms: LockTimeoutMs): string {
    if (ms === 0) return t(dict, 'app.settings.lockTimeout.immediate');
    if (ms === 60_000) return t(dict, 'app.settings.lockTimeout.1m');
    if (ms === 300_000) return t(dict, 'app.settings.lockTimeout.5m');
    return t(dict, 'app.settings.lockTimeout.30s');
  }

  function lockTimeoutLabel(): string {
    return lockTimeoutText(lockTimeoutMs);
  }

  function prefSheetTitle(): string {
    if (prefSheet === 'platform') return t(dict, 'app.settings.design');
    if (prefSheet === 'theme') return t(dict, 'app.settings.theme');
    if (prefSheet === 'seed') return t(dict, 'app.settings.seed');
    if (prefSheet === 'haptics') return t(dict, 'app.settings.haptics');
    if (prefSheet === 'lockTimeout') return t(dict, 'app.settings.lockTimeout');
    if (prefSheet === 'roomMode') return t(dict, 'app.settings.defaultRoomMode');
    return '';
  }

  function roomModeLabel(mode: DefaultRoomMode = defaultRoomMode): string {
    return mode === 'ttl' ? t(dict, 'chat.modeTtlTitle') : t(dict, 'chat.modeLiveTitle');
  }

  function notifLabel(): string {
    if (notifPermission === 'granted') return t(dict, 'app.settings.notificationsGranted');
    if (notifPermission === 'denied') return t(dict, 'app.settings.notificationsDenied');
    if (notifPermission === 'default') return t(dict, 'app.settings.notificationsDefault');
    return t(dict, 'app.settings.notificationsUnsupported');
  }

  function languageName(): string {
    return (languages as Record<string, { name: string }>)[locale]?.name ?? 'English';
  }

  const shareIcon = $derived<IconName>(platform === 'ios' ? 'share' : 'share-android');
  const moreIcon = $derived<IconName>(platform === 'ios' ? 'more-h' : 'more');

  const DAY_MS = 24 * 60 * 60 * 1000;
  function rowStamp(ts: number | undefined): string {
    if (!ts || !Number.isFinite(ts)) return '';
    const now = new Date();
    const then = new Date(ts);
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    try {
      if (ts >= startToday) return then.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
      if (ts >= startToday - DAY_MS) {
        const word = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-1, 'day');
        return word.charAt(0).toLocaleUpperCase(locale) + word.slice(1);
      }
      if (ts >= startToday - 6 * DAY_MS) return then.toLocaleDateString(locale, { weekday: 'short' });
      return then.toLocaleDateString(locale, { day: 'numeric', month: 'numeric', year: '2-digit' });
    } catch {
      return '';
    }
  }

  function refreshNotifPermission() {
    if (typeof Notification === 'undefined') {
      notifPermission = 'unsupported';
      return;
    }
    notifPermission = Notification.permission;
  }

  async function handleNotificationSetting() {
    triggerHaptic('light');
    if (typeof Notification === 'undefined') {
      showToast(t(dict, 'app.settings.notificationsUnsupported'), 'warning');
      return;
    }
    if (Notification.permission === 'denied') {
      showToast(t(dict, 'chat.notifyDenied.app'), 'warning');
      return;
    }
    if (Notification.permission === 'granted') {
      showToast(t(dict, 'app.settings.notificationsGranted'), 'success');
      return;
    }
    const result = await Notification.requestPermission().catch(() => 'denied' as NotificationPermission);
    notifPermission = result;
    showToast(
      t(dict, result === 'granted' ? 'app.settings.notificationsGranted' : 'chat.notifyDenied.app'),
      result === 'granted' ? 'success' : 'warning',
    );
  }

  async function handleClearCache() {
    if (clearingCache) return;
    clearingCache = true;
    triggerHaptic('medium');
    const ok = await clearAppCaches();
    clearingCache = false;
    showToast(t(dict, ok ? 'app.settings.clearCacheDone' : 'app.settings.clearCacheError'), ok ? 'success' : 'warning');
  }

  function closeJoinRoomSheet(popGuard = true) {
    joinRoomSheetOpen = false;
    joinRoomId = '';
    joinRoomPassword = '';
    joinAttempted = false;
    joiningRoom = false;
    if (popGuard) consumeOverlayGuard();
  }

  function closeTopOverlay() {
    if (newRoomSheetOpen) { closeNewRoomSheet(); return; }
    if (joinRoomSheetOpen) { closeJoinRoomSheet(); return; }
    if (langSheetOpen) { langSheetOpen = false; consumeOverlayGuard(); return; }
    if (prefSheet) { closePrefSheet(); return; }
    if (panicDialogOpen) { panicDialogOpen = false; consumeOverlayGuard(); return; }
    if (wipeIssueOpen) { wipeIssueOpen = false; consumeOverlayGuard(); return; }
    if (vaultExportOpen) { vaultExportOpen = false; vaultExportPw = ''; vaultExportAttempted = false; consumeOverlayGuard(); return; }
    if (vaultImportOpen) { vaultImportOpen = false; vaultImportPw = ''; vaultImportError = ''; consumeOverlayGuard(); return; }
    if (keysSheetOpen) { keysSheetOpen = false; consumeOverlayGuard(); return; }
    if (clearBoardDialogOpen) { clearBoardDialogOpen = false; pendingClearBoard = null; consumeOverlayGuard(); return; }
    if (rememberOfferOpen) { dismissRemember(); return; }
    if (actionsRoom) { closeRowActions(); return; }
    if (renameDialogOpen) { renameDialogOpen = false; endRowInteraction(); consumeOverlayGuard(); return; }
    if (deleteDialogOpen) { deleteDialogOpen = false; endRowInteraction(); consumeOverlayGuard(); return; }
    if (childOverlay) closeChildOverlay();
  }

  let ignoreActionsBackdrop = false;
  let actionsBackdropTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingActionsHaptic = false;

  function openRowActions(room: RoomEntry, fromLongPress = false) {
    lastRowFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    actionTarget = room;
    actionsRoom = room;
    if (fromLongPress) {
      ignoreActionsBackdrop = true;
      clearTimeout(actionsBackdropTimer);
      actionsBackdropTimer = setTimeout(() => { ignoreActionsBackdrop = false; }, 450);
      if (hapticsNeedGestureEnd()) pendingActionsHaptic = true;
      else triggerHaptic('medium');
    } else {
      ignoreActionsBackdrop = false;
      triggerHaptic('medium');
    }
  }

  function endRowInteraction() {
    actionTarget = null;
    if (lastRowFocus?.isConnected) lastRowFocus.focus();
    lastRowFocus = null;
  }

  function closeRowActions() {
    actionsRoom = null;
    pendingActionsHaptic = false;
    ignoreActionsBackdrop = false;
    clearTimeout(actionsBackdropTimer);
    endRowInteraction();
    consumeOverlayGuard();
  }

  function onActionsBackdrop() {
    if (ignoreActionsBackdrop) return;
    closeRowActions();
  }

  function onRowMenuKeys(e: KeyboardEvent) {
    const items = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])')];
    if (!items.length) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault();
      items[(at + 1) % items.length]?.focus();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      items[(at - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      items[e.key === 'Home' ? 0 : items.length - 1]?.focus();
    }
  }

  let pressingId = $state('');

  function rowPressStart(room: RoomEntry) {
    lpFired = false;
    clearTimeout(lpTimer);
    pressingId = room.id;
    lpTimer = setTimeout(() => {
      lpFired = true;
      pressingId = '';
      openRowActions(room, true);
    }, 550);
  }

  function rowPressEnd() {
    clearTimeout(lpTimer);
    pressingId = '';
    if (pendingActionsHaptic) {
      pendingActionsHaptic = false;
      triggerHaptic('medium');
    }
  }

  async function shareRoom() {
    const url = window.location.href.split('#')[0];
    const title = activeRoomLabel || activeRoomId;
    const kind = roomCallState.active ? 'call' : 'chat';
    if (typeof navigator !== 'undefined' && 'share' in navigator) {
      try {
        await navigator.share({ title, text: inviteIntro(dict, kind, true), url });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(inviteText(dict, kind, url, true));
      showToast(`${t(dict, 'common.shareLink')} – ${t(dict, 'common.copied')}`, 'success');
    } catch {
      showToast(t(dict, 'app.error'));
    }
  }

  async function toggleRowNotify() {
    const target = actionTarget;
    actionsRoom = null;
    pendingActionsHaptic = false;
    ignoreActionsBackdrop = false;
    clearTimeout(actionsBackdropTimer);
    endRowInteraction();
    const fail = (message?: string) => {
      consumeOverlayGuard();
      if (message) showToast(message);
    };
    if (!target) return fail();
    const on = !notifyRooms.has(target.roomId);
    if (on) {
      if (!('Notification' in window)) return fail(t(dict, 'app.settings.notificationsUnsupported'));
      let permission = Notification.permission;
      if (permission === 'default') permission = await Notification.requestPermission().catch(() => 'denied' as NotificationPermission);
      if (permission !== 'granted') return fail(t(dict, 'chat.notifyDenied.app'));
      saveNotifyPref(localStorage, target.roomId, true);
    }
    notifyIntent = { roomId: target.roomId, on };
    notifyEpoch++;
    enterRoom(target.roomId, 'chat', target.label);
  }

  function notifyIntentDone(on: boolean) {
    notifyIntent = null;
    notifyEpoch++;
    showToast(t(dict, on ? 'app.row.notifyOnDone' : 'app.row.notifyOffDone'), on ? 'success' : false);
  }

  async function togglePin() {
    const target = actionTarget;
    closeRowActions();
    if (!target) return;
    try {
      await setRoomPinned(target, !target.pinned);
    } catch {
      showToast(t(dict, 'app.error'));
    }
    await loadRooms();
  }

  function openRename() {
    const target = actionTarget;
    if (!target) {
      closeRowActions();
      return;
    }
    actionsRoom = null;
    renameValue = target.label || target.roomId;
    renameDialogOpen = true;
    void tick().then(() => { renameInput?.focus(); renameInput?.select(); });
  }

  function openDelete() {
    if (!actionTarget) {
      closeRowActions();
      return;
    }
    actionsRoom = null;
    deleteDialogOpen = true;
  }

  async function saveRename() {
    const target = actionTarget;
    renameDialogOpen = false;
    consumeOverlayGuard();
    endRowInteraction();
    if (!target) return;
    try {
      await renameRoom(target, renameValue);
    } catch {
      showToast(t(dict, 'app.error'));
    }
    await loadRooms();
  }

  async function confirmDelete() {
    const target = actionTarget;
    deleteDialogOpen = false;
    consumeOverlayGuard();
    endRowInteraction();
    if (!target) return;
    triggerHaptic('warning');
    try {
      // A mounted room would register for notifications again on its next reconnect.
      if (target.kind === 'chat' && callRoom?.id === target.roomId) {
        endActiveCall();
        // It writes down what is unsent while it closes, which has to come before the records are removed.
        await tick();
      }
      pendingSecrets.delete(target.id);
      const { pushEnded, cleared } = await forgetRoom(target);
      await cleared;
      showToast(t(dict, 'app.row.removed'), false);
      void pushEnded.then((ended) => {
        if (!ended && !wiping) showToast(t(dict, 'app.row.removedPushLeft'));
      });
    } catch {
      showToast(t(dict, 'app.error'));
    }
    await loadRooms();
  }

  function guardLinks(e: MouseEvent) {
    const anchor = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!anchor) return;
    if (anchor.hasAttribute('download') || anchor.target === '_blank') return;
    const raw = anchor.getAttribute('href') || '';
    if (!raw || raw.startsWith('#') || raw.startsWith('data:') || raw.startsWith('blob:')) return;
    let url: URL;
    try {
      url = new URL(raw, location.href);
    } catch {
      return;
    }
    const appPath = /^\/(en|cs|de|es|fr|sk|pl)?\/?app(\/|$)/;
    if (url.origin === location.origin && (appPath.test(url.pathname) || url.pathname.startsWith('/dl/'))) return;
    e.preventDefault();
    window.open(url.href, '_blank', 'noopener');
  }

  const chatRooms = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase();
    return rooms.filter((r) => {
      if (r.kind === 'whiteboard') return false;
      if (chatFilter === 'pinned' && !r.pinned) return false;
      if (chatFilter === 'ttl' && (!r.mode || r.mode === 'live')) return false;
      if (!q) return true;
      return (r.label || r.roomId).toLowerCase().includes(q) || r.roomId.toLowerCase().includes(q);
    });
  });

  const boardRooms = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase();
    return rooms.filter((r) => {
      if (r.kind !== 'whiteboard') return false;
      if (chatFilter === 'pinned' && !r.pinned) return false;
      if (!q) return true;
      return (r.label || r.roomId).toLowerCase().includes(q) || r.roomId.toLowerCase().includes(q);
    });
  });

  const visibleRooms = $derived(activeTab === 'boards' ? boardRooms : chatRooms);

  const backLabel = $derived(activeView === 'board' && !boardReturnRoom ? t(dict, 'app.tab.boards') : t(dict, 'app.tab.chats'));

  function modeLabel(room: RoomEntry): string {
    if (room.kind === 'whiteboard') return t(dict, 'rooms.mode.board');
    return room.mode === 'live' ? t(dict, 'rooms.mode.live') : t(dict, 'rooms.mode.ttl');
  }

  let creatingRoom = false;
  async function handleCreateRoom() {
    if (creatingRoom || locked || wiping) return;
    const id = normalizeRoomId(newRoomName);
    const password = newRoomPassword.trim();
    newRoomAttempted = true;
    const strong = roomPasswordOk(password, id);
    if (!id || (!strong && !(newRoomWeakOk && password))) {
      triggerHaptic('warning');
      void focusFirstInvalid(document.querySelector('[data-app-overlay="newRoom"]'));
      return;
    }
    creatingRoom = true;
    triggerHaptic('medium');
    newRoomSheetOpen = false;
    const mode: ChatMode = newRoomKind === 'chat' && newRoomMode === 'ttl' ? `ttl-${retentionSeconds}` : 'live';
    try {
      if (newRoomKind === 'whiteboard') {
        handOffPassword('whiteboard', id, password);
        if (!strong) acceptWeakBoard(sessionStorage, id);
      } else {
        sessionStorage.setItem('chat-room-config', JSON.stringify({ room: id, created: true, mode, authMode: 'password', createdAt: Date.now(), v: 3, weakOk: !strong }));
        handOffPassword('chat', id, password);
      }
    } catch {}
    const label = newRoomName.trim() || id;
    forgottenRooms.delete(`${newRoomKind}:${id}`);
    persistRoom(newRoomKind, id, label, true, mode);
    closeNewRoomSheet(false);
    enterRoom(id, newRoomKind, label, false);
    creatingRoom = false;
  }

  function generateNewRoomPassphrase() {
    newRoomPassword = genRoomPassphrase();
    showNewPw = true;
    newPwShownByUser = false;
    triggerHaptic('light');
  }

  async function copyNewRoomPassphrase() {
    if (!newRoomPassword) return;
    newPwCopied = await copyText(newRoomPassword);
    if (newPwCopied) triggerHaptic('light');
    clearTimeout(newPwCopiedTimer);
    newPwCopiedTimer = setTimeout(() => { newPwCopied = false; }, 1500);
  }

  // Existing entries keep their label, pin and any passkey-wrapped secret —
  // only touched (optionally renamed); fresh ones are stored without secret.
  const reportedModes = new Map<string, ChatMode>();

  function syncRoomMode(roomId: string, mode: ChatMode) {
    if (wiping || locked) return;
    reportedModes.set(roomId, mode);
    const epoch = wipeEpoch;
    void (async () => {
      try {
        const known = await getRoom('chat', roomId);
        if (!known || known.mode === mode || locked || wiping || wipeEpoch !== epoch) return;
        await setRoomMode(known, mode);
        if (!wiping && wipeEpoch === epoch) await loadRooms();
      } catch {}
    })();
  }

  function persistRoom(kind: 'chat' | 'whiteboard', roomId: string, label: string, rename = false, mode: ChatMode = 'live') {
    if (wiping || locked || !validRoomId(roomId)) return;
    const epoch = wipeEpoch;
    void (async () => {
      try {
        const known = await getRoom(kind, roomId);
        if (locked || wiping || wipeEpoch !== epoch || forgottenRooms.has(`${kind}:${roomId}`)) return;
        if (known) {
          if (rename && label) await renameRoom(known, label);
          if (locked) return;
          await touchRoom(kind, roomId);
        } else {
          await saveRoom({ kind, roomId, mode: (kind === 'chat' && reportedModes.get(roomId)) || mode, label }, null, { withSecret: false, passkeyName: '' });
        }
        if (!wiping && wipeEpoch === epoch) await loadRooms();
      } catch {}
    })();
  }

  let rememberPasswords = $state<boolean | null>(null);
  let rememberOfferOpen = $state(false);
  let rememberOfferDue = $state(false);
  let rememberBusy = $state(false);
  let rememberNeedsConfirm = $state(false);
  let hasPasskeyRef = false;
  const pendingSecrets = new Map<string, { kind: 'chat' | 'whiteboard'; roomId: string; password: string }>();
  let savedSecretIds = $derived(new Set(rooms.filter((room) => room.secret).map((room) => room.id)));

  function noteRoomPassword(kind: 'chat' | 'whiteboard', roomId: string, password: string) {
    if (wiping || locked || shotsMode || !password || !validRoomId(roomId) || rememberPasswords === false) return;
    if (forgottenRooms.has(`${kind}:${roomId}`) || savedSecretIds.has(`${kind}:${roomId}`) || passwordFromLink(kind, roomId)) return;
    pendingSecrets.set(`${kind}:${roomId}`, { kind, roomId, password });
    if (rememberPasswords && vaultSessionKey()) void flushPendingSecrets();
    else rememberOfferDue = true;
  }

  // Forgotten while it is still open: nothing here may save the room again or reopen it later.
  function noteForgotten(kind: 'chat' | 'whiteboard', roomId: string) {
    pendingSecrets.delete(`${kind}:${roomId}`);
    forgottenRooms.add(`${kind}:${roomId}`);
    const here = window.history.state as HistoryEntry | null;
    if (here?.kind === kind && here.roomId === roomId) window.history.replaceState(markForgotten(here), '', window.location.href);
  }

  function noteSavedAgain(kind: 'chat' | 'whiteboard', roomId: string) {
    if (wiping) return;
    forgottenRooms.delete(`${kind}:${roomId}`);
    const here = window.history.state as HistoryEntry | null;
    if (here?.forgotten && here.kind === kind && here.roomId === roomId) window.history.replaceState(withoutForgottenMark(here), '', window.location.href);
    saveLastView();
    void loadRooms();
  }

  async function flushPendingSecrets() {
    if (!rememberPasswords || !vaultSessionKey() || locked || wiping || !pendingSecrets.size) return;
    const epoch = wipeEpoch;
    for (const [id, item] of [...pendingSecrets]) {
      if (locked) return;
      pendingSecrets.delete(id);
      try {
        const known = await getRoom(item.kind, item.roomId);
        if (wiping || wipeEpoch !== epoch) return;
        if (locked) { pendingSecrets.set(id, item); return; }
        if (known?.secret || forgottenRooms.has(id)) continue;
        const mode = (item.kind === 'chat' && reportedModes.get(item.roomId)) || known?.mode || 'live';
        const label = known?.label ?? labelForRoom(item.roomId, item.roomId, item.kind);
        await saveRoom({ kind: item.kind, roomId: item.roomId, mode, label }, { type: 'password', value: item.password }, { withSecret: true, passkeyName: '' });
        const wiped = wiping || wipeEpoch !== epoch;
        if (wiped || forgottenRooms.has(id)) {
          const written = await getRoom(item.kind, item.roomId).catch(() => null);
          if (written) await forgetRoom(written).catch(() => {});
          if (wiped) return;
        }
      } catch {}
    }
    if (!wiping && wipeEpoch === epoch) await loadRooms();
  }

  $effect(() => {
    if (!rememberOfferDue || activeView !== 'hub' || locked || openOverlayKey || callRoom || wiping) return;
    rememberOfferDue = false;
    if (rememberPasswords === false) return;
    if (rememberPasswords && (vaultSessionKey() || !pendingSecrets.size)) return;
    const epoch = wipeEpoch;
    void vaultState().then(async (state) => {
      vaultKnown = state;
      if (state === 'names') { pendingSecrets.clear(); return; }
      hasPasskeyRef = Boolean(await warmPasskeyRef());
      if (wiping || wipeEpoch !== epoch || activeView !== 'hub' || locked || openOverlayKey || callRoom) { rememberOfferDue = true; return; }
      if (rememberPasswords === false || (rememberPasswords && (vaultSessionKey() || !pendingSecrets.size))) return;
      rememberNeedsConfirm = rememberPasswords === true;
      rememberOfferOpen = true;
    }).catch(() => {});
  });

  // Runs inside the tap: the passkey prompt has to start before any storage read, or iOS refuses it.
  async function enableRemember(): Promise<boolean> {
    if (vaultSessionKey()) return true;
    if (vaultKnown === 'new' && !hasPasskeyRef && !rememberNeedsConfirm) {
      const created = await createPasskey('encrypt.click');
      if (created === 'no-prf') { showToast(t(dict, 'app.remember.unsupported'), 'warning'); vaultKnown = 'names'; return false; }
      if (created !== 'ok') { showToast(t(dict, 'app.remember.failed'), 'warning'); return false; }
      vaultKnown = 'locked';
      hasPasskeyRef = true;
      if (vaultSessionKey()) return true;
      rememberNeedsConfirm = true;
      return false;
    }
    if (await unlockVault()) return true;
    showToast(t(dict, 'app.remember.failed'), 'warning');
    return false;
  }

  async function acceptRemember() {
    if (rememberBusy) return;
    rememberBusy = true;
    try {
      if (!(await enableRemember())) return;
      rememberPasswords = true;
      saveRememberPasswords(true);
      rememberNeedsConfirm = false;
      if (rememberOfferOpen) { rememberOfferOpen = false; consumeOverlayGuard(); }
      void vaultState().then((v) => { vaultKnown = v; }).catch(() => {});
      await flushPendingSecrets();
      triggerHaptic('success');
      showToast(t(dict, 'app.remember.done'), 'success');
    } finally {
      rememberBusy = false;
    }
  }

  function declineRemember() {
    if (rememberPasswords !== true) {
      rememberPasswords = false;
      saveRememberPasswords(false);
    }
    dismissRemember();
  }

  function dismissRemember() {
    pendingSecrets.clear();
    rememberNeedsConfirm = false;
    if (rememberOfferOpen) { rememberOfferOpen = false; consumeOverlayGuard(); }
  }

  let rememberToggleKey = $state(0);
  async function toggleRemember() {
    if (rememberPasswords) {
      rememberPasswords = false;
      saveRememberPasswords(false);
      pendingSecrets.clear();
      return;
    }
    await acceptRemember();
    if (!rememberPasswords) rememberToggleKey++;
  }

  let joiningRoom = false;
  function handleJoinRoom() {
    if (joiningRoom || locked) return;
    const id = normalizeRoomId(joinRoomId);
    joinAttempted = true;
    if (!id) {
      triggerHaptic('warning');
      void focusFirstInvalid(document.querySelector('[data-app-overlay="join"]'));
      return;
    }
    triggerHaptic('medium');
    joiningRoom = true;
    if (joinRoomPassword) {
      try {
        sessionStorage.removeItem('chat-room-config');
        handOffPassword('chat', id, joinRoomPassword);
      } catch {}
    } else dropPasswordFromLink('chat', id);
    closeJoinRoomSheet(false);
    forgottenRooms.delete(`chat:${id}`);
    persistRoom('chat', id, id);
    enterRoom(id, 'chat', labelForRoom(id, id, 'chat'), false);
    joiningRoom = false;
  }

  function pickLanguage(code: Locale) {
    langSheetOpen = false;
    overlayGuard = false;
    const target = code === 'en' ? '/app' : `/${code}/app`;
    window.history.replaceState({ view: 'hub', tab: activeTab }, '', window.location.href);
    window.location.href = `/_lang/${code}?to=${encodeURIComponent(target)}`;
  }

  let latestVersion = $state<AppVersion | null>(null);
  let updateToastOpen = $state(false);
  let dismissedUpdate = '';
  let checkingUpdate = $state(false);
  const updateAvailable = $derived(Boolean(latestVersion && !isDevBuild && latestVersion.commit !== CURRENT_VERSION.commit));

  async function checkForUpdate(manual = false) {
    if (checkingUpdate) return;
    if (manual) checkingUpdate = true;
    try {
      const latest = await fetchLatestVersion();
      if (!latest) {
        if (manual) showToast(t(dict, 'app.settings.updateCheckFailed'), 'warning');
        return;
      }
      latestVersion = latest;
      if (isDevBuild) {
        if (manual) showToast(t(dict, 'app.settings.upToDate'), 'success');
        return;
      }
      if (latest.commit === CURRENT_VERSION.commit) {
        if (manual) showToast(t(dict, 'app.settings.upToDate'), 'success');
        return;
      }
      if (dismissedUpdate !== latest.commit || manual) updateToastOpen = true;
    } finally {
      checkingUpdate = false;
    }
  }

  function dismissUpdateToast() {
    updateToastOpen = false;
    if (latestVersion) dismissedUpdate = latestVersion.commit;
  }

  let updating = false;
  async function updateApp() {
    if (updating) return;
    updating = true;
    updateToastOpen = false;
    triggerHaptic('medium');
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      await reg?.update().catch(() => {});
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key.startsWith('encrypt-')).map((key) => caches.delete(key)));
    } catch {}
    const url = new URL('/app', window.location.origin);
    url.searchParams.set('v', String(Date.now()));
    window.location.replace(url.href);
  }

  let wiping = false;
  let wipeEpoch = 0;
  const forgottenRooms = new Set<string>();

  const LAST_VIEW_KEY = 'encrypt.click:chat-last-view';
  const LAST_VIEW_TTL_MS = 2 * 60 * 60 * 1000;

  function readLastView(): { room: string | null; kind: string | null; tab: string | null } | null {
    try {
      const raw = JSON.parse(localStorage.getItem(LAST_VIEW_KEY) ?? 'null');
      if (!raw || typeof raw.at !== 'number' || Date.now() - raw.at > LAST_VIEW_TTL_MS) return null;
      const room = typeof raw.room === 'string' && validRoomId(raw.room) ? raw.room : null;
      const kind = raw.kind === 'whiteboard' ? 'whiteboard' : 'chat';
      const tab = ['chats', 'boards', 'files', 'settings'].includes(raw.tab) ? (raw.tab as string) : null;
      return room || tab ? { room, kind: room ? kind : null, tab: room ? null : tab } : null;
    } catch {
      return null;
    }
  }

  function saveLastView() {
    if (!ready || locked || wiping || isWipeInProgress()) return;
    const kind = activeView === 'board' ? 'whiteboard' : 'chat';
    const entry = activeView === 'hub' || forgottenRooms.has(`${kind}:${activeRoomId}`) ? { tab: activeTab } : { room: activeRoomId, kind };
    try { localStorage.setItem(LAST_VIEW_KEY, JSON.stringify({ ...entry, at: Date.now() })); } catch {}
  }

  $effect(saveLastView);


  let lockEnabled = $state(false);
  let lockAvailable = $state(false);
  let vaultKnown = $state<VaultState | null>(null);
  let locked = $state(false);
  let lockBusy = $state(false);
  let lockToggleKey = $state(0);
  let lockError = $state('');
  let unlockAbort: AbortController | null = null;
  // Where navigation wanted to go while locked; only the latest request is opened after unlocking.
  let deferredOpen: (() => void) | null = null;
  let skipNextPop = false;
  let shareKept = $state(false);
  let lockEl = $state<HTMLElement | null>(null);

  $effect(() => {
    const el = lockEl;
    if (!locked || !el) return;
    const before = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    (el.querySelector<HTMLElement>('.app-lock__btn:not([disabled])') ?? el).focus({ preventScroll: true });
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  });

  $effect(() => {
    if (locked && !lockBusy && lockEl && (document.activeElement === document.body || !lockEl.contains(document.activeElement))) {
      lockEl.querySelector<HTMLElement>('.app-lock__btn')?.focus({ preventScroll: true });
    }
  });

  function showHub() {
    activeView = 'hub';
    activeRoomId = '';
    activeRoomLabel = '';
    roomEnteredViaPush = false;
    boardReturnRoom = null;
    roomConn = 'connected';
    roomReconnect = null;
  }

  function endActiveCall() {
    if (callRoom || roomCallState.active) roomHangup?.();
    callRoom = null;
    roomCallState = { ready: false, joining: false, active: false };
  }

  function showRoom(target: RoomTarget) {
    activeRoomId = target.roomId;
    activeRoomLabel = labelForRoom(target.roomId, target.label, target.kind);
    activeView = target.kind === 'whiteboard' ? 'board' : 'room';
    activeTab = tabForKind(target.kind);
    roomEnteredViaPush = target.viaPush;
  }

  async function reopenRoom(target: RoomTarget) {
    if (target.kind === 'whiteboard' && vaultSessionKey()) await handOffSavedBoard(target.roomId);
    if (locked) { deferredOpen = () => void reopenRoom(target); return; }
    if (wiping || activeView !== 'hub') return;
    roomConn = 'loading';
    roomReconnect = null;
    showRoom(target);
  }

  async function openLinkedRoom(kind: 'chat' | 'whiteboard', roomId: string, linkKey: string | null) {
    if (kind === 'whiteboard' && !linkKey && vaultSessionKey()) await handOffSavedBoard(roomId);
    if (locked) { deferredOpen = () => void openLinkedRoom(kind, roomId, linkKey); return; }
    if (wiping) return;
    let noted = Promise.resolve();
    if (linkKey) {
      noted = notePasswordFromLink(kind, roomId, linkKey);
      try {
        sessionStorage.removeItem('chat-room-config');
        sessionStorage.setItem(`${kind === 'whiteboard' ? 'wb-pw' : 'chat-pw'}:${roomId}`, linkKey);
      } catch {}
    }
    window.history.replaceState({ view: 'hub', tab: tabForKind(kind) }, '', withShots(`?tab=${tabForKind(kind)}`));
    enterRoom(roomId, kind, labelForRoom(roomId, roomId, kind), false);
    if (!shotsMode) void noted.then(() => persistRoom(kind, roomId, roomId));
  }

  function dismissOverlays() {
    newRoomSheetOpen = false;
    joinRoomSheetOpen = false;
    langSheetOpen = false;
    prefSheet = null;
    panicDialogOpen = false;
    wipeIssueOpen = false;
    clearBoardDialogOpen = false;
    vaultExportOpen = false;
    vaultExportPw = '';
    vaultExportAttempted = false;
    vaultImportOpen = false;
    vaultImportPw = '';
    vaultImportError = '';
    keysSheetOpen = false;
    actionsRoom = null;
    endRowInteraction();
    renameDialogOpen = false;
    deleteDialogOpen = false;
    clearTimeout(childGuardTimer);
    if (childOverlay) closeChildOverlay();
    childOverlay = false;
    openOverlays = {};
  }

  /** The lock closes everything that holds a room open or a secret typed in; unlocking brings the room back. */
  function engageLock() {
    const open: RoomTarget | null = activeView === 'hub'
      ? null
      : { kind: activeView === 'board' ? 'whiteboard' : 'chat', roomId: activeRoomId, label: activeRoomLabel, viaPush: roomEnteredViaPush };
    prepareLockScreen();
    try { sessionStorage.removeItem('chat-room-config'); } catch {}
    locked = true;
    lockError = '';
    // An upload form already on screen stays, so locking cannot lose a transfer; none is mounted while locked.
    shareKept = ready && activeView === 'hub' && activeTab === 'files';
    if (rememberOfferOpen) {
      rememberOfferOpen = false;
      rememberOfferDue = true;
    }
    closeNewRoomSheet(false);
    closeJoinRoomSheet(false);
    dismissOverlays();
    pendingClearBoard = null;
    if (overlayGuard) {
      overlayGuard = false;
      skipNextPop = true;
      window.history.back();
    }
    endActiveCall();
    if (open) {
      deferredOpen = () => void reopenRoom(open);
      showHub();
    }
    void warmPasskeyRef();
  }

  async function tryUnlock() {
    unlockAbort?.abort();
    const ac = new AbortController();
    unlockAbort = ac;
    lockBusy = true;
    lockError = '';
    try {
      const ok = await unlock({ signal: ac.signal });
      if (ac.signal.aborted) return;
      if (ok) {
        // A room still deriving its key when the lock engaged may have written its password since.
        clearRoomPasswordHandoffs();
        locked = false;
        triggerHaptic('success');
        const open = deferredOpen;
        deferredOpen = null;
        open?.();
        void flushPendingSecrets();
      } else {
        lockError = t(dict, 'app.lock.failed');
        triggerHaptic('warning');
      }
    } finally {
      if (unlockAbort === ac) {
        lockBusy = false;
        unlockAbort = null;
      }
    }
  }

  async function toggleLock() {
    if (lockBusy) {
      lockToggleKey++;
      return;
    }
    if (lockEnabled) {
      lockBusy = true;
      const ok = await confirmPresence();
      lockBusy = false;
      if (!ok) {
        lockToggleKey++;
        showToast(t(dict, 'app.lock.failed'), 'warning');
        return;
      }
      clearLock();
      lockEnabled = false;
      return;
    }
    if (!lockAvailable) {
      lockToggleKey++;
      showToast(t(dict, 'app.lock.unsupported'), 'warning');
      return;
    }
    lockBusy = true;
    const result = await enableLock('encrypt.click', vaultKnown);
    lockBusy = false;
    if (result.ok) {
      lockEnabled = true;
      triggerHaptic('success');
      void vaultState().then((v) => { vaultKnown = v; });
    } else {
      lockToggleKey++;
      showToast(`${t(dict, 'app.lock.enableFailed')} (${result.detail})`, 'warning');
    }
  }

  // Storage shared with other windows is left alone when only this one is behind on a wipe that has finished.
  function wipeLocalSecrets(shared = true) {
    reportedModes.clear();
    pendingSecrets.clear();
    rememberOfferDue = false;
    rememberOfferOpen = false;
    rememberPasswords = null;
    hasPasskeyRef = false;
    unlockAbort?.abort();
    unlockAbort = null;
    deferredOpen = null;
    if (shared) {
      resetRememberPasswords();
      clearLock();
      lockEnabled = false;
      locked = false;
    }
    lockBusy = false;
    lockError = '';
    try { wipeRoomStorage(shared ? localStorage : null, sessionStorage); } catch {}
  }

  async function handlePanic() {
    if (wiping) return;
    wiping = true;
    wipeEpoch++;
    beginWipeEpoch();
    panicDialogOpen = false;
    triggerHaptic('warning');
    endActiveCall();
    showHub();
    let erased = false;
    let revoked = false;
    try {
      suppressLocalBoards();
      // Broadcast first so sibling tabs and in-flight board saves see the flag
      // before IndexedDB deletes finish.
      try { localStorage.setItem(PANIC_FLAG, String(Date.now())); } catch {}
      renewDeviceMark();
      keysSheetOpen = false;
      const [push, ...data] = await Promise.allSettled([forgetPushRooms(), forgetEverything(), forgetChatIdentity(), forgetSharePasswords(), forgetLocalBoards(), forgetIdentity(), forgetContacts(), clearUserContentCaches()]);
      revoked = push.status === 'fulfilled' && push.value === true;
      erased = data.every((result) => result.status === 'fulfilled') && unconfirmedIdbDeletions().length === 0;
    } catch {
    } finally {
      wipeLocalSecrets();
      // Drop the flag so later board saves are not permanently suppressed in this tab.
      try { localStorage.removeItem(PANIC_FLAG); } catch {}
      // Again, so that a page loaded while the databases were still being deleted drops what it read.
      renewDeviceMark();
      allowLocalBoards();
      endWipeEpoch();
      wiping = false;
    }
    rooms = [];
    if (erased && revoked) {
      consumeOverlayGuard();
      showToast(t(dict, 'app.settings.wipeDone'), false);
      return;
    }
    // The panic dialog's history entry stays for this one, so Back closes it.
    wipeIssue = { data: !erased, push: !revoked };
    wipeIssueOpen = true;
  }

  async function handleVaultExport() {
    if (vaultExportBusy) return;
    vaultExportAttempted = true;
    const password = vaultExportPw.trim();
    if (!password || (!vaultExportWeakOk && !roomPasswordOk(password, ''))) {
      void focusFirstInvalid(document.querySelector('[data-app-overlay="vaultExport"]'));
      return;
    }
    vaultExportBusy = true;
    try {
      const text = await encodeVaultBackup(password);
      if (locked || wiping) return;
      const blob = new Blob([text], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'encrypt-vault-backup.json';
      a.click();
      URL.revokeObjectURL(url);
      vaultExportOpen = false;
      vaultExportPw = '';
      vaultExportAttempted = false;
      consumeOverlayGuard();
      showToast(t(dict, 'app.backup.exportDone'), 'success');
    } catch {
      showToast(t(dict, 'app.backup.exportError'), 'warning');
    } finally {
      vaultExportBusy = false;
    }
  }

  async function handleVaultImportFile(e: Event) {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file || vaultImportBusy) return;
    vaultImportBusy = true;
    vaultImportError = '';
    try {
      const rows = await decodeVaultBackup(await file.text(), vaultImportPw.trim());
      if (locked || wiping) return;
      const count = await importVaultRows(rows);
      await loadRooms();
      vaultImportOpen = false;
      vaultImportPw = '';
      if (vaultImportInput) vaultImportInput.value = '';
      consumeOverlayGuard();
      showToast(t(dict, count ? 'app.backup.importDone' : 'app.backup.importEmpty').replace('{n}', String(count)), count ? 'success' : 'warning');
    } catch {
      vaultImportError = t(dict, 'app.backup.importError');
    } finally {
      vaultImportBusy = false;
    }
  }

  onMount(() => {
    if ((window as Window & { __encryptAppRedirect?: boolean }).__encryptAppRedirect) return;
    const state = loadThemeState();
    platform = state.platform;
    appearance = state.appearance;
    amoled = Boolean(state.amoled);
    seed = state.seed;
    scheme = applyTheme(state);
    if (appShotsEnabled()) {
      const q = new URLSearchParams(window.location.search);
      // Prefer ?platform=; otherwise keep the skin already chosen by /app bootstrap
      // (UA / localStorage → data-app-platform). Never flip Konsta to iOS on top of
      // Material tokens — that mixed chrome is what broke Android store shots.
      const qp = q.get('platform');
      const boot = document.documentElement.dataset.appPlatform;
      platform = qp === 'material' || qp === 'ios'
        ? qp
        : boot === 'material' || boot === 'ios'
          ? boot
          : state.platform;
      appearance = q.get('scheme') === 'light' ? 'light' : 'dark';
      scheme = applyTheme({ platform, appearance, seed, amoled });
    }
    hapticsMode = loadHapticsMode();
    hapticsOk = hapticsAvailable();
    if (hapticsOk) installHapticGrant();
    reduceMotion = loadReduceMotion();
    applyReduceMotion(reduceMotion);
    reduceTransparency = loadReduceTransparency() ?? systemReducedTransparency();
    applyReduceTransparency(reduceTransparency);
    keepAwake = loadKeepAwake();
    defaultRoomMode = loadDefaultRoomMode();
    lockTimeoutMs = loadLockTimeoutMs();
    rememberPasswords = loadRememberPasswords();
    refreshNotifPermission();

    lockEnabled = storedLock() !== null;
    if (lockEnabled) engageLock();
    ready = true;
    void lockSupported().then((ok) => { lockAvailable = ok; });
    void vaultState().then((v) => {
      vaultKnown = v;
      if (v === 'new' && rememberPasswords) { rememberPasswords = null; resetRememberPasswords(); }
    }).catch(() => {});
    void warmPasskeyRef().then((ref) => { hasPasskeyRef = Boolean(ref); });

    let hiddenAt = 0;
    const onVisibility = () => {
      if (document.hidden) {
        hiddenAt = Date.now();
        saveLastView();
        return;
      }
      loadRooms();
      void checkForUpdate(false);
      if (lockEnabled && !locked && shouldLock(hiddenAt, Date.now(), lockTimeoutMs)) {
        engageLock();
      }
      hiddenAt = 0;
    };
    document.addEventListener('visibilitychange', onVisibility);
    void checkForUpdate(false);
    const updateTimer = setInterval(() => void checkForUpdate(false), 30 * 60_000);

    const onOffline = () => showToast(t(dict, 'app.offline'), false);
    const onOnline = () => showToast(t(dict, 'app.backOnline'), false);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);

    const onWipedElsewhere = async (stage: WipeStage) => {
      wiping = true;
      suppressLocalBoards();
      // The page reloads at its URL, and one that names a room would open and save that room again.
      window.history.replaceState({ view: 'hub', tab: 'chats' }, '', '?tab=chats');
      endActiveCall();
      showHub();
      wipeLocalSecrets(stage === 'running');
      lockVaultSession();
      rooms = [];
      keysSheetOpen = false;
      if (stage === 'running') await forgetLocalBoards();
    };
    const stopWatchingWipe = watchDeviceWipe(onWipedElsewhere);

    const schemeQuery = window.matchMedia('(prefers-color-scheme: light)');
    const onScheme = () => {
      if (appearance === 'system') scheme = applyTheme({ platform, appearance, seed, amoled });
    };
    schemeQuery.addEventListener('change', onScheme);
    const transparencyQuery = window.matchMedia('(prefers-reduced-transparency: reduce)');
    const onTransparency = () => {
      if (loadReduceTransparency() !== null) return;
      reduceTransparency = transparencyQuery.matches;
      applyReduceTransparency(reduceTransparency);
    };
    transparencyQuery.addEventListener('change', onTransparency);

    const params = new URLSearchParams(window.location.search);
    let roomParam = params.get('room');
    let kindParam = params.get('kind');
    const linkKey = takeRoomKeyFromHash();
    let tabParam = params.get('tab');
    const forgottenTab = leaveForgottenEntry();
    if (forgottenTab) {
      roomParam = null;
      tabParam = forgottenTab;
    }
    shotsMode = appShotsEnabled(window.location.search);
    if (shotsMode) {
      document.documentElement.dataset.appShots = '1';
      rooms = shotRooms().sort(compareRooms);
      if (!roomParam && !tabParam) tabParam = 'chats';
    } else {
      delete document.documentElement.dataset.appShots;
    }
    if (!shotsMode && !roomParam && !tabParam && !params.get('action')) {
      const last = readLastView();
      if (last) {
        roomParam = last.room;
        kindParam = last.kind;
        tabParam = last.tab;
      }
    }

    if (roomParam && validRoomId(roomParam)) {
      const kind = kindParam === 'whiteboard' ? 'whiteboard' : 'chat';
      activeTab = tabForKind(kind);
      // A link password belongs to the room named in the same link, never to a room restored from the last view.
      void openLinkedRoom(kind, roomParam, params.get('room') ? linkKey : null);
    } else if (tabParam === 'files' || tabParam === 'boards' || tabParam === 'settings' || tabParam === 'chats') {
      activeTab = tabParam;
      if (roomParam) window.history.replaceState({ view: 'hub', tab: activeTab }, '', `?tab=${activeTab}`);
    } else if (roomParam) {
      window.history.replaceState({ view: 'hub', tab: 'chats' }, '', '?tab=chats');
    }
    if (!roomParam && params.get('action') === 'new') {
      const kind = activeTab === 'boards' ? 'whiteboard' : 'chat';
      if (locked) deferredOpen = () => openNewRoom(kind);
      else openNewRoom(kind);
      window.history.replaceState({ view: 'hub', tab: activeTab }, '', `?tab=${activeTab}`);
    }

    const handlePopState = (e: PopStateEvent) => {
      if (skipNextPop) {
        skipNextPop = false;
        return;
      }
      overlayGuard = false;
      dismissOverlays();
      const state = e.state as { view?: ViewState; roomId?: string; kind?: string; label?: string; tab?: TabId; overlay?: boolean } | null;
      if (state) {
        const entry = markForgotten(state.overlay ? { ...state, overlay: false } : state);
        if (entry !== state) window.history.replaceState(entry, '', window.location.href);
      }
      let target: RoomTarget | null = null;
      let tab: string | null | undefined;
      if (state?.view === 'room' || state?.view === 'board') {
        target = { kind: state.kind === 'whiteboard' ? 'whiteboard' : 'chat', roomId: state.roomId || '', label: state.label || '', viaPush: true };
      } else if (state?.view === 'hub') {
        tab = state.tab;
      } else {
        const p = new URLSearchParams(window.location.search);
        const r = p.get('room');
        if (r && validRoomId(r)) target = { kind: p.get('kind') === 'whiteboard' ? 'whiteboard' : 'chat', roomId: r, label: '', viaPush: false };
        else tab = p.get('tab');
      }
      if (locked) {
        deferredOpen = target ? () => void reopenRoom(target) : null;
      }
      if (target && !locked) {
        showRoom(target);
      } else if (!target) {
        activeView = 'hub';
        activeRoomId = '';
        activeRoomLabel = '';
        if (tab === 'files' || tab === 'boards' || tab === 'settings' || tab === 'chats') {
          if (tab !== activeTab) { searchQuery = ''; chatFilter = 'all'; shareKept = false; }
          activeTab = tab;
        }
        roomEnteredViaPush = false;
      }
      boardReturnRoom = null;
      loadRooms();
      if (activeView === 'hub') restoreHubScroll();
    };
    const onKeydown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && Object.values(openOverlays).some(Boolean)) closeTopOverlay();
    };
    window.addEventListener('keydown', onKeydown);
    window.addEventListener('popstate', handlePopState);
    // Leaving for a standalone room page while locked must not carry a room password along.
    const onPageHide = () => { if (locked) clearRoomPasswordHandoffs(); };
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('click', guardLinks, true);
    const onSwMessage = (e: MessageEvent) => {
      const data = e.data as { type?: string; roomId?: unknown } | null;
      if (data?.type !== 'encrypt-open-room' || typeof data.roomId !== 'string' || !validRoomId(data.roomId) || wiping) return;
      if (activeView === 'room' && activeRoomId === data.roomId) return;
      dropPasswordFromLink('chat', data.roomId);
      enterRoom(data.roomId, 'chat', labelForRoom(data.roomId, '', 'chat'));
    };
    navigator.serviceWorker?.addEventListener('message', onSwMessage);

    loadRooms();

    const removeSheetSwipe = installSheetSwipe();
    const removeViewportSync = installViewportSync();
    return () => {
      removeSheetSwipe();
      removeViewportSync();
      window.removeEventListener('keydown', onKeydown);
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('pagehide', onPageHide);
      navigator.serviceWorker?.removeEventListener('message', onSwMessage);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      stopWatchingWipe();
      document.removeEventListener('click', guardLinks, true);
      schemeQuery.removeEventListener('change', onScheme);
      transparencyQuery.removeEventListener('change', onTransparency);
      clearTimeout(toastTimer);
      clearTimeout(lpTimer);
      clearInterval(updateTimer);
    };
  });
</script>

{#snippet roomRow(room: RoomEntry)}
  <ListItem
    class={pressingId === room.id ? 'app-row-press' : actionsRoom?.id === room.id ? 'app-row-active' : ''}
    link
    chevronMaterial={false}
    linkComponent="button"
    linkProps={{ type: 'button' }}
    onClick={() => {
      if (lpFired) {
        lpFired = false;
        return;
      }
      void openSavedRoom(room);
    }}
    onpointerdown={(e: PointerEvent) => {
      actionsAnchor = e.currentTarget as HTMLElement;
      lpX = e.clientX;
      lpY = e.clientY;
      rowPressStart(room);
    }}
    onpointerup={rowPressEnd}
    onpointercancel={rowPressEnd}
    onpointermove={(e: PointerEvent) => {
      if (Math.abs(e.clientX - lpX) > 10 || Math.abs(e.clientY - lpY) > 10) rowPressEnd();
    }}
    oncontextmenu={(e: MouseEvent) => {
      e.preventDefault();
      actionsAnchor = e.currentTarget as HTMLElement;
      lpFired = true;
      openRowActions(room, false);
    }}
    title={room.label || room.roomId}
    subtitle={modeLabel(room)}
  >
    {#snippet media()}
      <div
        class="w-10 h-10 rounded-full shrink-0"
        style="background: {identiconBackground(room.roomId)}"
        aria-hidden="true"
      ></div>
    {/snippet}
    {#snippet after()}
      <span class="app-row-meta">
        {#if room.pinned}
          <span class="app-row-meta__icon"><AppIcons name="pin" size={13} /></span>
          <span class="sr-only">{t(dict, 'app.filter.pinned')}</span>
        {/if}
        {#if room.kind !== 'whiteboard' && room.mode && room.mode !== 'live'}
          <span class="app-row-meta__icon"><AppIcons name="timer" size={13} /></span>
        {/if}
        {#if notifyRooms.has(room.roomId)}
          <span class="app-row-meta__icon"><AppIcons name="bell" size={13} /></span>
          <span class="sr-only">{t(dict, 'app.row.notifyOnDone')}</span>
        {/if}
        <span class="app-row-meta__time">{rowStamp(room.lastSeen)}</span>
      </span>
    {/snippet}
  </ListItem>
{/snippet}

{#snippet newNameLabel()}<label for="app-new-name">{t(dict, 'app.new.name')}</label>{/snippet}
{#snippet newPwLabel()}<label for="app-new-pw">{t(dict, 'app.new.password')}</label>{/snippet}
{#snippet joinIdLabel()}<label for="app-join-id">{t(dict, 'app.join.id')}</label>{/snippet}
{#snippet joinPwLabel()}<label for="app-join-pw">{t(dict, 'app.join.password')}</label>{/snippet}
{#snippet newNameError()}<span id="app-new-name-error">{t(dict, 'chat.roomNameRequired')}</span>{/snippet}
{#snippet joinIdErrorText()}<span id="app-join-id-error">{t(dict, 'app.join.idRequired')}</span>{/snippet}
{#snippet newPwError()}<span id="app-new-pw-error">{t(dict, newPwChecks.length ? 'app.new.passwordWeak' : 'app.new.passwordShort')}</span>{/snippet}

{#snippet toastDismiss()}
  <button type="button" class="app-toast__close" tabindex={toastOpen ? 0 : -1} onclick={() => (toastOpen = false)} aria-label={t(dict, 'app.close')}>
    <AppIcons name="close" size={20} />
  </button>
{/snippet}

{#snippet sheetHeader(title: string, onClose: () => void, confirm?: { label: string; disabled: boolean; run: () => void }, id?: string)}
  {#if platform === 'ios'}
    <div class="app-sheet-bar">
      {#if confirm}
        <button type="button" class="app-sheet-bar__btn" onclick={onClose} aria-label={t(dict, 'app.cancel')}>
          <AppIcons name="close" size={19} />
        </button>
      {:else}
        <span class="app-sheet-bar__btn app-sheet-bar__btn--spacer" aria-hidden="true"></span>
      {/if}
      <h3 id={id} class="app-sheet-bar__title">{title}</h3>
      {#if confirm}
        <button type="button" class="app-sheet-bar__btn app-sheet-bar__btn--confirm" onclick={confirm.run} disabled={confirm.disabled} aria-label={confirm.label}>
          <AppIcons name="check" size={20} />
        </button>
      {:else}
        <button type="button" class="app-sheet-bar__btn" onclick={onClose} aria-label={t(dict, 'app.close')}>
          <AppIcons name="close" size={19} />
        </button>
      {/if}
    </div>
  {:else}
    <div class="app-sheet-headline-row">
      <h3 id={id} class="app-sheet-headline">{title}</h3>
      <button type="button" class="app-sheet-headline__close" onclick={onClose} aria-label={t(dict, confirm ? 'app.cancel' : 'app.sheet.close')}>
        <AppIcons name="close" size={20} />
      </button>
    </div>
  {/if}
{/snippet}

{#snippet choiceRow(title: string, selected: boolean, pick: () => void, text?: string, tabstop?: number, swatch?: string)}
  {#if platform === 'material'}
    <ListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button', role: 'radio', 'aria-checked': selected, ...(tabstop === undefined ? {} : { tabindex: tabstop }) }} {title} {text} onClick={pick}>
      {#snippet media()}<span class="app-radio" class:app-radio--on={selected} aria-hidden="true"></span>{/snippet}
      {#snippet after()}
        {#if swatch}<span class="app-seed-swatch" style="background: {swatch}" aria-hidden="true"></span>{/if}
      {/snippet}
    </ListItem>
  {:else}
    <ListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button', role: 'radio', 'aria-checked': selected, ...(tabstop === undefined ? {} : { tabindex: tabstop }) }} {title} {text} onClick={pick}>
      {#snippet after()}
        {#if selected}<AppIcons name="check" size={20} class="text-[var(--app-tint)]" />{/if}
      {/snippet}
    </ListItem>
  {/if}
{/snippet}

{#snippet settingIcon(name: IconName, tone: 'accent' | 'warn' | 'danger' | 'neutral' = 'accent')}
  {#if platform === 'ios'}
    <span class="app-icon-tile app-icon-tile--{tone}" aria-hidden="true"><AppIcons {name} size={17} /></span>
  {:else}
    <span class="app-icon-plain" class:app-icon-plain--danger={tone === 'danger'} aria-hidden="true"><AppIcons {name} size={24} /></span>
  {/if}
{/snippet}

{#snippet hubTitle()}
  <span class="app-hub-label">{t(dict, `app.tab.${activeTab}`)}</span>
{/snippet}

{#snippet hubPlus()}
  <button
    type="button"
    class="w-11 h-11 flex items-center justify-center rounded-full"
    onclick={() => openNewRoom(activeTab === 'boards' ? 'whiteboard' : 'chat')}
    aria-label={t(dict, activeTab === 'boards' ? 'app.new.titleBoard' : 'app.new.titleChat')}
  >
    <AppIcons name="plus" size={22} />
  </button>
{/snippet}

{#snippet roomBar()}
  <Navbar
    class="app-room-bar {platform === 'material' ? 'app-bar ' : ''}{activeView === 'room' && roomAway ? 'chat-away ' : ''}z-40"
    role="banner"
    centerTitle={true}
    titleClass="app-room-title"
  >
    {#snippet left()}
      <NavbarBackLink component="button" type="button" {@attach asButton} text={backLabel} showText={false} iconOnly onClick={leaveRoom} aria-label={`${t(dict, 'common.back')}: ${backLabel}`} />
    {/snippet}
    {#snippet title()}
      <h1 class="app-room-heading">
        {#if activeView === 'room'}
          <button
            type="button"
            class="app-nav-title block truncate w-full text-center"
            onclick={() => roomInfo?.()}
            aria-label={`${activeRoomLabel || activeRoomId}, ${t(dict, 'chat.members')}`}
          >
            {activeRoomLabel || activeRoomId}
          </button>
        {:else}
          <span class="block truncate w-full text-center">{activeRoomLabel || activeRoomId}</span>
        {/if}
      </h1>
    {/snippet}
    {#snippet subtitle()}
      {#if roomConn === 'offline'}
        <button
          type="button"
          class="app-conn-status app-conn-status--offline"
          onclick={() => roomReconnect?.()}
          aria-label={`${t(dict, 'app.offline')} – ${t(dict, 'app.room.reconnect')}`}
        >
          {t(dict, 'app.offline')}
        </button>
      {:else if roomConn === 'connecting' || roomConn === 'loading'}
        <button
          type="button"
          class="app-conn-status"
          onclick={() => {
            if (roomConn === 'connecting') roomReconnect?.();
          }}
          aria-label={roomConn === 'connecting'
            ? `${t(dict, 'chat.connecting')} – ${t(dict, 'app.room.reconnect')}`
            : t(dict, 'common.working')}
          disabled={roomConn === 'loading'}
        >
          <span class="app-spinner" aria-hidden="true"></span>
        </button>
      {:else}
        <span class="flex items-center justify-center gap-1 min-w-0 text-[var(--app-label-2)] leading-tight">
          <AppIcons name="lock" size={10} />
          <span class="truncate">{t(dict, 'app.room.encrypted')}</span>
        </span>
      {/if}
    {/snippet}
    {#snippet right()}
      {#if activeView === 'room'}
        <button
          type="button"
          class="app-nav-btn shrink-0 w-11 h-11 flex items-center justify-center {platform === 'ios' ? 'rounded-full' : 'text-primary rounded-lg'}"
          onclick={() => roomCall?.()}
          aria-label={roomCallState.active ? t(dict, 'chat.callInProgress') : t(dict, 'chat.callStart')}
          disabled={!roomCallState.ready && !roomCallState.active}
          aria-busy={roomCallState.joining}
        >
          {#if roomCallState.joining}<span class="app-spinner" aria-hidden="true"></span>{:else}<AppIcons name="call" size={20} />{/if}
        </button>
      {/if}
      {#if activeView === 'board'}
        <button
          type="button"
          class="app-nav-btn shrink-0 w-11 h-11 flex items-center justify-center {platform === 'ios' ? 'rounded-full' : 'text-primary rounded-lg'}"
          onclick={() => boardInvite?.()}
          aria-label={t(dict, 'whiteboard.inviteTitle')}
          aria-haspopup="dialog"
        >
          <AppIcons name={shareIcon} size={20} />
        </button>
      {/if}
      {#if activeView === 'room'}
        <button
          type="button"
          id="chat-room-menu-trigger"
          class="app-nav-btn shrink-0 w-11 h-11 flex items-center justify-center {platform === 'ios' ? 'rounded-full' : 'text-primary rounded-lg'}"
          onclick={() => roomMenu?.()}
          aria-label={t(dict, 'chat.roomMenu')}
          aria-haspopup="menu"
          aria-expanded={roomMenuOpen}
          aria-controls="chat-room-menu"
        >
          <AppIcons name={moreIcon} size={20} />
        </button>
      {/if}
    {/snippet}
  </Navbar>
{/snippet}

{#snippet newRoomFab()}
  {#if platform === 'material' && (activeTab === 'chats' || activeTab === 'boards') && (visibleRooms.length > 0 || searchQuery.trim() || chatFilter !== 'all')}
    <Fab
      class="fixed right-4 z-40"
      style="bottom: calc(5.5rem + env(safe-area-inset-bottom, 0px))"
      text={t(dict, 'app.empty.new')}
      onClick={() => openNewRoom(activeTab === 'boards' ? 'whiteboard' : 'chat')}
    >
      {#snippet icon()}<AppIcons name="plus" size={20} />{/snippet}
    </Fab>
  {/if}
{/snippet}

<App theme={platform} dark={scheme === 'dark'} safeAreas={true}>
  <Page class="app-page-bg h-full flex flex-col overflow-hidden" inert={locked || undefined}>
    {#if !ready}
      <div class="app-skel-hub" role="status" aria-live="polite" aria-label={t(dict, 'common.working')}>
        <div class="app-skel-hub__bar">
          <span class="app-skel app-skel--title"></span>
        </div>
        <div class="app-skel-hub__tools">
          <span class="app-skel app-skel--search"></span>
          <div class="app-skel-hub__filter" aria-hidden="true">
            <span class="app-skel app-skel--chip"></span>
            <span class="app-skel app-skel--chip"></span>
            <span class="app-skel app-skel--chip"></span>
          </div>
        </div>
        <div class="app-skel-hub__list">
          {#each [72, 58, 80, 48, 66] as width, i (i)}
            <div class="app-skel-row">
              <span class="app-skel app-skel--avatar"></span>
              <span class="app-skel-row__lines">
                <span class="app-skel app-skel--line" style="width: {width}%"></span>
                <span class="app-skel app-skel--sm"></span>
              </span>
              <span class="app-skel app-skel--meta"></span>
            </div>
          {/each}
        </div>
      </div>
    {:else if activeView === 'room'}
      {@render roomBar()}
    {:else if activeView === 'board'}
      {@render roomBar()}
      {#if !locked}
        <div class="app-wb-wrapper">
          <Whiteboard
            roomId={activeRoomId}
            {locale}
            {dict}
            appMode={true}
            initialPassword={boardSessionPassword(activeRoomId)}
            onPasswordAccepted={(password) => noteRoomPassword('whiteboard', activeRoomId, password)}
            onForgotten={() => noteForgotten('whiteboard', activeRoomId)}
            onRoomSaved={() => noteSavedAgain('whiteboard', activeRoomId)}
            onExitApp={leaveRoom}
            onConnStatus={(s) => (roomConn = s)}
            onHaptic={triggerHaptic}
            bind:requestReconnect={roomReconnect}
            bind:requestInvite={boardInvite}
            onOverlayChange={onChildOverlay}
            bind:closeOverlay={closeChildOverlay}
            onClearRequest={(doClear) => {
              pendingClearBoard = doClear;
              clearBoardDialogOpen = true;
            }}
          />
        </div>
      {/if}
    {:else}
      {@const showPlus = platform === 'ios' && (activeTab === 'chats' || activeTab === 'boards')}
      <main class="flex-1 overflow-y-auto min-h-0 app-scroll" class:app-scroll--scrolled={hubScrolled} bind:this={scroller} onscroll={() => { hubScrolled = (scroller?.scrollTop ?? 0) > 2; }}>
        {#if showPlus}
          <Navbar large={!shotsMode} transparent class="app-hub-bar z-40">
            {#snippet title()}{@render hubTitle()}{/snippet}
            {#snippet right()}{@render hubPlus()}{/snippet}
          </Navbar>
        {:else if platform === 'ios'}
          <Navbar large={!shotsMode} transparent class="app-hub-bar z-40">
            {#snippet title()}{@render hubTitle()}{/snippet}
          </Navbar>
        {:else}
          <Navbar class="app-bar app-hub-bar z-40">
            {#snippet title()}{@render hubTitle()}{/snippet}
          </Navbar>
        {/if}

      {#if activeTab === 'chats' || activeTab === 'boards'}
        <div class="app-content px-4 pt-2 pb-1" use:labelSearchButtons={{ cancel: t(dict, 'app.cancel'), clear: t(dict, 'emoji.clearSearch') }}>
          <Searchbar
            class="mx-0! w-full!"
            bind:value={searchQuery}
            onClear={() => (searchQuery = '')}
            onDisable={() => (searchQuery = '')}
            disableButton={platform === 'ios'}
            placeholder={t(dict, 'app.search')}
          />
          {#if activeTab === 'chats'}
            <div class="app-filter-hit" use:segmentHitSlop>
              <Segmented strong rounded class="app-filter" colors={{ strongHighlightBgMaterial: 'bg-md-light-secondary-container dark:bg-md-dark-secondary-container' }}>
                {#each [['all', 'app.filter.all'], ['ttl', 'app.filter.ttl'], ['pinned', 'app.filter.pinned']] as [value, key] (value)}
                  <SegmentedButton active={chatFilter === value} aria-pressed={chatFilter === value} onClick={() => { chatFilter = value as typeof chatFilter; triggerHaptic('light'); }}>
                    <span class="app-seg">
                      {#if platform === 'material' && chatFilter === value}<AppIcons name="check" size={16} />{/if}
                      {t(dict, key)}
                    </span>
                  </SegmentedButton>
                {/each}
              </Segmented>
            </div>
          {/if}
        </div>

        <div class="app-content">
          {#if visibleRooms.length > 0}
            <List strong inset dividersMaterial={false} class="app-group my-3!">
              {#each visibleRooms as room (room.id)}
                {@render roomRow(room)}
              {/each}
            </List>
          {:else if searchQuery.trim() || chatFilter !== 'all'}
            {@const filtered = !searchQuery.trim()}
            <div class="px-8 py-16 text-center flex flex-col items-center">
              <div class="w-16 h-16 rounded-lg mb-4 flex items-center justify-center bg-[var(--app-fill)] text-[var(--app-label-3)]">
                <AppIcons name={filtered ? (chatFilter === 'pinned' ? 'pin' : 'timer') : 'search'} size={28} />
              </div>
              <p class="text-[17px] font-semibold text-[var(--app-label)]">
                {t(dict, filtered ? (chatFilter === 'pinned' ? 'app.empty.noPinned' : 'app.empty.noTtl') : 'app.empty.noResults')}
              </p>
              <p class="text-[14px] text-[var(--app-label-2)] mt-1 max-w-[260px]">
                {t(dict, filtered ? (chatFilter === 'pinned' ? 'app.empty.noPinnedHint' : 'app.empty.noTtlHint') : 'app.empty.noResultsHint')}
              </p>
              {#if filtered}
                <Button rounded tonal class="app-hit-btn app-tonal-btn px-5 w-auto! whitespace-nowrap mt-6" onClick={() => { chatFilter = 'all'; triggerHaptic('light'); }}>
                  {t(dict, 'app.filter.showAll')}
                </Button>
              {/if}
            </div>
          {:else}
            <div class="app-empty px-6 py-16 text-center flex flex-col items-center">
              <div class="w-16 h-16 rounded-lg mb-4 flex items-center justify-center bg-[var(--app-fill)] text-[var(--app-label-3)]">
                <AppIcons name={activeTab === 'boards' ? 'whiteboard' : 'chat'} size={30} />
              </div>
              <p class="text-[17px] font-semibold text-[var(--app-label)]">
                {t(dict, activeTab === 'boards' ? 'app.empty.boards' : 'app.empty.chats')}
              </p>
              <p class="text-[14px] text-[var(--app-label-2)] mt-1 mb-6 max-w-[240px]">
                {t(dict, activeTab === 'boards' ? 'app.empty.hintBoards' : 'app.empty.hint')}
              </p>
              <div class="flex flex-wrap gap-3 justify-center">
                <Button rounded class="app-hit-btn px-5 w-auto! whitespace-nowrap" onClick={() => openNewRoom(activeTab === 'boards' ? 'whiteboard' : 'chat')}>
                  <span class="app-btn-label"><AppIcons name="plus" size={16} />{t(dict, 'app.empty.new')}</span>
                </Button>
                {#if activeTab === 'chats'}
                  <Button rounded tonal class="app-hit-btn app-tonal-btn px-5 w-auto! whitespace-nowrap" onClick={() => { joinRoomSheetOpen = true; }}>
                    <span class="app-btn-label"><AppIcons name="join" size={16} />{t(dict, 'app.empty.join')}</span>
                  </Button>
                {/if}
              </div>
            </div>
          {/if}

          {#if visibleRooms.length > 0 && activeTab === 'chats'}
            <List strong inset dividersMaterial={false} class="app-group my-3!">
              <ListItem
                link
                chevron={false}
                linkComponent="button"
                linkProps={{ type: 'button' }}
                title={t(dict, 'app.join.row')}
                onClick={() => { joinRoomSheetOpen = true; }}
                colors={{ primaryTextIos: 'text-[var(--app-tint)]', primaryTextMaterial: 'text-[var(--app-tint)]' }}
              >
                {#snippet media()}
                  <span class="w-10 h-10 rounded-lg flex items-center justify-center bg-[var(--app-tint-container)] text-[var(--app-on-tint-container)]">
                    <AppIcons name="key" size={17} />
                  </span>
                {/snippet}
              </ListItem>
            </List>
          {/if}
          {#if platform === 'material' && visibleRooms.length > 0}
            <div class="h-20" aria-hidden="true"></div>
          {/if}
        </div>
      {:else if activeTab === 'files'}
        {#if !locked || shareKept}
          <div class="app-upload-wrapper app-content">
            <ShareForm {locale} {dict} appMode />
          </div>
        {/if}
      {:else if activeTab === 'settings'}
        {@const ios = platform === 'ios'}
        <div class="app-content app-settings">
          <BlockTitle>{t(dict, 'app.settings.appearance')}</BlockTitle>
          <List strong inset class="app-group">
            <ListItem
              link
              chevronMaterial={false}
              linkComponent="button"
              linkProps={{ type: 'button' }}
              title={t(dict, 'app.settings.design')}
              after={ios ? designLabel() : undefined}
              class="app-value-row"
              subtitle={ios ? undefined : designLabel()}
              onClick={() => openPrefSheet('platform')}
            >
              {#snippet media()}{@render settingIcon('smartphone')}{/snippet}
            </ListItem>
            <ListItem
              link
              chevronMaterial={false}
              linkComponent="button"
              linkProps={{ type: 'button' }}
              title={t(dict, 'app.settings.theme')}
              after={ios ? themeLabel() : undefined}
              class="app-value-row"
              subtitle={ios ? undefined : themeLabel()}
              onClick={() => openPrefSheet('theme')}
            >
              {#snippet media()}{@render settingIcon(appearance === 'light' ? 'sun' : appearance === 'dark' ? 'moon' : 'monitor')}{/snippet}
            </ListItem>
            {#if !ios}
              <ListItem
                link
                chevronMaterial={false}
                linkComponent="button"
                linkProps={{ type: 'button' }}
                title={t(dict, 'app.settings.seed')}
                class="app-value-row"
                subtitle={seedLabel()}
                onClick={() => openPrefSheet('seed')}
              >
                {#snippet media()}{@render settingIcon('palette')}{/snippet}
              </ListItem>
            {/if}
            <ListItem title={t(dict, 'app.settings.amoled')} subtitle={t(dict, 'app.settings.amoledHint')}>
              {#snippet media()}{@render settingIcon('moon', 'neutral')}{/snippet}
              {#snippet after()}
                <Toggle checked={amoled} {@attach asSwitch(t(dict, 'app.settings.amoled'))} onChange={() => applyAppTheme({ amoled: !amoled })} />
              {/snippet}
            </ListItem>
            {#if ios}
              <ListItem title={t(dict, 'app.settings.reduceTransparency')} subtitle={t(dict, 'app.settings.reduceTransparencyHint')}>
                {#snippet media()}{@render settingIcon('contrast')}{/snippet}
                {#snippet after()}
                  <Toggle
                    checked={reduceTransparency}
                    {@attach asSwitch(t(dict, 'app.settings.reduceTransparency'))}
                    onChange={() => {
                      reduceTransparency = !reduceTransparency;
                      saveReduceTransparency(reduceTransparency);
                      applyReduceTransparency(reduceTransparency);
                      triggerHaptic('light');
                    }}
                  />
                {/snippet}
              </ListItem>
            {/if}
            <ListItem title={t(dict, 'app.settings.reduceMotion')} subtitle={t(dict, 'app.settings.reduceMotionHint')}>
              {#snippet media()}{@render settingIcon('accessible')}{/snippet}
              {#snippet after()}
                <Toggle
                  checked={reduceMotion}
                  {@attach asSwitch(t(dict, 'app.settings.reduceMotion'))}
                  onChange={() => {
                    reduceMotion = !reduceMotion;
                    saveReduceMotion(reduceMotion);
                    applyReduceMotion(reduceMotion);
                    triggerHaptic('light');
                  }}
                />
              {/snippet}
            </ListItem>
            {#if hapticsOk}
              <ListItem
                link
                chevronMaterial={false}
                linkComponent="button"
                linkProps={{ type: 'button' }}
                title={t(dict, 'app.settings.haptics')}
                after={ios ? hapticsLabel() : undefined}
                class="app-value-row"
                subtitle={ios ? undefined : hapticsLabel()}
                onClick={() => openPrefSheet('haptics')}
              >
                {#snippet media()}{@render settingIcon('haptic')}{/snippet}
              </ListItem>
            {/if}
          </List>

          <BlockTitle>{t(dict, 'app.settings.rooms')}</BlockTitle>
          <List strong inset class="app-group">
            <ListItem
              link
              chevronMaterial={false}
              linkComponent="button"
              linkProps={{ type: 'button' }}
              title={t(dict, 'app.settings.defaultRoomMode')}
              after={ios ? roomModeLabel() : undefined}
              class="app-value-row"
              subtitle={ios ? undefined : roomModeLabel()}
              onClick={() => openPrefSheet('roomMode')}
            >
              {#snippet media()}{@render settingIcon(defaultRoomMode === 'ttl' ? 'timer' : 'history')}{/snippet}
            </ListItem>
            <ListItem title={t(dict, 'app.settings.keepAwake')} subtitle={t(dict, 'app.settings.keepAwakeHint')}>
              {#snippet media()}{@render settingIcon('lightbulb')}{/snippet}
              {#snippet after()}
                <Toggle
                  checked={keepAwake}
                  {@attach asSwitch(t(dict, 'app.settings.keepAwake'))}
                  onChange={() => {
                    keepAwake = !keepAwake;
                    saveKeepAwake(keepAwake);
                    triggerHaptic('light');
                  }}
                />
              {/snippet}
            </ListItem>
          </List>

          <BlockTitle>{t(dict, 'app.settings.app')}</BlockTitle>
          <List strong inset class="app-group">
            <ListItem
              link
              chevronMaterial={false}
              linkComponent="button"
              linkProps={{ type: 'button' }}
              title={t(dict, 'app.settings.language')}
              after={ios ? languageName() : undefined}
              class="app-value-row"
              subtitle={ios ? undefined : languageName()}
              onClick={() => { langSheetOpen = true; }}
            >
              {#snippet media()}{@render settingIcon('globe')}{/snippet}
            </ListItem>
            {#if notifPermission !== 'unsupported'}
              <ListItem
                link
                linkComponent="button"
                linkProps={{ type: 'button' }}
                chevron={false}
                title={t(dict, 'app.settings.notifications')}
                subtitle={notifLabel()}
                onClick={() => void handleNotificationSetting()}
              >
                {#snippet media()}{@render settingIcon(notifPermission === 'granted' ? 'bell' : 'bell-off')}{/snippet}
              </ListItem>
            {/if}
            <ListItem
              title={t(dict, 'app.settings.version')}
              subtitle={shotsMode ? t(dict, 'app.settings.upToDate') : describeVersion(CURRENT_VERSION, locale)}
            >
              {#snippet media()}{@render settingIcon(updateAvailable ? 'update' : 'check', 'neutral')}{/snippet}
              {#snippet after()}
                {#if !shotsMode && updateAvailable}
                  <Button small rounded tonal class="w-auto! px-3" disabled={updating} onClick={updateApp}>{t(dict, 'app.settings.update')}</Button>
                {:else if !shotsMode && latestVersion && !updateAvailable}
                  <span class="app-version-ok">{t(dict, 'app.settings.upToDate')}</span>
                {/if}
              {/snippet}
            </ListItem>
            {#if !shotsMode && !updateAvailable}
              <ListItem
                link
                linkComponent="button"
                linkProps={{ type: 'button', disabled: checkingUpdate || updating }}
                chevron={false}
                title={checkingUpdate ? t(dict, 'app.settings.checkingUpdates') : t(dict, 'app.settings.checkUpdates')}
                subtitle={t(dict, 'app.settings.checkUpdatesHint')}
                onClick={() => {
                  triggerHaptic('light');
                  void checkForUpdate(true);
                }}
              >
                {#snippet media()}{@render settingIcon('refresh', 'neutral')}{/snippet}
                {#snippet after()}
                  {#if checkingUpdate}<span class="app-spinner" aria-hidden="true"></span>{/if}
                {/snippet}
              </ListItem>
            {/if}
            <ListItem
              link
              linkComponent="button"
              linkProps={{ type: 'button', disabled: clearingCache }}
              chevron={false}
              title={t(dict, 'app.settings.clearCache')}
              subtitle={t(dict, 'app.settings.clearCacheHint')}
              onClick={() => void handleClearCache()}
            >
              {#snippet media()}{@render settingIcon('database', 'warn')}{/snippet}
              {#snippet after()}
                {#if clearingCache}<span class="app-spinner" aria-hidden="true"></span>{/if}
              {/snippet}
            </ListItem>
          </List>

          <BlockTitle>{t(dict, 'app.settings.security')}</BlockTitle>
          <List strong inset class="app-group">
            {#if vaultKnown && vaultKnown !== 'names'}
              <ListItem title={t(dict, 'app.settings.remember')} subtitle={t(dict, 'app.settings.rememberHint')}>
                {#snippet media()}{@render settingIcon('key')}{/snippet}
                {#snippet after()}
                  {#if rememberBusy}<span class="app-spinner me-3" aria-hidden="true"></span>{/if}
                  {#key rememberToggleKey}<Toggle checked={rememberPasswords === true} {@attach asSwitch(t(dict, 'app.settings.remember'))} onChange={toggleRemember} />{/key}
                {/snippet}
              </ListItem>
            {/if}
            <ListItem title={t(dict, 'app.settings.lock')} subtitle={t(dict, 'app.settings.lockHint')}>
              {#snippet media()}{@render settingIcon('lock')}{/snippet}
              {#snippet after()}
                {#if lockBusy}<span class="app-spinner me-3" aria-hidden="true"></span>{/if}
                {#key lockToggleKey}<Toggle checked={lockEnabled} {@attach asSwitch(t(dict, 'app.settings.lock'))} onChange={toggleLock} />{/key}
              {/snippet}
            </ListItem>
            {#if lockEnabled}
              <ListItem
                link
                chevronMaterial={false}
                linkComponent="button"
                linkProps={{ type: 'button' }}
                title={t(dict, 'app.settings.lockTimeout')}
                after={ios ? lockTimeoutLabel() : undefined}
                class="app-value-row"
                subtitle={ios ? undefined : lockTimeoutLabel()}
                onClick={() => openPrefSheet('lockTimeout')}
              >
                {#snippet media()}{@render settingIcon('timer')}{/snippet}
              </ListItem>
            {/if}
            <ListItem
              link
              linkComponent="button"
              linkProps={{ type: 'button' }}
              chevron={false}
              title={t(dict, 'app.backup.export')}
              subtitle={t(dict, 'app.backup.exportHint')}
              onClick={() => { vaultExportPw = ''; vaultExportAttempted = false; vaultExportOpen = true; }}
            >
              {#snippet media()}{@render settingIcon(shareIcon)}{/snippet}
            </ListItem>
            <ListItem
              link
              linkComponent="button"
              linkProps={{ type: 'button' }}
              chevron={false}
              title={t(dict, 'app.backup.import')}
              subtitle={t(dict, 'app.backup.importHint')}
              onClick={() => { vaultImportOpen = true; }}
            >
              {#snippet media()}{@render settingIcon('key')}{/snippet}
            </ListItem>
            <ListItem
              link
              linkComponent="button"
              linkProps={{ type: 'button' }}
              title={t(dict, 'app.settings.keys')}
              subtitle={t(dict, 'app.settings.keysHint')}
              onClick={() => { keysSheetOpen = true; }}
            >
              {#snippet media()}{@render settingIcon('share')}{/snippet}
            </ListItem>
          </List>

          <List strong inset class="app-group">
            <ListItem
              link
              linkComponent="button"
              linkProps={{ type: 'button' }}
              chevron={false}
              subtitle={t(dict, 'app.settings.wipeHint')}
              onClick={() => { panicDialogOpen = true; }}
            >
              {#snippet title()}
                <span class="app-danger-text">{t(dict, 'app.settings.wipe')}</span>
              {/snippet}
              {#snippet media()}{@render settingIcon('trash', 'danger')}{/snippet}
            </ListItem>
          </List>
        </div>
      {/if}

      <Popover class="app-row-menu w-64!" opened={actionsRoom !== null} inert={actionsRoom === null} target={actionsAnchor ?? undefined} onBackdropClick={onActionsBackdrop} data-app-overlay="actions" tabindex="-1">
        <MenuList {@attach asMenu} aria-label={actionTarget?.label || actionTarget?.roomId} onkeydown={onRowMenuKeys}>
          {#each [
            { key: 'pin', title: t(dict, actionTarget?.pinned ? 'app.row.unpin' : 'app.row.pin'), icon: (actionTarget?.pinned ? 'pin-off' : 'pin') as IconName, run: togglePin, danger: false },
            ...(actionTarget && actionTarget.kind !== 'whiteboard' ? [{ key: 'notify', title: t(dict, notifyRooms.has(actionTarget.roomId) ? 'app.row.notifyOff' : 'app.row.notifyOn'), icon: (notifyRooms.has(actionTarget.roomId) ? 'bell-off' : 'bell') as IconName, run: toggleRowNotify, danger: false }] : []),
            { key: 'rename', title: t(dict, 'app.row.rename'), icon: 'pencil' as IconName, run: openRename, danger: false },
            { key: 'remove', title: t(dict, 'app.row.remove'), icon: 'trash' as IconName, run: openDelete, danger: true },
          ] as item (item.key)}
            {#if platform === 'ios'}
              <MenuListItem class={item.danger ? 'app-menu-danger' : ''} role="none" link chevron={false} linkComponent="button" linkProps={{ type: 'button', role: 'menuitem' }} title={item.title} onClick={item.run}>
                {#snippet after()}<AppIcons name={item.icon} size={19} />{/snippet}
              </MenuListItem>
            {:else}
              <MenuListItem class={item.danger ? 'app-menu-danger' : ''} role="none" link chevron={false} linkComponent="button" linkProps={{ type: 'button', role: 'menuitem' }} title={item.title} onClick={item.run}>
                {#snippet media()}<AppIcons name={item.icon} size={22} />{/snippet}
              </MenuListItem>
            {/if}
          {/each}
        </MenuList>
      </Popover>
      </main>

      {@render newRoomFab()}

      {#if callRoom}
        <div class="app-call-return" style={callBarBottom ? `bottom: ${callBarBottom}px` : undefined} role="group" aria-label={t(dict, 'chat.callInCall')}>
          <button type="button" class="app-call-return__main" onclick={() => { const r = callRoom; if (r) enterRoom(r.id, 'chat', r.label, false); }}>
            <span class="app-call-return__dot" aria-hidden="true"></span>
            <span class="app-call-return__text">
              <span class="app-call-return__title">{callRoom.label || callRoom.id}</span>
              <span class="app-call-return__sub">{t(dict, 'chat.callReturn')}</span>
            </span>
          </button>
          <button type="button" class="app-call-return__end" aria-label={t(dict, 'chat.callHangUp')} title={t(dict, 'chat.callHangUp')} onclick={() => roomHangup?.()}>
            <UiIcon name="phone-off" size={20} />
          </button>
        </div>
      {/if}

      <Tabbar
        labels={true}
        icons={true}
        role="navigation"
        aria-label={t(dict, 'app.nav')}
        class={platform === 'ios'
          ? 'app-main-tabbar left-0 bottom-0 fixed z-40'
          : 'app-main-tabbar app-tabbar left-0 bottom-0 fixed z-40'}
      >
        <ToolbarPane>
          <TabbarLink active={activeTab === 'chats'} component="button" linkProps={{ type: 'button' }} aria-current={activeTab === 'chats' ? 'page' : undefined} onclick={() => switchTab('chats')} label={t(dict, 'app.tab.chats')}>
            {#snippet icon()}
              <Icon>
                {#snippet ios()}<AppIcons name="chat" size={26} />{/snippet}
                {#snippet material()}<AppIcons name="chat" size={22} />{/snippet}
              </Icon>
            {/snippet}
          </TabbarLink>
          <TabbarLink active={activeTab === 'files'} component="button" linkProps={{ type: 'button' }} aria-current={activeTab === 'files' ? 'page' : undefined} onclick={() => switchTab('files')} label={t(dict, 'app.tab.files')}>
            {#snippet icon()}
              <Icon>
                {#snippet ios()}<AppIcons name="upload" size={26} />{/snippet}
                {#snippet material()}<AppIcons name="upload" size={22} />{/snippet}
              </Icon>
            {/snippet}
          </TabbarLink>
          <TabbarLink active={activeTab === 'boards'} component="button" linkProps={{ type: 'button' }} aria-current={activeTab === 'boards' ? 'page' : undefined} onclick={() => switchTab('boards')} label={t(dict, 'app.tab.boards')}>
            {#snippet icon()}
              <Icon>
                {#snippet ios()}<AppIcons name="whiteboard" size={26} />{/snippet}
                {#snippet material()}<AppIcons name="whiteboard" size={22} />{/snippet}
              </Icon>
            {/snippet}
          </TabbarLink>
          <TabbarLink active={activeTab === 'settings'} component="button" linkProps={{ type: 'button' }} aria-current={activeTab === 'settings' ? 'page' : undefined} onclick={() => switchTab('settings')} label={t(dict, 'app.tab.settings')}>
            {#snippet icon()}
              <Icon>
                {#snippet ios()}<AppIcons name="settings" size={26} />{/snippet}
                {#snippet material()}<AppIcons name="settings" size={22} />{/snippet}
              </Icon>
            {/snippet}
          </TabbarLink>
        </ToolbarPane>
      </Tabbar>
    {/if}

    {#if ready && !locked && mountedRoomId}
      {#key mountedRoomId}
        <div class="app-room-wrapper" class:app-room-wrapper--hidden={activeView !== 'room'} role={activeView === 'room' ? 'main' : undefined} inert={activeView !== 'room' || undefined}>
          <ChatRoom
            roomId={mountedRoomId}
            roomLabel={activeView === 'room' ? activeRoomLabel : (callRoom?.label ?? activeRoomLabel)}
            {locale}
            {dict}
            appMode={true}
            onOpenBoardApp={openBoardInvite}
            onExitApp={leaveRoom}
            onSavedPassword={savedRoomPassword}
            savedPasswordReady={savedSecretIds.has(`chat:${mountedRoomId}`)}
            onPasswordAccepted={(password) => noteRoomPassword('chat', mountedRoomId, password)}
            onForgotten={() => noteForgotten('chat', mountedRoomId)}
            onRoomSaved={() => noteSavedAgain('chat', mountedRoomId)}
            bind:appAway={roomAway}
            onNotice={showToast}
            onConnStatus={(s) => (roomConn = s)}
            bind:requestReconnect={roomReconnect}
            onShareApp={shareRoom}
            bind:requestCall={roomCall}
            bind:requestHangup={roomHangup}
            bind:requestRoomMenu={roomMenu}
            bind:requestRoomInfo={roomInfo}
            bind:appCallState={roomCallState}
            onOverlayChange={onChildOverlay}
            bind:closeOverlay={closeChildOverlay}
            notifyIntent={notifyIntent?.roomId === mountedRoomId ? notifyIntent.on : null}
            onNotifyIntent={notifyIntentDone}
            onRoomMode={(mode) => syncRoomMode(mountedRoomId, mode)}
          />
        </div>
      {/key}
    {/if}

    <Sheet
      opened={newRoomSheetOpen}
      inert={!newRoomSheetOpen}
      onBackdropClick={() => closeNewRoomSheet()}
      class="app-sheet {platform === 'ios' ? '' : 'app-sheet--tall '}pb-[env(safe-area-inset-bottom)]"
      data-app-overlay="newRoom"
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-new-title"
      tabindex="-1"
    >
      <div class="app-sheet__handle"></div>
      <div class="app-sheet-body">
        {@render sheetHeader(
          t(dict, newRoomKind === 'whiteboard' ? 'app.new.titleBoard' : 'app.new.titleChat'),
          () => closeNewRoomSheet(),
          { label: t(dict, 'app.new.open'), disabled: false, run: handleCreateRoom },
          'app-new-title',
        )}
        <List strong inset class="m-0! app-form">
          <ListInput
            type="text"
            inputId="app-new-name"
            label={newNameLabel}
            placeholder={t(dict, newRoomKind === 'whiteboard' ? 'whiteboard.customRoomIdPlaceholder' : 'chat.customRoomIdPlaceholder')}
            bind:value={newRoomName}
            maxlength={64}
            autocomplete="off"
            autocapitalize="off"
            spellcheck={false}
            error={newRoomNameError ? newNameError : undefined}
            colors={fieldColors}
            {@attach asFieldError(newRoomNameError ? 'app-new-name-error' : null)}
            enterkeyhint="next"
            onkeydown={(e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); newPwInput?.focus(); } }}
          >
            {#snippet media()}
              <span class="text-[var(--app-label-3)]"><AppIcons name="hash" size={18} /></span>
            {/snippet}
          </ListInput>
          <ListInput
            class="app-pass-row"
            label={newPwLabel}
            error={newPwInvalid ? newPwError : undefined}
            colors={fieldColors}
          >
            {#snippet media()}
              <span class="text-[var(--app-label-3)]"><AppIcons name="lock" size={18} /></span>
            {/snippet}
            {#snippet input()}
              <div class="app-passphrase">
                <input
                  bind:this={newPwInput}
                  id="app-new-pw"
                  class="app-passphrase__input"
                  enterkeyhint="go"
                  type={showNewPw ? 'text' : 'password'}
                  placeholder={t(dict, 'app.new.passwordPlaceholder')}
                  bind:value={newRoomPassword}
                  autocomplete="new-password"
                  autocapitalize="off"
                  spellcheck="false"
                  data-lpignore="true"
                  data-1p-ignore
                  data-bwignore="true"
                  aria-invalid={newPwInvalid ? 'true' : undefined}
                  aria-describedby={newPwInvalid ? 'app-new-pw-error app-new-pw-rules' : 'app-new-pw-rules'}
                  oninput={() => {
                    if (!newPwShownByUser) showNewPw = false;
                  }}
                  onkeydown={(e: KeyboardEvent) => { if (e.key === 'Enter') handleCreateRoom(); }}
                />
                <button
                  type="button"
                  class="app-passphrase__btn"
                  aria-label={t(dict, showNewPw ? 'common.hidePassword' : 'common.showPassword')}
                  aria-pressed={showNewPw}
                  title={t(dict, showNewPw ? 'common.hidePassword' : 'common.showPassword')}
                  onclick={() => {
                    showNewPw = !showNewPw;
                    newPwShownByUser = showNewPw;
                  }}
                >
                  <AppIcons name={showNewPw ? 'eye-off' : 'eye'} size={18} />
                </button>
                <button
                  type="button"
                  class="app-passphrase__btn"
                  disabled={!newRoomPassword}
                  aria-label={t(dict, newPwCopied ? 'common.copied' : 'common.copy')}
                  title={t(dict, newPwCopied ? 'common.copied' : 'common.copy')}
                  onclick={copyNewRoomPassphrase}
                >
                  <AppIcons name={newPwCopied ? 'check' : 'copy'} size={18} />
                </button>
                <button
                  type="button"
                  class="app-passphrase__btn"
                  aria-label={t(dict, 'common.generatePassphrase')}
                  title={t(dict, 'common.generatePassphrase')}
                  onclick={generateNewRoomPassphrase}
                >
                  <AppIcons name="dices" size={18} />
                </button>
              </div>
            {/snippet}
          </ListInput>
        </List>
        <div class="app-pass-rules">
          <PasswordChecklist id="app-new-pw-rules" label={t(dict, 'common.passwordRules')} rules={newPwRules} {dict} invalid={newPwInvalid} filled={!!newRoomPassword.trim()} password={newRoomPassword} bind:weakOk={newRoomWeakOk} room />
        </div>
        {#if newRoomKind === 'chat'}
          <List strong inset class="m-0! app-choices" role="radiogroup" aria-label={t(dict, 'chat.retention')} onkeydown={onNewRoomModeKeys}>
            <ListItem
              link
              chevron={false}
              linkComponent="button"
              linkProps={{ type: 'button', role: 'radio', 'aria-checked': newRoomMode === 'live', tabindex: newRoomMode === 'live' ? 0 : -1 }}
              title={t(dict, 'chat.modeLiveTitle')}
              text={t(dict, 'chat.modeLiveHint')}
              onClick={() => pickNewRoomMode('live')}
            >
              {#snippet media()}
                <span class="text-[var(--app-tint)]"><AppIcons name="history" size={20} /></span>
              {/snippet}
              {#snippet after()}
                {#if platform === 'material'}
                  <span class="app-radio" class:app-radio--on={newRoomMode === 'live'} aria-hidden="true"></span>
                {:else if newRoomMode === 'live'}
                  <AppIcons name="check" size={20} class="text-[var(--app-tint)]" />
                {/if}
              {/snippet}
            </ListItem>
            <ListItem
              link
              chevron={false}
              linkComponent="button"
              linkProps={{ type: 'button', role: 'radio', 'aria-checked': newRoomMode === 'ttl', tabindex: newRoomMode === 'ttl' ? 0 : -1 }}
              title={t(dict, 'chat.modeTtlTitle')}
              text={t(dict, 'chat.modeTtlHint')}
              onClick={() => pickNewRoomMode('ttl')}
            >
              {#snippet media()}
                <span class="text-[var(--app-tint)]"><AppIcons name="timer" size={20} /></span>
              {/snippet}
              {#snippet after()}
                {#if platform === 'material'}
                  <span class="app-radio" class:app-radio--on={newRoomMode === 'ttl'} aria-hidden="true"></span>
                {:else if newRoomMode === 'ttl'}
                  <AppIcons name="check" size={20} class="text-[var(--app-tint)]" />
                {/if}
              {/snippet}
            </ListItem>
          </List>
          {#if newRoomMode === 'ttl'}
            <List strong inset class="m-0! app-choices">
              <ListItem>
                <div class="app-retention">
                  <div class="flex items-baseline justify-between gap-3">
                    <label for="app-retention" class="text-[13px] text-[var(--app-label-2)]">{t(dict, 'chat.retention')}</label>
                    <span class="text-[15px] font-semibold text-[var(--app-label)] tabular-nums">{retentionLabel}</span>
                  </div>
                  <Range
                    min={0}
                    max={RETENTION_CHOICES.length - 1}
                    step={1}
                    bind:value={retentionIndex}
                    inputId="app-retention"
                    {@attach asSlider(retentionLabel)}
                  />
                  <div class="flex justify-between text-[12px] text-[var(--app-label-2)]" aria-hidden="true">
                    <span>{formatDuration(RETENTION_CHOICES[0], locale, 'short')}</span>
                    <span>{formatDuration(RETENTION_CHOICES[RETENTION_CHOICES.length - 1], locale, 'short')}</span>
                  </div>
                </div>
              </ListItem>
            </List>
          {/if}
        {/if}
        {#if platform === 'material'}
          <Button large rounded class="w-full" onClick={handleCreateRoom}>
            {t(dict, 'app.new.open')}
          </Button>
        {/if}
      </div>
    </Sheet>

    <Sheet
      opened={keysSheetOpen}
      inert={!keysSheetOpen}
      onBackdropClick={() => { keysSheetOpen = false; consumeOverlayGuard(); }}
      class="app-sheet app-sheet--tall pb-[env(safe-area-inset-bottom)]"
      data-app-overlay="keys"
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-keys-title"
      tabindex="-1"
    >
      <div class="app-sheet__handle"></div>
      <div class="app-sheet-body app-keys">
        {@render sheetHeader(t(dict, 'app.settings.keys'), () => { keysSheetOpen = false; consumeOverlayGuard(); }, undefined, 'app-keys-title')}
        {#if keysSheetOpen && !locked}
          <KeysPanel {dict} />
        {/if}
      </div>
    </Sheet>

    <Sheet
      opened={joinRoomSheetOpen}
      inert={!joinRoomSheetOpen}
      onBackdropClick={() => closeJoinRoomSheet()}
      class="app-sheet {platform === 'ios' ? '' : 'app-sheet--tall '}pb-[env(safe-area-inset-bottom)]"
      data-app-overlay="join"
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-join-title"
      tabindex="-1"
    >
      <div class="app-sheet__handle"></div>
      <div class="app-sheet-body">
        {@render sheetHeader(t(dict, 'app.join.title'), () => closeJoinRoomSheet(), {
          label: t(dict, 'app.join.connect'),
          disabled: false,
          run: handleJoinRoom,
        }, 'app-join-title')}
        <List strong inset class="m-0! app-form">
          <ListInput
            type="text"
            inputId="app-join-id"
            label={joinIdLabel}
            placeholder={t(dict, 'app.join.idPlaceholder')}
            bind:value={joinRoomId}
            error={joinIdError ? joinIdErrorText : undefined}
            colors={fieldColors}
            {@attach asFieldError(joinIdError ? 'app-join-id-error' : null)}
            autocapitalize="none"
            autocorrect="off"
            spellcheck={false}
            enterkeyhint="next"
            onkeydown={(e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); document.querySelector<HTMLInputElement>('.app-join-pw input')?.focus(); } }}
          >
            {#snippet media()}
              <span class="text-[var(--app-label-3)]"><AppIcons name="hash" size={18} /></span>
            {/snippet}
          </ListInput>
          <ListInput
            class="app-join-pw"
            type="password"
            inputId="app-join-pw"
            label={joinPwLabel}
            placeholder={t(dict, 'app.join.passwordPlaceholder')}
            bind:value={joinRoomPassword}
            autocomplete="current-password"
            enterkeyhint="go"
            onkeydown={(e: KeyboardEvent) => { if (e.key === 'Enter') handleJoinRoom(); }}
          >
            {#snippet media()}
              <span class="text-[var(--app-label-3)]"><AppIcons name="lock" size={18} /></span>
            {/snippet}
          </ListInput>
        </List>
        {#if platform === 'material'}
          <Button large rounded class="w-full" onClick={handleJoinRoom}>
            {t(dict, 'app.join.connect')}
          </Button>
        {/if}
      </div>
    </Sheet>

    <Sheet
      class="app-sheet pb-[env(safe-area-inset-bottom)]"
      opened={langSheetOpen}
      inert={!langSheetOpen}
      onBackdropClick={() => { langSheetOpen = false; consumeOverlayGuard(); }}
      data-app-overlay="lang"
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-lang-title"
      tabindex="-1"
    >
      <div class="app-sheet__handle"></div>
      <div class="app-sheet-body app-sheet-body--list">
        {@render sheetHeader(t(dict, 'app.settings.language'), () => { langSheetOpen = false; consumeOverlayGuard(); }, undefined, 'app-lang-title')}
        <List strong inset class="app-group app-choices m-0!" role="radiogroup" aria-label={t(dict, 'app.settings.language')}>
          {#each locales as code (code)}
            {@render choiceRow(languages[code].name, code === locale, () => pickLanguage(code))}
          {/each}
        </List>
      </div>
    </Sheet>

    <Sheet
      class="app-sheet pb-[env(safe-area-inset-bottom)]"
      opened={prefSheetOpen}
      inert={!prefSheetOpen}
      onBackdropClick={() => closePrefSheet()}
      data-app-overlay="pref"
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-pref-title"
      tabindex="-1"
    >
      <div class="app-sheet__handle"></div>
      <div class="app-sheet-body app-sheet-body--list">
        {@render sheetHeader(prefSheetTitle(), () => closePrefSheet(), undefined, 'app-pref-title')}
        <List strong inset class="app-group app-choices m-0!" role="radiogroup" aria-label={prefSheetTitle()}>
          {#if prefSheet === 'platform'}
            {@render choiceRow(t(dict, 'app.settings.designIos'), platform === 'ios', () => { applyAppTheme({ platform: 'ios' }); closePrefSheet(); })}
            {@render choiceRow(t(dict, 'app.settings.designMaterial'), platform === 'material', () => { applyAppTheme({ platform: 'material' }); closePrefSheet(); })}
          {:else if prefSheet === 'theme'}
            {@render choiceRow(t(dict, 'app.settings.themeSystem'), appearance === 'system', () => { applyAppTheme({ appearance: 'system' }); closePrefSheet(); })}
            {@render choiceRow(t(dict, 'app.settings.themeLight'), appearance === 'light', () => { applyAppTheme({ appearance: 'light' }); closePrefSheet(); })}
            {@render choiceRow(t(dict, 'app.settings.themeDark'), appearance === 'dark', () => { applyAppTheme({ appearance: 'dark' }); closePrefSheet(); })}
          {:else if prefSheet === 'seed'}
            {#each SEED_PRESETS as option (option.id)}
              {@render choiceRow(t(dict, `app.settings.seed.${option.id}`), option.hex.toLowerCase() === seed.toLowerCase(), () => pickSeed(option.hex), undefined, undefined, option.hex)}
            {/each}
          {:else if prefSheet === 'haptics'}
            {@render choiceRow(t(dict, 'app.settings.hapticsOff'), hapticsMode === 'off', () => setHapticsMode('off'))}
            {@render choiceRow(t(dict, 'app.settings.hapticsEssential'), hapticsMode === 'essential', () => setHapticsMode('essential'), t(dict, 'app.settings.hapticsHint'))}
            {@render choiceRow(t(dict, 'app.settings.hapticsAll'), hapticsMode === 'all', () => setHapticsMode('all'))}
          {:else if prefSheet === 'lockTimeout'}
            {#each LOCK_TIMEOUT_OPTIONS as ms (ms)}
              {@render choiceRow(lockTimeoutText(ms), lockTimeoutMs === ms, () => setLockTimeout(ms))}
            {/each}
          {:else if prefSheet === 'roomMode'}
            {@render choiceRow(roomModeLabel('live'), defaultRoomMode === 'live', () => setDefaultRoomMode('live'), t(dict, 'chat.modeLiveHint'))}
            {@render choiceRow(roomModeLabel('ttl'), defaultRoomMode === 'ttl', () => setDefaultRoomMode('ttl'), t(dict, 'chat.modeTtlHint'))}
          {/if}
        </List>
        {#if prefSheet === 'haptics' && hapticsOk}
          <div class="app-pref-test">
            <button type="button" class="app-sheet-btn app-sheet-btn--tonal" use:hapticTap={'medium'} onclick={() => haptic('medium')}>
              {t(dict, 'app.settings.hapticsTest')}
            </button>
          </div>
        {/if}
      </div>
    </Sheet>

    {#if updateToastOpen && !toastOpen}
      <div
        class="app-update-banner"
        class:app-update-banner--hub={activeView === 'hub'}
        role="status"
        aria-live="polite"
      >
        <div class="app-update-banner__icon" aria-hidden="true">
          <AppIcons name="update" size={22} />
        </div>
        <div class="app-update-banner__copy">
          <p class="app-update-banner__title">{t(dict, 'app.update.available')}</p>
          {#if latestVersion}
            <p class="app-update-banner__meta">{t(dict, 'app.settings.newVersion').replace('{version}', describeVersion(latestVersion, locale))}</p>
          {/if}
        </div>
        <div class="app-update-banner__actions">
          <button type="button" class="app-update-banner__later" onclick={dismissUpdateToast}>{t(dict, 'app.update.later')}</button>
          <button type="button" class="app-update-banner__now" disabled={updating} onclick={() => void updateApp()}>{t(dict, 'app.update.now')}</button>
        </div>
      </div>
    {/if}

    <Toast
      position="center"
      opened={toastOpen}
      role="status"
      aria-live="polite"
      class="app-toast"
      button={platform === 'material' ? toastDismiss : undefined}
      style="bottom: calc(env(safe-area-inset-bottom, 0px) + {activeView === 'hub' ? '6.5rem' : '4.75rem'})"
    >
      {#if platform === 'ios'}
        {#if toastMessage}
          <button type="button" class="app-toast__pill" tabindex={toastOpen ? 0 : -1} aria-hidden={toastOpen ? undefined : 'true'} onclick={() => (toastOpen = false)}>{toastMessage}</button>
        {/if}
      {:else}
        <span class="app-toast__text">{toastMessage}</span>
      {/if}
    </Toast>

    <Dialog opened={panicDialogOpen} inert={!panicDialogOpen} onBackdropClick={() => { panicDialogOpen = false; consumeOverlayGuard(); }} data-app-overlay="panic" role="alertdialog" aria-modal="true" aria-labelledby="app-panic-title" aria-describedby="app-panic-body" tabindex="-1">
      {#snippet title()}<span id="app-panic-title">{t(dict, 'app.settings.wipe')}</span>{/snippet}
      <span id="app-panic-body">{t(dict, 'app.settings.wipeBody')}</span>
      <SlideToConfirm label={t(dict, 'app.settings.wipeSlide')} hint={t(dict, 'app.settings.wipeSlideHint')} active={panicDialogOpen} onconfirm={() => void handlePanic()} />
      {#snippet buttons()}
        <DialogButton class="app-dialog-cancel" onClick={() => { panicDialogOpen = false; consumeOverlayGuard(); }}>{t(dict, 'app.cancel')}</DialogButton>
      {/snippet}
    </Dialog>

    <Dialog opened={wipeIssueOpen} inert={!wipeIssueOpen} onBackdropClick={() => { wipeIssueOpen = false; consumeOverlayGuard(); }} data-app-overlay="wipeIssue" role="alertdialog" aria-modal="true" aria-labelledby="app-wipe-issue-title" aria-describedby="app-wipe-issue-body" tabindex="-1">
      {#snippet title()}<span id="app-wipe-issue-title">{t(dict, 'app.settings.wipeError')}</span>{/snippet}
      <span id="app-wipe-issue-body">
        {#if wipeIssue.data}<span class="block">{t(dict, 'app.settings.wipeUnconfirmed')}</span>{/if}
        {#if wipeIssue.push}<span class="block" class:mt-3={wipeIssue.data}>{t(dict, 'app.settings.wipePushLeft')}</span>{/if}
      </span>
      {#snippet buttons()}
        <DialogButton class="app-dialog-cancel" onClick={() => { wipeIssueOpen = false; consumeOverlayGuard(); }}>{t(dict, 'app.close')}</DialogButton>
      {/snippet}
    </Dialog>

    <Dialog class={dialogStack(t(dict, 'app.cancel'), t(dict, 'app.backup.exportConfirm'))} opened={vaultExportOpen} inert={!vaultExportOpen} onBackdropClick={() => { vaultExportOpen = false; consumeOverlayGuard(); }} data-app-overlay="vaultExport" role="dialog" aria-modal="true" aria-labelledby="app-vault-export-title" tabindex="-1">
      {#snippet title()}<span id="app-vault-export-title">{t(dict, 'app.backup.export')}</span>{/snippet}
      <p class="m-0 mb-3 text-[14px] text-[var(--app-label-2)]">{t(dict, 'app.backup.exportBody')}</p>
      <input
        class="app-dialog-input"
        type="password"
        autocomplete="new-password"
        placeholder={t(dict, 'app.backup.passwordPlaceholder')}
        bind:value={vaultExportPw}
        aria-label={t(dict, 'app.backup.password')}
        aria-invalid={vaultExportPwError ? 'true' : undefined}
        aria-describedby={vaultExportPwError ? 'app-vault-export-error app-vault-export-rules' : 'app-vault-export-rules'}
      />
      <div class="text-left">
        {#if vaultExportPwError}
          <p id="app-vault-export-error" class="m-0 mt-2 text-[13px] text-[var(--app-error)]" role="alert">{vaultExportPwError}</p>
        {/if}
        <PasswordChecklist id="app-vault-export-rules" label={t(dict, 'common.passwordRules')} rules={vaultExportRules} {dict} invalid={!!vaultExportPwError} filled={!!vaultExportPw.trim()} password={vaultExportPw} bind:weakOk={vaultExportWeakOk} />
      </div>
      {#snippet buttons()}
        <DialogButton class="app-dialog-cancel" onClick={() => { vaultExportOpen = false; vaultExportPw = ''; vaultExportAttempted = false; consumeOverlayGuard(); }}>{t(dict, 'app.cancel')}</DialogButton>
        <DialogButton strong={platform === 'ios'} class="app-dialog-primary" onClick={handleVaultExport} disabled={vaultExportBusy}>{t(dict, 'app.backup.exportConfirm')}</DialogButton>
      {/snippet}
    </Dialog>

    <Dialog class={dialogStack(t(dict, 'app.remember.later'), t(dict, 'app.remember.enable'))} opened={rememberOfferOpen} inert={!rememberOfferOpen} onBackdropClick={dismissRemember} data-app-overlay="remember" role="dialog" aria-modal="true" aria-labelledby="app-remember-title" aria-describedby="app-remember-body" tabindex="-1">
      {#snippet title()}<span id="app-remember-title">{t(dict, 'app.remember.title')}</span>{/snippet}
      <span id="app-remember-body">{t(dict, rememberNeedsConfirm ? 'app.remember.confirmBody' : 'app.remember.body')}</span>
      {#snippet buttons()}
        <DialogButton class="app-dialog-cancel" onClick={declineRemember}>{t(dict, 'app.remember.later')}</DialogButton>
        <DialogButton strong={platform === 'ios'} class="app-dialog-primary" onClick={() => void acceptRemember()} disabled={rememberBusy}>{t(dict, rememberNeedsConfirm ? 'app.remember.confirm' : 'app.remember.enable')}</DialogButton>
      {/snippet}
    </Dialog>

    <Dialog opened={vaultImportOpen} inert={!vaultImportOpen} onBackdropClick={() => { vaultImportOpen = false; consumeOverlayGuard(); }} data-app-overlay="vaultImport" role="dialog" aria-modal="true" aria-labelledby="app-vault-import-title" tabindex="-1">
      {#snippet title()}<span id="app-vault-import-title">{t(dict, 'app.backup.import')}</span>{/snippet}
      <p class="m-0 mb-3 text-[14px] text-[var(--app-label-2)]">{t(dict, 'app.backup.importBody')}</p>
      <input
        class="app-dialog-input"
        type="password"
        autocomplete="off"
        placeholder={t(dict, 'app.backup.passwordPlaceholder')}
        bind:value={vaultImportPw}
        aria-label={t(dict, 'app.backup.password')}
      />
      <input
        bind:this={vaultImportInput}
        class="app-dialog-input mt-2"
        type="file"
        accept="application/json,.json"
        onchange={handleVaultImportFile}
        disabled={vaultImportBusy || !vaultImportPw.trim()}
        aria-label={t(dict, 'app.backup.chooseFile')}
      />
      {#if vaultImportError}
        <p class="m-0 mt-2 text-[13px] text-[var(--app-error)]" role="alert">{vaultImportError}</p>
      {/if}
      {#snippet buttons()}
        <DialogButton class="app-dialog-cancel" onClick={() => { vaultImportOpen = false; vaultImportPw = ''; vaultImportError = ''; consumeOverlayGuard(); }}>{t(dict, 'app.cancel')}</DialogButton>
      {/snippet}
    </Dialog>

    <Dialog class={dialogStack(t(dict, 'app.cancel'), t(dict, 'whiteboard.delete'))} opened={clearBoardDialogOpen} inert={!clearBoardDialogOpen} onBackdropClick={() => { clearBoardDialogOpen = false; consumeOverlayGuard(); }} data-app-overlay="clearBoard" data-restore="#wb-menu-trigger" role="alertdialog" aria-modal="true" aria-labelledby="app-clear-board-title" tabindex="-1">
      {#snippet title()}<span id="app-clear-board-title">{t(dict, 'whiteboard.delete')}</span>{/snippet}
      {t(dict, 'whiteboard.clearConfirm')}
      {#snippet buttons()}
        <DialogButton class="app-dialog-cancel" onClick={() => { clearBoardDialogOpen = false; consumeOverlayGuard(); }}>{t(dict, 'app.cancel')}</DialogButton>
        <DialogButton
          onClick={() => {
            clearBoardDialogOpen = false;
            consumeOverlayGuard();
            pendingClearBoard?.();
            pendingClearBoard = null;
            triggerHaptic('medium');
          }}
          class="app-dialog-destructive"
        >
          {t(dict, 'whiteboard.delete')}
        </DialogButton>
      {/snippet}
    </Dialog>


    <Dialog
      class={dialogStack(t(dict, 'app.cancel'), t(dict, 'app.save'))}
      opened={renameDialogOpen}
      inert={!renameDialogOpen}
      onBackdropClick={() => {
        renameDialogOpen = false;
        endRowInteraction();
        consumeOverlayGuard();
      }}
      data-app-overlay="rename"
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-rename-title"
      tabindex="-1"
    >
      {#snippet title()}<span id="app-rename-title">{t(dict, 'app.rename.title')}</span>{/snippet}
      <input
        type="text"
        class="app-dialog-input"
        bind:this={renameInput}
        maxlength="64"
        enterkeyhint="done"
        aria-label={t(dict, 'app.rename.title')}
        value={renameValue}
        oninput={(e) => (renameValue = e.currentTarget.value)}
        onkeydown={(e: KeyboardEvent) => {
          if (e.key === 'Enter') saveRename();
        }}
      />
      {#snippet buttons()}
        <DialogButton
          class="app-dialog-cancel"
          onClick={() => {
            renameDialogOpen = false;
            endRowInteraction();
            consumeOverlayGuard();
          }}
        >
          {t(dict, 'app.cancel')}
        </DialogButton>
        <DialogButton strong={platform === 'ios'} class="app-dialog-primary" onClick={saveRename}>{t(dict, 'app.save')}</DialogButton>
      {/snippet}
    </Dialog>

    <Dialog
      class={dialogStack(t(dict, 'app.cancel'), t(dict, 'app.remove.confirm'))}
      opened={deleteDialogOpen}
      inert={!deleteDialogOpen}
      onBackdropClick={() => {
        deleteDialogOpen = false;
        endRowInteraction();
        consumeOverlayGuard();
      }}
      data-app-overlay="del"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="app-delete-title"
      tabindex="-1"
    >
      {#snippet title()}<span id="app-delete-title">{t(dict, 'app.remove.title')}</span>{/snippet}
      {t(dict, actionTarget?.kind === 'whiteboard' ? 'rooms.forgetBoardNote' : 'rooms.forgetNote')}
      {#snippet buttons()}
        <DialogButton
          class="app-dialog-cancel"
          onClick={() => {
            deleteDialogOpen = false;
            endRowInteraction();
            consumeOverlayGuard();
          }}
        >
          {t(dict, 'app.cancel')}
        </DialogButton>
        <DialogButton onClick={confirmDelete} class="app-dialog-destructive">{t(dict, 'app.remove.confirm')}</DialogButton>
      {/snippet}
    </Dialog>
  </Page>
  {#if locked}
    <div class="app-lock" role="dialog" aria-modal="true" aria-labelledby="app-lock-title" aria-describedby="app-lock-hint" tabindex="-1" bind:this={lockEl}>
      <span class="app-state-glyph" aria-hidden="true"><AppIcons name="lock" size={28} /></span>
      <h1 id="app-lock-title" class="app-lock__title">{t(dict, 'app.lock.title')}</h1>
      <p id="app-lock-hint" class="app-lock__hint">{t(dict, 'app.lock.hint')}</p>
      {#if lockError}<p class="app-lock__error" role="alert">{lockError}</p>{/if}
      <Button
        large
        rounded
        class="app-lock__btn"
        disabled={lockBusy}
        onClick={() => void tryUnlock()}
      >
        {#if lockBusy}<span class="app-spinner" aria-hidden="true"></span>{/if}
        {lockError ? t(dict, 'app.lock.retry') : t(dict, 'app.lock.unlock')}
      </Button>
    </div>
  {/if}
</App>
