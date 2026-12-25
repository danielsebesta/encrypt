<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { slide } from 'svelte/transition';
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
    Button,
    Searchbar,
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
  import AppUploadCheck from './AppUploadCheck.svelte';
  import ChatRoom from '../tools/ChatRoom.svelte';
  import Whiteboard from '../tools/Whiteboard.svelte';
  import ShareForm from '../tools/ShareForm.svelte';
  import PassphraseField from '../PassphraseField.svelte';
  import LockIcon from '../ui/LockIcon.svelte';
  import Odometer from '../ui/Odometer.svelte';
  import Reel from '../ui/Reel.svelte';
  import { glide } from '../ui/glide';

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
  import { forgetIdentity, identityState } from '../../lib/identityVault';
  import { forgetContacts, listContacts } from '../../lib/contacts';
  import KeysPanel from '../keys/KeysPanel.svelte';
  import { PANIC_FLAG, beginWipeEpoch, clearRoomPasswordHandoffs, endWipeEpoch, isWipeInProgress, renewDeviceMark, watchDeviceWipe, wipeRoomStorage, type WipeStage } from '../../lib/appWipe';
  import { readInvite, type RoomInvite } from '../../lib/inviteLink';
  import { takeRoomKeyFromHash } from '../../lib/roomLinkKey';
  import { asButton, asMenu, asSlider, asSwitch } from '../../lib/konstaA11y';
  import { identiconBackground } from '../../lib/identicon';
  import { acceptWeakBoard, checkRoomPassword, roomPasswordOk, RETENTION_CHOICES, chatModeTtlSeconds, formatDuration, type ChatMode } from '../../lib/chatRoomSettings';
  import PasswordChecklist, { type PasswordRule } from '../PasswordChecklist.svelte';
  import { focusFirstInvalid } from '../../lib/focusInvalid';
  import { madePassword, markMade } from '../../lib/madePassword';
  import { genRoomPassphrase } from '../../lib/roomPassphrase';
  import { suggestRoomName } from '../../lib/roomSuggestion';
  import { languages, locales, type Locale } from '../../lib/languages';
  import { t } from '../../lib/t';
  import { plural } from '../../lib/plural';
  import { hop, pulse, refuse } from '../../lib/motion';
  import { formatBytes } from '../../lib/transferProgress';
  import { installSheetSwipe } from '../../lib/sheetSwipe';
  import SlideToConfirm from './SlideToConfirm.svelte';
  import { haptic, hapticsAvailable, hapticsNeedGestureEnd, installHapticGrant } from '../../lib/haptics';
  import { hapticTap } from '../../lib/hapticTap';
  import { clearLock, enableLock, lockSupported, confirmPresence, prepareLockScreen, shouldLock, storedLock, unlock } from '../../lib/appLock';
  import { installViewportSync } from '../../lib/viewportSync';
  import { leaveHeldView } from '../keys/keysUi';
  import { drawUploadCheckWith, type UploadCheckHandlers } from '../../lib/uploadCheck';
  import { CURRENT_VERSION, isDevBuild, fetchLatestVersion, describeVersion, type AppVersion } from '../../lib/appVersion';
  import {
    applyTheme,
    loadThemeState,
    saveThemeState,
    DEFAULT_SEED,
    SEED_PRESETS,
    seedTones,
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
  let roomsLoaded = $state(false);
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
  let vaultImportFile = $state<File | null>(null);
  let vaultImportError = $state<{ at: 'file' | 'password'; text: string } | null>(null);
  let clearBoardDialogOpen = $state(false);
  let clearBoardText = $state('');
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
  type Conn = 'connected' | 'connecting' | 'loading' | 'offline' | 'asking';
  // During a call the chat stays mounted behind a board, so each keeps a state of its own.
  let chatConn = $state<Conn>('connected');
  let boardConn = $state<Conn>('connected');
  let chatReconnect = $state<(() => void) | null>(null);
  let boardReconnect = $state<(() => void) | null>(null);
  const roomConn = $derived(activeView === 'board' ? boardConn : chatConn);
  const roomReconnect = $derived(activeView === 'board' ? boardReconnect : chatReconnect);
  let roomCall = $state<(() => void) | undefined>(undefined);
  let roomHangup = $state<(() => void) | undefined>(undefined);
  let callRoom = $state<{ id: string; label: string } | null>(null);
  let roomMenu = $state<(() => void) | undefined>(undefined);
  let roomMenuOpen = $state(false);
  let roomInfo = $state<(() => void) | undefined>(undefined);
  let roomCallState = $state<{ ready: boolean; joining: boolean; active: boolean }>({ ready: false, joining: false, active: false });
  let renameDialogOpen = $state(false);
  let renameValue = $state('');
  let renameInput = $state<HTMLInputElement | null>(null);
  let deleteDialogOpen = $state(false);
  let uploadCheck = $state.raw<UploadCheckHandlers | null>(null);
  // It keeps working under the lock screen, so locking cannot lose a transfer.
  const uploadCheckOpen = $derived(uploadCheck !== null && !locked);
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
  const newPwReason = $derived(!newPwInvalid ? '' : t(dict, !newRoomPassword.trim() ? 'common.error.newPassword' : newPwChecks.length ? 'common.passwordWeak' : 'common.passwordTooShort'));
  const newPwAccepted = $derived(roomPasswordOk(newRoomPassword.trim(), normalizeRoomId(newRoomName)) || (newRoomWeakOk && !!newRoomPassword.trim()));
  /** A password the app made itself needs no praise, so the meter comes with the first letter someone types. */
  const newPwMade = $derived(!!madePassword(newRoomPassword));
  const newPwRules = $derived<PasswordRule[]>([
    { ok: newPwChecks.length, label: t(dict, 'common.passwordRuleLength') },
    { ok: newPwChecks.variety, label: t(dict, 'common.passwordRuleVariety') },
    { ok: newPwChecks.strength, label: t(dict, 'common.passwordRuleStrength') },
    { ok: newPwChecks.distinct, label: t(dict, 'common.passwordRuleDistinct') },
  ]);
  const vaultExportPwError = $derived(!vaultExportAttempted ? '' : !vaultExportPw.trim() ? t(dict, 'common.error.newPassword') : !vaultExportWeakOk && !roomPasswordOk(vaultExportPw, '') ? t(dict, 'common.passwordWeak') : '');
  const vaultExportChecks = $derived(checkRoomPassword(vaultExportPw, ''));
  const vaultExportRules = $derived<PasswordRule[]>([
    { ok: vaultExportChecks.length, label: t(dict, 'common.passwordRuleLength') },
    { ok: vaultExportChecks.variety, label: t(dict, 'common.passwordRuleVariety') },
    { ok: vaultExportChecks.strength, label: t(dict, 'common.passwordRuleStrength') },
  ]);
  let newRoomMode = $state<'live' | 'ttl'>('live');
  let retentionIndex = $state(RETENTION_CHOICES.indexOf(3600));
  const retentionSeconds = $derived(RETENTION_CHOICES[retentionIndex] ?? 3600);
  let joinRoomId = $state('');
  let joinRoomPassword = $state('');
  let joinAttempted = $state(false);
  let joinInvite = $state<RoomInvite | null>(null);
  let joinElsewhere = $state(false);
  let joinCard = $state<HTMLElement | null>(null);
  const joinIdError = $derived(joinAttempted && !joinInvite && !normalizeRoomId(joinRoomId));
  const joinProblem = $derived(joinElsewhere ? t(dict, 'app.join.elsewhere') : joinIdError ? t(dict, 'app.join.idRequired') : '');
  const canPaste = typeof navigator !== 'undefined' && typeof navigator.clipboard?.readText === 'function';
  let roomEnteredViaPush = $state(false);
  let overlayGuard = $state(false);
  let scroller = $state<HTMLElement | null>(null);
  let hubScrolled = $state(false);
  let fabSmall = $state(false);
  let hubScrollTop = 0;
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
      uploadCheck: uploadCheckOpen,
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
    if (keep !== 'uploadCheck') dropUploadCheck();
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
      : uploadCheckOpen ? 'uploadCheck'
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
    // These two are read first, and a keyboard would hide half of them.
    const target = key === 'keys' || key === 'newRoom' ? overlay :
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

  // history.back() lands a moment after it is called. An entry written before that would be the one it steps off.
  let guardLeaving = false;
  let entryAfterBack: { entry: HistoryEntry; url: string } | null = null;

  function pushEntry(entry: HistoryEntry, url: string) {
    if (guardLeaving) entryAfterBack = { entry, url };
    else window.history.pushState(entry, '', url);
  }

  function guardHasLeft(): boolean {
    const next = entryAfterBack;
    guardLeaving = false;
    entryAfterBack = null;
    if (next) window.history.pushState(next.entry, '', next.url);
    return next !== null;
  }

  function pushOverlayGuard() {
    if (overlayGuard) return;
    overlayGuard = true;
    const entry =
      activeView === 'hub'
        ? { view: 'hub', tab: activeTab, overlay: true }
        : { view: activeView, roomId: activeRoomId, kind: activeView === 'board' ? 'whiteboard' : 'chat', label: activeRoomLabel, overlay: true };
    pushEntry(markForgotten(entry), window.location.href);
  }

  function consumeOverlayGuard() {
    if (!overlayGuard) return;
    overlayGuard = false;
    if (entryAfterBack) {
      entryAfterBack = null;
      return;
    }
    guardLeaving = true;
    window.history.back();
  }

  function pushViewState(view: Record<string, string | boolean>, url: string) {
    const entry = markForgotten(view);
    if (overlayGuard && !entryAfterBack) window.history.replaceState(entry, '', url);
    else pushEntry(entry, url);
    overlayGuard = false;
  }

  async function loadRooms() {
    if (wiping) return;
    if (appShotsEnabled()) {
      rooms = shotRooms().sort(compareRooms);
      roomsLoaded = true;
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
    } finally {
      roomsLoaded = true;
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
  /** The padlock in the title bar shuts only for a room this phone is really inside. */
  const roomSealed = $derived(roomConn === 'connected' && (activeView === 'board' || roomCallState.ready || roomCallState.joining || roomCallState.active));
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
    // A board opens beside the call; only another chat takes its place.
    if (callRoom && kind === 'chat' && !keepCall) {
      callRoom = null;
      roomCallState = { ready: false, joining: false, active: false };
    }
    if (!keepCall) {
      expectConn(kind);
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
    expectConn('whiteboard');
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
    forgetConn();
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
  }

  const seedIndex = $derived(Math.max(0, SEED_PRESETS.findIndex((option) => option.hex.toLowerCase() === seed.toLowerCase())));

  function onSeedKeys(e: KeyboardEvent) {
    const steps: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    const last = SEED_PRESETS.length;
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? last - 1 : e.key in steps ? (seedIndex + steps[e.key] + last) % last : -1;
    if (next < 0) return;
    e.preventDefault();
    pickSeed(SEED_PRESETS[next].hex);
    (e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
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

  /** What a settings row has just done is said in the row itself. */
  let rowNote = $state<{ row: 'version' | 'cache'; ok: boolean } | null>(null);
  let rowNoteTimer: ReturnType<typeof setTimeout> | undefined;

  function noteRow(row: 'version' | 'cache', ok: boolean) {
    rowNote = { row, ok };
    triggerHaptic(ok ? 'success' : 'warning');
    clearTimeout(rowNoteTimer);
    rowNoteTimer = setTimeout(() => (rowNote = null), ok ? 2000 : 5000);
  }

  async function handleClearCache() {
    if (clearingCache) return;
    clearingCache = true;
    triggerHaptic('medium');
    const ok = await clearAppCaches();
    clearingCache = false;
    noteRow('cache', ok);
  }

  function closeJoinRoomSheet(popGuard = true) {
    joinRoomSheetOpen = false;
    joinRoomId = '';
    joinRoomPassword = '';
    joinInvite = null;
    joinElsewhere = false;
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
    if (vaultImportOpen) { closeVaultImport(); return; }
    if (keysSheetOpen) {
      if (leaveHeldView()) return;
      keysSheetOpen = false;
      consumeOverlayGuard();
      return;
    }
    if (clearBoardDialogOpen) { clearBoardDialogOpen = false; pendingClearBoard = null; consumeOverlayGuard(); return; }
    if (rememberOfferOpen) { dismissRemember(); return; }
    if (actionsRoom) { closeRowActions(); return; }
    if (renameDialogOpen) { renameDialogOpen = false; endRowInteraction(); consumeOverlayGuard(); return; }
    if (deleteDialogOpen) { deleteDialogOpen = false; endRowInteraction(); consumeOverlayGuard(); return; }
    if (uploadCheckOpen) { dropUploadCheck(); consumeOverlayGuard(); return; }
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
    const before = rowTops();
    try {
      await setRoomPinned(target, !target.pinned);
    } catch {
      showToast(t(dict, 'app.error'));
    }
    await loadRooms();
    await tick();
    climb(before, target.id);
  }

  function rowTops(): Map<string, number> {
    return new Map([...document.querySelectorAll<HTMLElement>('.app-room-row')].map((row) => [row.dataset.room ?? '', row.getBoundingClientRect().top]));
  }

  /** The moved room slides to its new place and the others make room for it. */
  function climb(before: Map<string, number>, moved: string) {
    if (prefersReducedMotion()) return;
    for (const row of document.querySelectorAll<HTMLElement>('.app-room-row')) {
      const id = row.dataset.room ?? '';
      const from = (before.get(id) ?? 0) - row.getBoundingClientRect().top;
      if (!before.has(id) || !from) continue;
      const zIndex = id === moved ? 2 : 1;
      row.animate([{ transform: `translateY(${from}px)`, zIndex }, { transform: 'none', zIndex }], { duration: 260, easing: id === moved ? 'cubic-bezier(0.3, 1.35, 0.5, 1)' : 'cubic-bezier(0.2, 0, 0, 1)' });
    }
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

  // The dialog keeps its words while it fades out, after the row has let go of its room.
  let removing = $state<RoomEntry | null>(null);
  const DIALOG_FADE_MS = 600;
  $effect(() => {
    if (deleteDialogOpen || !removing) return;
    const faded = setTimeout(() => { removing = null; }, DIALOG_FADE_MS);
    return () => clearTimeout(faded);
  });

  function dropNames() {
    removing = null;
    renameValue = '';
  }

  function openDelete() {
    if (!actionTarget) {
      closeRowActions();
      return;
    }
    removing = actionTarget;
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

  /** Searching and filtering help once a list is longer than one look. */
  const TOOLS_FROM = 8;
  const listedRooms = $derived(rooms.filter((room) => (room.kind === 'whiteboard') === (activeTab === 'boards')));
  const listTools = $derived(listedRooms.length >= TOOLS_FROM || !!searchQuery || chatFilter !== 'all');
  const opensNow = (room: RoomEntry) => savedSecretIds.has(room.id);
  /** What is true of every row is said once under the list instead of in each of them. */
  const oneDoor = $derived(listedRooms.length > 1 && listedRooms.every((room) => opensNow(room) === opensNow(listedRooms[0])));

  function rowHint(room: RoomEntry): string {
    const ttl = room.kind === 'chat' ? chatModeTtlSeconds(room.mode as ChatMode) : 0;
    if (ttl) return t(dict, 'app.row.vanish').replace('{time}', formatDuration(ttl, locale));
    if (oneDoor) return '';
    return t(dict, opensNow(room) ? 'app.row.opensNow' : 'app.row.asksPassword');
  }

  /** A long name loses its middle, because the end often tells two rooms apart. */
  function nameParts(name: string): [string, string] {
    const end = name.search(/[-_ ][^-_ ]{1,8}$/);
    return end > 4 ? [name.slice(0, end), name.slice(end)] : [name, ''];
  }

  function onHubScroll() {
    const top = scroller?.scrollTop ?? 0;
    hubScrolled = top > 2;
    if (top <= 24 || top < hubScrollTop - 4) fabSmall = false;
    else if (top > hubScrollTop + 4) fabSmall = true;
    hubScrollTop = top;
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

  // The rules refuse a password that contains the room name, and a name can happen to be one of its words.
  function makeRoomPassword(): string {
    const id = normalizeRoomId(newRoomName);
    let phrase = genRoomPassphrase();
    for (let tries = 0; tries < 20 && !roomPasswordOk(phrase, id); tries++) phrase = genRoomPassphrase();
    return markMade(phrase);
  }

  $effect(() => {
    if (!newPwMade || roomPasswordOk(newRoomPassword, normalizeRoomId(newRoomName))) return;
    const next = makeRoomPassword();
    if (roomPasswordOk(next, normalizeRoomId(newRoomName))) newRoomPassword = next;
  });

  const ROLL_MS = 280;
  let nameRolling = $state(false);
  let nameRollTimer: ReturnType<typeof setTimeout> | undefined;

  function rollRoomName(change: boolean) {
    if (change) {
      newRoomName = suggestRoomName();
      triggerHaptic('light');
    }
    clearTimeout(nameRollTimer);
    faceKey = normalizeRoomId(newRoomName);
    if (prefersReducedMotion()) return;
    nameRolling = true;
    nameRollTimer = setTimeout(() => { nameRolling = false; }, ROLL_MS);
  }

  /** The picture follows every letter, but it jumps only once the hand rests. */
  let faceKey = $state('');
  $effect(() => {
    const seed = newRoomSheetOpen ? normalizeRoomId(newRoomName) : joinInvite?.roomId ?? normalizeRoomId(joinRoomId);
    const timer = setTimeout(() => { faceKey = seed; }, 180);
    return () => clearTimeout(timer);
  });

  $effect(() => {
    if (!newRoomSheetOpen) return;
    const timer = setTimeout(() => rollRoomName(false), 240);
    return () => clearTimeout(timer);
  });

  function goneAt(seconds: number): string {
    const now = Date.now();
    const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', second: seconds < 60 ? '2-digit' : undefined });
    return t(dict, seconds === 86400 ? 'chat.start.exampleDay' : 'chat.start.example').replace('{from}', time.format(now)).replace('{to}', time.format(now + seconds * 1000));
  }

  const slideMs = () => (prefersReducedMotion() ? 0 : 180);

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

  function dismissRemember(popGuard = true) {
    pendingSecrets.clear();
    rememberNeedsConfirm = false;
    if (!rememberOfferOpen) return;
    rememberOfferOpen = false;
    if (popGuard) consumeOverlayGuard();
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

  /** Takes a link out of the field at once, so the part after # is never on the screen. Returns whether there was one. */
  function takeInvite(text: string): boolean {
    const found = readInvite(text, window.location.host);
    joinElsewhere = found === 'elsewhere';
    if (!found) return false;
    if (found === 'elsewhere') {
      joinRoomId = text.replace(/#.*/s, '').trim();
      triggerHaptic('warning');
      return true;
    }
    joinInvite = found;
    joinRoomId = '';
    joinRoomPassword = '';
    joinAttempted = false;
    triggerHaptic('success');
    void tick().then(() => {
      pulse(platform === 'ios' ? joinCard : joinCard?.querySelector('.app-sheet-field'));
      document.querySelector<HTMLElement>(found.password ? '.app-sheet-field__clear' : '#app-join-pw')?.focus({ preventScroll: true });
    });
    return true;
  }

  async function pasteInvite() {
    const field = document.querySelector<HTMLInputElement>('#app-join-id');
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!joinRoomSheetOpen || locked) return;
      if (text && !takeInvite(text)) joinRoomId = text.slice(0, 64);
    } catch {}
    if (!joinInvite) field?.focus();
  }

  function dropInvite() {
    joinInvite = null;
    void tick().then(() => document.querySelector<HTMLElement>('#app-join-id')?.focus());
  }

  let joiningRoom = false;
  function handleJoinRoom() {
    if (joiningRoom || locked) return;
    const invite = joinInvite;
    const kind = invite?.kind ?? 'chat';
    const id = invite?.roomId ?? (joinElsewhere ? '' : normalizeRoomId(joinRoomId));
    joinAttempted = true;
    if (!id) {
      triggerHaptic('warning');
      void focusFirstInvalid(document.querySelector('[data-app-overlay="join"]'));
      return;
    }
    triggerHaptic('medium');
    joiningRoom = true;
    if (invite?.password) {
      closeJoinRoomSheet(false);
      forgottenRooms.delete(`${kind}:${id}`);
      void openLinkedRoom(kind, id, invite.password);
      return;
    }
    if (joinRoomPassword) {
      try {
        sessionStorage.removeItem('chat-room-config');
        handOffPassword(kind, id, joinRoomPassword);
      } catch {}
    } else dropPasswordFromLink(kind, id);
    closeJoinRoomSheet(false);
    forgottenRooms.delete(`${kind}:${id}`);
    persistRoom(kind, id, id);
    enterRoom(id, kind, labelForRoom(id, id, kind), false);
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
        if (manual) noteRow('version', false);
        return;
      }
      latestVersion = latest;
      if (isDevBuild) {
        if (manual) noteRow('version', true);
        return;
      }
      if (latest.commit === CURRENT_VERSION.commit) {
        if (manual) noteRow('version', true);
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

  function expectConn(kind: string) {
    if (kind === 'whiteboard') {
      boardConn = 'loading';
      boardReconnect = null;
    } else {
      chatConn = 'loading';
      chatReconnect = null;
    }
  }

  function forgetConn() {
    boardConn = 'connected';
    boardReconnect = null;
    if (callRoom) return;
    chatConn = 'connected';
    chatReconnect = null;
  }

  function showHub() {
    activeView = 'hub';
    activeRoomId = '';
    activeRoomLabel = '';
    roomEnteredViaPush = false;
    boardReturnRoom = null;
    forgetConn();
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
    expectConn(target.kind);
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

  function showUploadCheck(_: Record<string, string>, handlers: UploadCheckHandlers): () => void {
    uploadCheck = handlers;
    return () => {
      if (uploadCheck !== handlers) return;
      const guarded = uploadCheckOpen;
      uploadCheck = null;
      if (guarded) consumeOverlayGuard();
    };
  }

  function dropUploadCheck() {
    const check = uploadCheck;
    uploadCheck = null;
    check?.oncancel();
  }

  function dismissOverlays() {
    closeNewRoomSheet(false);
    closeJoinRoomSheet(false);
    if (rememberOfferOpen) dismissRemember(false);
    langSheetOpen = false;
    prefSheet = null;
    panicDialogOpen = false;
    wipeIssueOpen = false;
    clearBoardDialogOpen = false;
    vaultExportOpen = false;
    vaultExportPw = '';
    vaultExportAttempted = false;
    vaultExportWeakOk = false;
    vaultImportOpen = false;
    vaultImportPw = '';
    vaultImportFile = null;
    vaultImportError = null;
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
    if (!shareKept) dropUploadCheck();
    if (rememberOfferOpen) {
      rememberOfferOpen = false;
      rememberOfferDue = true;
    }
    dismissOverlays();
    dropNames();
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

  let lockFails = $state(0);
  let lockLost = $state(false);
  let lockGlyph = $state<HTMLElement | null>(null);

  $effect(() => {
    if (!locked) return;
    lockFails = 0;
    lockLost = false;
    // A lock that engages again while the last one is still opening is the same element.
    lockEl?.querySelector('.lock-live')?.classList.add('lock-live--shut');
  });

  async function pressUnlock() {
    await tryUnlock();
    if (!locked || !lockError) return;
    lockFails++;
    refuse(lockGlyph);
  }

  function showLost(on: boolean) {
    lockLost = on;
    if (on) void countKept();
    void tick().then(() => lockEl?.querySelector<HTMLElement>(on ? '.app-lock__link' : '.app-lock__btn')?.focus());
  }

  /** The shackle lifts and the list grows out of the lock. Everything under it is already unlocked. */
  function letIn(node: HTMLElement) {
    const glyph = node.querySelector<HTMLElement>('.app-lock__glyph');
    if (!glyph || prefersReducedMotion()) return { duration: 0 };
    // A wipe takes the lock away without opening it.
    if (lockEnabled) glyph.querySelector('.lock-live')?.classList.remove('lock-live--shut');
    const box = glyph.getBoundingClientRect();
    const at = `${box.left + box.width / 2}px ${box.top + box.height / 2}px`;
    const reach = Math.hypot(window.innerWidth, window.innerHeight);
    return {
      delay: lockEnabled ? 140 : 0,
      duration: 160,
      css: (_: number, gone: number) => `mask-image: radial-gradient(circle at ${at}, transparent ${gone * reach}px, #000 ${gone * reach + 1}px)`,
    };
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
    dropUploadCheck();
    dropNames();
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

  type Kept = { rooms: number; boards: number; keys: number; contacts: number; passkeys: boolean };
  let kept = $state<Kept | null>(null);
  let cleanSlate = $state<Pick<Kept, 'rooms' | 'keys'> | null>(null);

  async function countKept(): Promise<Kept> {
    const [saved, me, people] = await Promise.all([listRooms().catch(() => []), identityState().catch(() => null), listContacts().catch(() => [])]);
    const boards = saved.filter((room) => room.kind === 'whiteboard').length;
    kept = {
      rooms: saved.length - boards,
      boards,
      keys: me && me.state !== 'none' ? 1 : 0,
      contacts: people.length,
      passkeys: vaultKnown === 'locked' || vaultKnown === 'unlocked' || (!!me && 'kind' in me && me.kind === 'passkey'),
    };
    return kept;
  }

  const keptLine = $derived.by(() => {
    if (!kept) return '';
    const parts = (['rooms', 'boards', 'keys', 'contacts'] as const).filter((what) => kept![what] > 0).map((what) => plural(dict, locale, `app.count.${what}`, kept![what]));
    return parts.length ? parts.join(', ') : t(dict, 'app.wipe.nothing');
  });

  const cleanLine = $derived(cleanSlate
    ? t(dict, 'app.wipe.clean').replace('{rooms}', plural(dict, locale, 'app.count.rooms', cleanSlate.rooms)).replace('{keys}', plural(dict, locale, 'app.count.keys', cleanSlate.keys))
    : '');

  function openWipe() {
    kept = null;
    panicDialogOpen = true;
    void countKept();
  }

  async function eraseEverything() {
    if (wiping) return;
    const before = kept;
    const guarded = overlayGuard;
    await handlePanic();
    if (wipeIssueOpen) return;
    // The step back that closes the dialog names the tab it was opened on, so the list comes after it.
    if (guarded) await new Promise((resolve) => { window.addEventListener('popstate', () => setTimeout(resolve), { once: true }); setTimeout(resolve, 800); });
    if (activeView !== 'hub') return;
    if (activeTab !== 'chats') switchTab('chats');
    const now = await countKept();
    toastOpen = false;
    if (before && !prefersReducedMotion()) {
      cleanSlate = { rooms: before.rooms + before.boards, keys: before.keys };
      await tick();
      // A timer, not a frame: a page that is hidden or busy must not go on showing what is gone.
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    cleanSlate = { rooms: now.rooms + now.boards, keys: now.keys };
  }

  $effect(() => {
    if (activeTab !== 'chats' || rooms.length || activeView !== 'hub') cleanSlate = null;
  });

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

  function closeVaultExport() {
    vaultExportOpen = false;
    vaultExportPw = '';
    vaultExportAttempted = false;
    consumeOverlayGuard();
  }

  function closeVaultImport() {
    vaultImportOpen = false;
    vaultImportPw = '';
    vaultImportFile = null;
    vaultImportError = null;
    consumeOverlayGuard();
  }

  function pickVaultFile(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    vaultImportFile = file;
    vaultImportError = null;
    triggerHaptic('light');
  }

  async function handleVaultImport() {
    if (vaultImportBusy) return;
    const file = vaultImportFile;
    const password = vaultImportPw.trim();
    if (!file || !password) {
      vaultImportError = file ? { at: 'password', text: t(dict, 'common.error.password') } : { at: 'file', text: t(dict, 'common.error.file') };
      triggerHaptic('warning');
      void focusFirstInvalid(document.querySelector('[data-app-overlay="vaultImport"]'));
      return;
    }
    vaultImportBusy = true;
    vaultImportError = null;
    try {
      let rows: Awaited<ReturnType<typeof decodeVaultBackup>>;
      try {
        rows = await decodeVaultBackup(await file.text(), password);
      } catch (err) {
        // Only the envelope can tell that a password is wrong; anything else is about the file.
        if (!(err instanceof Error) || err.message !== 'Wrong password') {
          vaultImportError = { at: 'file', text: t(dict, err instanceof DOMException && err.name === 'NotReadableError' ? 'app.backup.unreadable' : 'app.backup.notBackup') };
          triggerHaptic('warning');
          return;
        }
        vaultImportError = { at: 'password', text: t(dict, 'app.backup.wrongPassword') };
        const field = document.querySelector<HTMLInputElement>('#app-vault-import-pw');
        refuse(field);
        field?.focus();
        field?.select();
        return;
      }
      if (locked || wiping) return;
      const count = await importVaultRows(rows);
      await loadRooms();
      closeVaultImport();
      showToast(count ? t(dict, 'app.backup.importDone').replace('{rooms}', plural(dict, locale, 'app.count.rooms', count)) : t(dict, 'app.backup.importEmpty'), count ? 'success' : 'warning');
    } catch {
      showToast(t(dict, 'app.error'));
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

    // The title bar of a room says it by itself.
    const onOffline = () => { if (activeView === 'hub') showToast(t(dict, 'app.offline'), false); };
    const onOnline = () => { if (activeView === 'hub') showToast(t(dict, 'app.backOnline'), false); };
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
      if (guardHasLeft()) return;
      overlayGuard = false;
      if (keysSheetOpen && leaveHeldView()) {
        pushOverlayGuard();
        return;
      }
      dropUploadCheck();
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
    const removeUploadCheck = drawUploadCheckWith(showUploadCheck);
    return () => {
      removeUploadCheck();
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
      clearTimeout(rowNoteTimer);
      clearTimeout(lpTimer);
      clearInterval(updateTimer);
    };
  });
</script>

{#snippet roomRow(room: RoomEntry)}
  {@const name = room.label || room.roomId}
  {@const [head, tail] = nameParts(name)}
  <ListItem
    class="app-room-row {pressingId === room.id ? 'app-row-press' : actionsRoom?.id === room.id ? 'app-row-active' : ''}"
    data-room={room.id}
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
    subtitle={rowHint(room)}
    strongTitle={true}
  >
    {#snippet title()}
      <span class="sr-only">{name}</span><span class="app-room-row__name" aria-hidden="true"><span>{head}</span>{#if tail}<span>{tail}</span>{/if}</span>
    {/snippet}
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
          <span class="app-row-meta__icon"><AppIcons name="pin" size={16} /></span>
          <span class="sr-only">{t(dict, 'app.filter.pinned')}</span>
        {/if}
        {#if notifyRooms.has(room.roomId)}
          <span class="app-row-meta__icon"><AppIcons name="bell" size={16} /></span>
          <span class="sr-only">{t(dict, 'app.row.notifyOnDone')}</span>
        {/if}
        <span class="app-row-meta__time">{rowStamp(room.lastSeen)}</span>
      </span>
    {/snippet}
  </ListItem>
{/snippet}

{#snippet roomFace(seed: string, icon: IconName, hopping = false)}
  <span class="app-room-face" class:app-room-face--empty={!seed} style={seed ? `background: ${identiconBackground(seed)}` : undefined} use:hop={hopping ? faceKey : ''} aria-hidden="true">{#if !seed}<AppIcons name={icon} size={20} />{/if}</span>
{/snippet}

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
    <div class="app-sheet-bar">
      <h3 id={id} class="app-sheet-bar__title">{title}</h3>
      <button type="button" class="app-sheet-bar__btn" onclick={onClose} aria-label={t(dict, confirm ? 'app.cancel' : 'app.sheet.close')}>
        <AppIcons name="close" size={20} />
      </button>
    </div>
  {/if}
{/snippet}

{#snippet choiceRow(title: string, selected: boolean, pick: () => void, text?: string, tabstop?: number, swatch?: string)}
  {#if platform === 'material'}
    <ListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button', role: 'radio', 'aria-checked': selected, ...(tabstop === undefined ? {} : { tabindex: tabstop }) }} {title} {text} strongTitle={false} onClick={pick}>
      {#snippet media()}<span class="app-radio" class:app-radio--on={selected} aria-hidden="true"></span>{/snippet}
      {#snippet after()}
        {#if swatch}<span class="app-seed-swatch" style="background: {swatch}" aria-hidden="true"></span>{/if}
      {/snippet}
    </ListItem>
  {:else}
    <ListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button', role: 'radio', 'aria-checked': selected, ...(tabstop === undefined ? {} : { tabindex: tabstop }) }} {title} {text} strongTitle={false} onClick={pick}>
      {#snippet after()}
        {#if selected}<AppIcons name="check" size={20} class="text-[var(--app-tint)]" />{/if}
      {/snippet}
    </ListItem>
  {/if}
{/snippet}

{#snippet settingIcon(name: IconName, tone: 'accent' | 'danger' | 'neutral' = 'neutral')}
  {#if platform === 'ios'}
    <span class="app-icon-tile app-icon-tile--{tone}" aria-hidden="true"><AppIcons {name} size={17} /></span>
  {:else}
    <span class="app-icon-plain" class:app-icon-plain--danger={tone === 'danger'} aria-hidden="true"><AppIcons {name} size={24} /></span>
  {/if}
{/snippet}

{#snippet valueRow(title: string, value: string, icon: IconName, open: () => void, tone: 'accent' | 'neutral' = 'neutral')}
  <ListItem
    link
    chevronMaterial={false}
    linkComponent="button"
    linkProps={{ type: 'button' }}
    {title}
    after={platform === 'ios' ? value : undefined}
    subtitle={platform === 'ios' ? undefined : value}
    class="app-value-row"
    onClick={open}
  >
    {#snippet media()}{@render settingIcon(icon, tone)}{/snippet}
  </ListItem>
{/snippet}

{#snippet switchRow(title: string, icon: IconName, on: boolean, flip: () => void, hint?: string, tone: 'accent' | 'neutral' = 'neutral', busy = false, key = 0)}
  <ListItem {title} subtitle={hint}>
    {#snippet media()}{@render settingIcon(icon, tone)}{/snippet}
    {#snippet after()}
      {#if busy}<span class="app-spinner me-3" aria-hidden="true"></span>{/if}
      {#key key}<Toggle checked={on} {@attach asSwitch(title)} onChange={flip} />{/key}
    {/snippet}
  </ListItem>
{/snippet}

{#snippet actionRow(title: string, icon: IconName, run: () => void, hint: string, tone: 'accent' | 'neutral' = 'neutral')}
  <ListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button' }} {title} subtitle={hint} onClick={run}>
    {#snippet media()}{@render settingIcon(icon, tone)}{/snippet}
  </ListItem>
{/snippet}

{#snippet startRow(title: string, hint: string, icon: IconName, run: () => void, first = false)}
  <ListItem link chevronMaterial={false} linkComponent="button" linkProps={{ type: 'button' }} {title} subtitle={hint} class="app-start-row" onClick={run}>
    {#snippet media()}<span class="app-row-icon" class:app-row-icon--first={first} aria-hidden="true"><AppIcons name={icon} size={24} /></span>{/snippet}
  </ListItem>
{/snippet}

{#snippet rowState(busy: boolean, row: 'version' | 'cache')}
  {#if busy}
    <span class="app-spinner" aria-hidden="true"></span>
  {:else if rowNote?.row === row && rowNote.ok}
    <span class="app-row-done" aria-hidden="true"><AppIcons name="check" size={20} /></span>
  {/if}
{/snippet}

{#snippet buildNote()}
  <span class="app-version">{shotsMode ? 'encrypt.click' : describeVersion(CURRENT_VERSION, locale)}</span>
  <span role="status">{#if rowNote?.row === 'version'}<span class={rowNote.ok ? 'sr-only' : 'app-row-failed'}>{t(dict, rowNote.ok ? 'app.settings.upToDate' : 'app.settings.updateCheckFailed')}</span>{/if}</span>
{/snippet}

{#snippet cacheNote()}
  <span role="status" class:app-row-failed={rowNote?.row === 'cache' && !rowNote.ok}>{t(dict, rowNote?.row === 'cache' ? (rowNote.ok ? 'app.settings.clearCacheDone' : 'app.settings.clearCacheError') : 'app.settings.clearCacheHint')}</span>
{/snippet}

{#snippet hubTitle()}
  <h1 class="app-hub-label">{t(dict, `app.tab.${activeTab}`)}</h1>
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
    centerTitle={platform === 'ios'}
    titleClass="app-room-title"
  >
    {#snippet left()}
      <NavbarBackLink component="button" type="button" {@attach asButton} text={backLabel} showText={false} iconOnly onClick={leaveRoom} aria-label={`${t(dict, 'common.back')}: ${backLabel}`} />
    {/snippet}
    {#snippet title()}
      {@const name = activeRoomLabel || activeRoomId}
      {@const [head, tail] = nameParts(name)}
      {#if platform === 'material'}{@render roomFace(activeRoomId, 'hash')}{/if}
      <h1 class="app-room-heading">
        {#if activeView === 'room'}
          <button type="button" class="app-nav-title app-room-name" onclick={() => roomInfo?.()} aria-label={`${name}, ${t(dict, 'chat.members')}`}>
            <span>{head}</span>{#if tail}<span>{tail}</span>{/if}
          </button>
        {:else}
          <span class="sr-only">{name}</span><span class="app-room-name" aria-hidden="true"><span>{head}</span>{#if tail}<span>{tail}</span>{/if}</span>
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
      {:else}
        <button
          type="button"
          class="app-conn-status"
          class:app-conn-status--idle={roomConn === 'connected' && !roomSealed}
          hidden={roomConn === 'asking'}
          onclick={() => {
            if (roomConn === 'connecting') roomReconnect?.();
          }}
          aria-label={roomSealed ? t(dict, 'chat.encryptedFull') : roomConn === 'connecting' ? `${t(dict, 'chat.connecting')} – ${t(dict, 'app.room.reconnect')}` : t(dict, 'chat.connecting')}
          disabled={roomConn !== 'connecting'}
        >
          <LockIcon locked={roomSealed} />
          <span>{t(dict, roomSealed ? 'app.room.encrypted' : 'chat.connecting')}</span>
        </button>
      {/if}
    {/snippet}
    {#snippet right()}
      {#if activeView === 'room' && !roomCallState.active}
        <button
          type="button"
          class="app-nav-btn shrink-0 w-11 h-11 flex items-center justify-center {platform === 'ios' ? 'rounded-full' : 'text-primary rounded-lg'}"
          onclick={() => roomCall?.()}
          aria-label={t(dict, 'chat.callStart')}
          disabled={!roomCallState.ready}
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
  {#if platform === 'material' && (activeTab === 'chats' || activeTab === 'boards') && visibleRooms.length > 0 && !searchQuery.trim()}
    {@const label = t(dict, activeTab === 'boards' ? 'app.new.titleBoard' : 'app.new.titleChat')}
    <Fab
      component="button"
      type="button"
      class="app-fab fixed z-40 {fabSmall ? 'app-fab--small' : ''}"
      text={label}
      aria-label={label}
      onClick={() => openNewRoom(activeTab === 'boards' ? 'whiteboard' : 'chat')}
    >
      {#snippet icon()}<AppIcons name="plus" size={24} />{/snippet}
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
            onConnStatus={(s) => (boardConn = s)}
            onHaptic={triggerHaptic}
            bind:requestReconnect={boardReconnect}
            bind:requestInvite={boardInvite}
            onOverlayChange={onChildOverlay}
            bind:closeOverlay={closeChildOverlay}
            onClearRequest={(doClear, text) => {
              pendingClearBoard = doClear;
              clearBoardText = text;
              clearBoardDialogOpen = true;
            }}
          />
        </div>
      {/if}
    {:else}
      <main class="flex-1 overflow-y-auto min-h-0 app-scroll" class:app-scroll--scrolled={hubScrolled} bind:this={scroller} onscroll={onHubScroll}>
        <Navbar
          class="{platform === 'material' ? 'app-bar ' : ''}app-hub-bar z-40"
          centerTitle={false}
          title={hubTitle}
          right={platform === 'ios' && (activeTab === 'chats' || activeTab === 'boards') ? hubPlus : undefined}
        />

      {#if activeTab === 'chats' || activeTab === 'boards'}
        {#if listTools}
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
              <div class="app-filter" role="group" aria-label={t(dict, 'app.tab.chats')} use:glide={{ attr: 'aria-pressed' }}>
                {#each [['all', 'app.filter.all'], ['ttl', 'app.filter.ttl'], ['pinned', 'app.filter.pinned']] as [value, key] (value)}
                  <button type="button" aria-pressed={chatFilter === value} onclick={() => { chatFilter = value as typeof chatFilter; triggerHaptic('light'); }}>
                    <span class="app-seg">
                      {#if platform === 'material' && chatFilter === value}<AppIcons name="check" size={16} />{/if}
                      {t(dict, key)}
                    </span>
                  </button>
                {/each}
              </div>
            {/if}
          </div>
        {/if}

        <div class="app-content">
          {#if visibleRooms.length > 0}
            <List strong inset dividersMaterial={false} class="app-group my-3!">
              {#each visibleRooms as room (room.id)}
                {@render roomRow(room)}
              {/each}
            </List>
            {#if oneDoor}<p class="app-group-note">{t(dict, opensNow(listedRooms[0]) ? 'app.list.allOpen' : 'app.list.allAsk')}</p>{/if}
          {:else if searchQuery.trim() || chatFilter !== 'all'}
            {@const filtered = !searchQuery.trim()}
            <div class="app-empty">
              <span class="app-empty__icon" aria-hidden="true">
                <AppIcons name={filtered ? (chatFilter === 'pinned' ? 'pin' : 'timer') : 'search'} size={28} />
              </span>
              <p class="app-empty__title">
                {t(dict, filtered ? (chatFilter === 'pinned' ? 'app.empty.noPinned' : 'app.empty.noTtl') : 'app.empty.noResults')}
              </p>
              <p class="app-empty__text">
                {t(dict, filtered ? (chatFilter === 'pinned' ? 'app.empty.noPinnedHint' : 'app.empty.noTtlHint') : 'app.empty.noResultsHint')}
              </p>
              {#if filtered}
                <Button rounded tonal class="app-hit-btn app-tonal-btn px-5 w-auto! whitespace-nowrap mt-6" onClick={() => { chatFilter = 'all'; triggerHaptic('light'); }}>
                  {t(dict, 'app.filter.showAll')}
                </Button>
              {/if}
            </div>
          {:else if roomsLoaded}
            {#if cleanLine}
              <p class="app-clean" role="status"><Odometer text={cleanLine} /></p>
            {/if}
            <List strong inset dividersMaterial={false} class="app-group my-3!">
              {#if activeTab === 'boards'}
                {@render startRow(t(dict, 'app.empty.startBoard'), t(dict, 'app.empty.startBoardHint'), 'whiteboard', () => openNewRoom('whiteboard'), true)}
              {:else}
                {@render startRow(t(dict, 'app.empty.startChat'), t(dict, 'app.empty.startChatHint'), 'chat', () => openNewRoom('chat'), true)}
                {@render startRow(t(dict, 'app.empty.joinChat'), t(dict, 'app.empty.joinChatHint'), 'join', () => { joinRoomSheetOpen = true; })}
              {/if}
            </List>
            <p class="app-group-note">{t(dict, activeTab === 'boards' ? 'app.empty.keptBoards' : 'app.empty.keptChats')}</p>
          {/if}

          {#if visibleRooms.length > 0 && activeTab === 'chats'}
            <List strong inset dividersMaterial={false} class="app-group my-3!">
              <ListItem
                link
                chevronMaterial={false}
                linkComponent="button"
                linkProps={{ type: 'button' }}
                title={t(dict, 'app.join.row')}
                onClick={() => { joinRoomSheetOpen = true; }}
              >
                {#snippet media()}<span class="app-row-icon" aria-hidden="true"><AppIcons name="join" size={20} /></span>{/snippet}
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
            <ShareForm {locale} {dict} appMode onkeys={() => { keysSheetOpen = true; }} keysOpen={keysSheetOpen} />
          </div>
          <div class="app-content">
            <List strong inset dividersMaterial={false} class="app-group my-3!">
              <ListItem link chevron={false} href={`${locale === 'en' ? '' : `/${locale}`}/u`} title={t(dict, 'app.files.openGot')} subtitle={t(dict, 'app.files.openGotHint')} strongTitle={false}>
                {#snippet media()}<span class="app-row-icon" aria-hidden="true"><AppIcons name="lock-open" size={20} /></span>{/snippet}
                {#snippet after()}<AppIcons name="leave" size={20} />{/snippet}
              </ListItem>
            </List>
          </div>
        {/if}
      {:else if activeTab === 'settings'}
        <div class="app-content app-settings">
          <BlockTitle>{t(dict, 'app.settings.security')}</BlockTitle>
          <List strong inset class="app-group">
            {@render switchRow(t(dict, 'app.settings.lock'), 'lock', lockEnabled, toggleLock, t(dict, 'app.settings.lockHint'), 'accent', lockBusy, lockToggleKey)}
            {#if lockEnabled}
              {@render valueRow(t(dict, 'app.settings.lockTimeout'), lockTimeoutLabel(), 'timer', () => openPrefSheet('lockTimeout'), 'accent')}
            {/if}
            {#if vaultKnown && vaultKnown !== 'names'}
              {@render switchRow(t(dict, 'app.settings.remember'), 'lock-open', rememberPasswords === true, toggleRemember, t(dict, 'app.settings.rememberHint'), 'accent', rememberBusy, rememberToggleKey)}
            {/if}
            <ListItem
              link
              chevronMaterial={false}
              linkComponent="button"
              linkProps={{ type: 'button' }}
              title={t(dict, 'app.settings.keys')}
              subtitle={t(dict, 'app.settings.keysHint')}
              onClick={() => { keysSheetOpen = true; }}
            >
              {#snippet media()}{@render settingIcon('key', 'accent')}{/snippet}
            </ListItem>
            {@render actionRow(t(dict, 'app.backup.export'), 'download', () => { vaultExportPw = ''; vaultExportAttempted = false; vaultExportOpen = true; }, t(dict, 'app.backup.exportHint'), 'accent')}
            {@render actionRow(t(dict, 'app.backup.import'), 'upload', () => { vaultImportOpen = true; }, t(dict, 'app.backup.importHint'), 'accent')}
          </List>

          <BlockTitle>{t(dict, 'app.settings.rooms')}</BlockTitle>
          <List strong inset class="app-group">
            {@render valueRow(t(dict, 'app.settings.defaultRoomMode'), roomModeLabel(), defaultRoomMode === 'ttl' ? 'timer' : 'history', () => openPrefSheet('roomMode'))}
            {#if notifPermission !== 'unsupported'}
              {@render actionRow(t(dict, 'app.settings.notifications'), notifPermission === 'granted' ? 'bell' : 'bell-off', () => void handleNotificationSetting(), notifLabel())}
            {/if}
            {@render switchRow(t(dict, 'app.settings.keepAwake'), 'lightbulb', keepAwake, () => {
              keepAwake = !keepAwake;
              saveKeepAwake(keepAwake);
              triggerHaptic('light');
            })}
          </List>

          <BlockTitle>{t(dict, 'app.settings.appearance')}</BlockTitle>
          <List strong inset class="app-group">
            {@render valueRow(t(dict, 'app.settings.theme'), themeLabel(), appearance === 'light' ? 'sun' : appearance === 'dark' ? 'moon' : 'monitor', () => openPrefSheet('theme'))}
            {#if platform === 'material'}
              {@render valueRow(t(dict, 'app.settings.seed'), seedLabel(), 'palette', () => openPrefSheet('seed'))}
            {/if}
            {@render valueRow(t(dict, 'app.settings.design'), designLabel(), 'smartphone', () => openPrefSheet('platform'))}
            {@render switchRow(t(dict, 'app.settings.amoled'), 'moon', amoled, () => applyAppTheme({ amoled: !amoled }), t(dict, 'app.settings.amoledHint'))}
            {#if platform === 'ios'}
              {@render switchRow(t(dict, 'app.settings.reduceTransparency'), 'contrast', reduceTransparency, () => {
                reduceTransparency = !reduceTransparency;
                saveReduceTransparency(reduceTransparency);
                applyReduceTransparency(reduceTransparency);
                triggerHaptic('light');
              }, t(dict, 'app.settings.reduceTransparencyHint'))}
            {/if}
            {@render switchRow(t(dict, 'app.settings.reduceMotion'), 'accessible', reduceMotion, () => {
              reduceMotion = !reduceMotion;
              saveReduceMotion(reduceMotion);
              applyReduceMotion(reduceMotion);
              triggerHaptic('light');
            })}
          </List>

          <BlockTitle>{t(dict, 'app.settings.app')}</BlockTitle>
          <List strong inset class="app-group">
            {@render valueRow(t(dict, 'app.settings.language'), languageName(), 'globe', () => { langSheetOpen = true; })}
            {#if hapticsOk}
              {@render valueRow(t(dict, 'app.settings.haptics'), hapticsLabel(), 'haptic', () => openPrefSheet('haptics'))}
            {/if}
            {#if !shotsMode && updateAvailable}
              <ListItem title={t(dict, 'app.update.available')} subtitle={buildNote} strongTitle={false}>
                {#snippet media()}{@render settingIcon('update')}{/snippet}
                {#snippet after()}<Button small rounded tonal class="app-hit-btn app-tonal-btn w-auto! px-4" disabled={updating} onClick={updateApp}>{t(dict, 'app.settings.update')}</Button>{/snippet}
              </ListItem>
            {:else}
              <ListItem
                link
                chevron={false}
                linkComponent="button"
                linkProps={{ type: 'button', 'aria-disabled': checkingUpdate || updating || undefined }}
                title={t(dict, checkingUpdate ? 'app.settings.checkingUpdates' : shotsMode || latestVersion ? 'app.settings.upToDate' : 'app.settings.checkUpdates')}
                subtitle={buildNote}
                strongTitle={false}
                onClick={() => { triggerHaptic('light'); void checkForUpdate(true); }}
              >
                {#snippet media()}{@render settingIcon('refresh')}{/snippet}
                {#snippet after()}{@render rowState(checkingUpdate, 'version')}{/snippet}
              </ListItem>
            {/if}
            <ListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button', 'aria-disabled': clearingCache || undefined }} title={t(dict, 'app.settings.clearCache')} subtitle={cacheNote} strongTitle={false} onClick={() => void handleClearCache()}>
              {#snippet media()}{@render settingIcon('database')}{/snippet}
              {#snippet after()}{@render rowState(clearingCache, 'cache')}{/snippet}
            </ListItem>
          </List>

          <List strong inset class="app-group">
            <ListItem link linkComponent="button" linkProps={{ type: 'button' }} chevron={false} subtitle={t(dict, 'app.settings.wipeHint')} onClick={openWipe}>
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
            onConnStatus={(s) => (chatConn = s)}
            bind:requestReconnect={chatReconnect}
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
      class="app-sheet app-sheet--form pb-[env(safe-area-inset-bottom)]"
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
        <div class="app-sheet-fields">
          <div class="app-sheet-cell">
            <div class="app-sheet-field" class:app-sheet-field--invalid={newRoomNameError}>
              {@render roomFace(normalizeRoomId(newRoomName), 'hash', true)}
              <label for="app-new-name">{t(dict, 'app.new.name')}</label>
              <span class="app-sheet-field__value" class:app-sheet-field__value--rolling={nameRolling}>
                <input
                  type="text"
                  id="app-new-name"
                  placeholder={t(dict, newRoomKind === 'whiteboard' ? 'whiteboard.customRoomIdPlaceholder' : 'chat.customRoomIdPlaceholder')}
                  bind:value={newRoomName}
                  maxlength={64}
                  autocomplete="off"
                  autocapitalize="off"
                  spellcheck={false}
                  aria-invalid={newRoomNameError ? 'true' : undefined}
                  aria-describedby={newRoomNameError ? 'app-new-name-error' : undefined}
                  enterkeyhint="go"
                  oninput={() => { nameRolling = false; }}
                  onkeydown={(e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void handleCreateRoom(); } }}
                />
                {#if nameRolling}{#key newRoomName}<span class="app-sheet-field__roll" aria-hidden="true"><Reel text={newRoomName} onmount /></span>{/key}{/if}
              </span>
              <button type="button" class="app-sheet-field__btn" aria-label={t(dict, 'chat.start.anotherRoom')} title={t(dict, 'chat.start.anotherRoom')} onclick={() => rollRoomName(true)}>
                <AppIcons name="dices" size={20} />
              </button>
            </div>
            {#if newRoomNameError}<p id="app-new-name-error" class="field-error">{t(dict, 'chat.roomNameRequired')}</p>{/if}
          </div>
          <div class="app-sheet-cell">
            <div class="app-sheet-field app-pass" class:app-sheet-field--invalid={newPwInvalid}>
              <span class="app-room-face app-room-face--lock" class:app-room-face--shut={newPwAccepted} aria-hidden="true"><LockIcon locked={newPwAccepted} size={20} /></span>
              <label for="app-new-pw">{t(dict, 'app.new.password')}</label>
              <PassphraseField {dict} id="app-new-pw" bind:value={newRoomPassword} describedby={newPwMade ? undefined : 'app-new-pw-rules'} invalid={newPwInvalid} required autocomplete="new-password" generate={makeRoomPassword} onsubmit={() => void handleCreateRoom()} />
            </div>
            {#if !newPwMade}
              <div class="app-pass-rules" transition:slide={{ duration: slideMs() }}>
                <PasswordChecklist id="app-new-pw-rules" label={t(dict, 'common.passwordRules')} rules={newPwRules} {dict} invalid={newPwInvalid} reason={newPwReason} filled={!!newRoomPassword.trim()} password={newRoomPassword} bind:weakOk={newRoomWeakOk} room />
              </div>
            {/if}
          </div>
        </div>
        {#if newRoomKind === 'chat'}
          <div class="app-sheet-modes">
            <List strong inset class="app-group app-choices m-0!" role="radiogroup" aria-label={t(dict, 'app.new.messages')} onkeydown={onNewRoomModeKeys}>
              {@render choiceRow(roomModeLabel('live'), newRoomMode === 'live', () => pickNewRoomMode('live'), t(dict, 'chat.modeLiveHint'), newRoomMode === 'live' ? 0 : -1)}
              {@render choiceRow(roomModeLabel('ttl'), newRoomMode === 'ttl', () => pickNewRoomMode('ttl'), t(dict, 'chat.modeTtlHint'), newRoomMode === 'ttl' ? 0 : -1)}
            </List>
            {#if newRoomMode === 'ttl'}
              <div class="app-retention" transition:slide={{ duration: slideMs() }} onintroend={(e) => e.currentTarget.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' })}>
                <div class="app-retention__row">
                  <label for="app-retention">{t(dict, 'chat.retention')}</label>
                  <span class="app-retention__value"><Odometer text={formatDuration(retentionSeconds, locale)} /></span>
                </div>
                <Range
                  min={0}
                  max={RETENTION_CHOICES.length - 1}
                  step={1}
                  bind:value={retentionIndex}
                  inputId="app-retention"
                  onInput={() => triggerHaptic('light')}
                  {@attach asSlider(formatDuration(retentionSeconds, locale))}
                />
                <p class="app-retention__note">{goneAt(retentionSeconds)}</p>
              </div>
            {/if}
          </div>
        {/if}
      </div>
      {#if platform === 'material'}
        <div class="app-sheet-foot">
          <Button large rounded class="w-full" onClick={handleCreateRoom}>
            {t(dict, 'app.new.open')}
          </Button>
        </div>
      {/if}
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
      class="app-sheet app-sheet--form pb-[env(safe-area-inset-bottom)]"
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
        <div class="app-sheet-fields" bind:this={joinCard}>
          <div class="app-sheet-cell">
            {#if joinInvite}
              <div class="app-sheet-field">
                {@render roomFace(joinInvite.roomId, 'hash', true)}
                <span class="app-sheet-field__label" role="status">{t(dict, joinInvite.kind === 'whiteboard' ? 'nav.whiteboard' : 'nav.chat')}{#if joinInvite.password}, {t(dict, 'app.join.withPassword')}{/if}</span>
                <span class="app-sheet-field__value app-room-name"><span>{nameParts(joinInvite.roomId)[0]}</span><span>{nameParts(joinInvite.roomId)[1]}</span></span>
                <button type="button" class="app-sheet-field__btn app-sheet-field__clear" onclick={dropInvite} aria-label={t(dict, 'app.join.other')} title={t(dict, 'app.join.other')}>
                  <AppIcons name="close" size={20} />
                </button>
              </div>
            {:else}
              <div class="app-sheet-field" class:app-sheet-field--invalid={!!joinProblem}>
                {@render roomFace(joinElsewhere ? '' : normalizeRoomId(joinRoomId), 'join', true)}
                <label for="app-join-id">{t(dict, 'app.join.id')}</label>
                <span class="app-sheet-field__value">
                  <input
                    type="text"
                    id="app-join-id"
                    placeholder={t(dict, 'app.join.idPlaceholder')}
                    bind:value={joinRoomId}
                    autocomplete="off"
                    autocapitalize="none"
                    autocorrect="off"
                    spellcheck={false}
                    aria-invalid={joinProblem ? 'true' : undefined}
                    aria-describedby={joinProblem ? 'app-join-id-error' : undefined}
                    enterkeyhint="next"
                    onpaste={(e) => { if (takeInvite(e.clipboardData?.getData('text') ?? '')) e.preventDefault(); }}
                    oninput={(e) => { takeInvite(e.currentTarget.value); }}
                    onkeydown={(e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); document.querySelector<HTMLElement>('#app-join-pw')?.focus(); } }}
                  />
                </span>
                {#if canPaste && !joinRoomId}
                  <button type="button" class="app-sheet-field__paste" onclick={() => void pasteInvite()}>{t(dict, 'app.join.paste')}</button>
                {/if}
              </div>
              {#if joinProblem}<p id="app-join-id-error" class="field-error" role={joinElsewhere ? 'alert' : undefined}>{joinProblem}</p>{/if}
            {/if}
          </div>
          {#if !joinInvite?.password}
            <div class="app-sheet-cell" transition:slide={{ duration: slideMs() }}>
              <div class="app-sheet-field app-pass app-pass--enter">
                <span class="app-room-face app-room-face--lock" aria-hidden="true"><LockIcon locked size={20} /></span>
                <label for="app-join-pw">{t(dict, 'app.join.password')} <span class="label__optional">{t(dict, 'common.optional')}</span></label>
                <PassphraseField {dict} mode="enter" id="app-join-pw" bind:value={joinRoomPassword} autocomplete="current-password" onsubmit={handleJoinRoom} />
              </div>
            </div>
          {/if}
        </div>
      </div>
      {#if platform === 'material'}
        <div class="app-sheet-foot">
          <Button large rounded class="w-full" onClick={handleJoinRoom}>
            {t(dict, 'app.join.connect')}
          </Button>
        </div>
      {/if}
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
        {#if prefSheet === 'seed'}
          <div class="app-seed-sample" aria-hidden="true">
            <span class="app-seed-sample__bubble">{t(dict, 'app.settings.seedAsk')}</span>
            <span class="app-seed-sample__bubble app-seed-sample__bubble--mine">{t(dict, 'app.settings.seedAnswer')}</span>
          </div>
          <!-- svelte-ignore a11y_interactive_supports_focus -->
          <div class="app-seeds" role="radiogroup" aria-label={prefSheetTitle()} onkeydown={onSeedKeys} use:glide>
            {#each SEED_PRESETS as option, i (option.id)}
              {@const [main, bubble, chip] = seedTones(option.hex, scheme === 'dark')}
              <button type="button" class="app-seeds__pick" role="radio" aria-checked={i === seedIndex} tabindex={i === seedIndex ? 0 : -1} onclick={() => pickSeed(option.hex)}>
                <span class="app-seeds__dot" aria-hidden="true"><span style="background: {main}"></span><span style="background: {bubble}"></span><span style="background: {chip}"></span></span>
                <span class="app-seeds__name">{t(dict, `app.settings.seed.${option.id}`)}</span>
              </button>
            {/each}
          </div>
        {:else}
        <List strong inset class="app-group app-choices m-0!" role="radiogroup" aria-label={prefSheetTitle()}>
          {#if prefSheet === 'platform'}
            {@render choiceRow(t(dict, 'app.settings.designIos'), platform === 'ios', () => { applyAppTheme({ platform: 'ios' }); closePrefSheet(); })}
            {@render choiceRow(t(dict, 'app.settings.designMaterial'), platform === 'material', () => { applyAppTheme({ platform: 'material' }); closePrefSheet(); })}
          {:else if prefSheet === 'theme'}
            {@render choiceRow(t(dict, 'app.settings.themeSystem'), appearance === 'system', () => { applyAppTheme({ appearance: 'system' }); closePrefSheet(); })}
            {@render choiceRow(t(dict, 'app.settings.themeLight'), appearance === 'light', () => { applyAppTheme({ appearance: 'light' }); closePrefSheet(); })}
            {@render choiceRow(t(dict, 'app.settings.themeDark'), appearance === 'dark', () => { applyAppTheme({ appearance: 'dark' }); closePrefSheet(); })}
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
        {/if}
        {#if prefSheet === 'haptics' && hapticsOk}
          <div class="app-pref-test">
            <button type="button" class="app-sheet-btn app-sheet-btn--tonal" use:hapticTap={'medium'} onclick={() => haptic('medium')}>
              {t(dict, 'app.settings.hapticsTest')}
            </button>
          </div>
        {/if}
      </div>
    </Sheet>

    <AppUploadCheck {dict} check={uploadCheck} opened={uploadCheckOpen} header={sheetHeader} />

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
      style="bottom: calc({activeView === 'hub' ? 'env(safe-area-inset-bottom, 0px) + 6.5rem' : `max(env(safe-area-inset-bottom, 0px), 1.75rem) + ${activeView === 'board' ? '10.5rem' : '4.5rem'}`})"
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
      <span id="app-panic-body" class="app-wipe">
        <span>{t(dict, 'app.settings.wipeBody')}{#if kept?.passkeys}{' '}{t(dict, 'app.wipe.passkeys')}{/if}</span>
        <span class="app-wipe__kept">{keptLine}</span>
      </span>
      <SlideToConfirm label={t(dict, 'app.settings.wipeSlide')} hint={t(dict, 'app.settings.wipeSlideHint')} active={panicDialogOpen} onconfirm={() => void eraseEverything()} />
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

    <Dialog class={dialogStack(t(dict, 'app.cancel'), t(dict, 'app.backup.exportConfirm'))} opened={vaultExportOpen} inert={!vaultExportOpen} onBackdropClick={closeVaultExport} data-app-overlay="vaultExport" role="dialog" aria-modal="true" aria-labelledby="app-vault-export-title" tabindex="-1">
      {#snippet title()}<span id="app-vault-export-title">{t(dict, 'app.backup.export')}</span>{/snippet}
      <p class="m-0">{t(dict, 'app.backup.exportBody')}</p>
      <div class="app-dialog-field">
        <label for="app-vault-export-pw">{t(dict, 'app.backup.password')}</label>
        <PassphraseField {dict} id="app-vault-export-pw" bind:value={vaultExportPw} describedby="app-vault-export-rules" invalid={!!vaultExportPwError} required autocomplete="new-password" generate={genRoomPassphrase} onsubmit={() => void handleVaultExport()} />
        <PasswordChecklist id="app-vault-export-rules" label={t(dict, 'common.passwordRules')} rules={vaultExportRules} {dict} invalid={!!vaultExportPwError} reason={vaultExportPwError} filled={!!vaultExportPw.trim()} password={vaultExportPw} bind:weakOk={vaultExportWeakOk} />
      </div>
      {#snippet buttons()}
        <DialogButton class="app-dialog-cancel" onClick={closeVaultExport}>{t(dict, 'app.cancel')}</DialogButton>
        <DialogButton strong={platform === 'ios'} class="app-dialog-primary" onClick={handleVaultExport} disabled={vaultExportBusy}>{t(dict, 'app.backup.exportConfirm')}</DialogButton>
      {/snippet}
    </Dialog>

    <Dialog class={dialogStack(t(dict, 'app.remember.later'), t(dict, 'app.remember.enable'))} opened={rememberOfferOpen} inert={!rememberOfferOpen} onBackdropClick={() => dismissRemember()} data-app-overlay="remember" role="dialog" aria-modal="true" aria-labelledby="app-remember-title" aria-describedby="app-remember-body" tabindex="-1">
      {#snippet title()}<span id="app-remember-title">{t(dict, 'app.remember.title')}</span>{/snippet}
      <span id="app-remember-body">{t(dict, rememberNeedsConfirm ? 'app.remember.confirmBody' : 'app.remember.body')}</span>
      {#snippet buttons()}
        <DialogButton class="app-dialog-cancel" onClick={declineRemember}>{t(dict, 'app.remember.later')}</DialogButton>
        <DialogButton strong={platform === 'ios'} class="app-dialog-primary" onClick={() => void acceptRemember()} disabled={rememberBusy}>{t(dict, rememberNeedsConfirm ? 'app.remember.confirm' : 'app.remember.enable')}</DialogButton>
      {/snippet}
    </Dialog>

    <Dialog class={dialogStack(t(dict, 'app.cancel'), t(dict, 'app.backup.importConfirm'))} opened={vaultImportOpen} inert={!vaultImportOpen} onBackdropClick={closeVaultImport} data-app-overlay="vaultImport" role="dialog" aria-modal="true" aria-labelledby="app-vault-import-title" tabindex="-1">
      {#snippet title()}<span id="app-vault-import-title">{t(dict, 'app.backup.import')}</span>{/snippet}
      <label class="app-dialog-file" class:app-dialog-file--set={vaultImportFile}>
        <input
          type="file"
          class="sr-only"
          accept="application/json,.json"
          disabled={vaultImportBusy}
          aria-invalid={vaultImportError?.at === 'file' ? 'true' : undefined}
          aria-describedby={vaultImportError?.at === 'file' ? 'app-vault-import-file-error' : undefined}
          onchange={(e) => pickVaultFile(e.currentTarget)}
        />
        <AppIcons name={vaultImportFile ? 'file-lock' : 'upload'} size={24} />
        <span class="app-dialog-file__text">
          <span class="app-dialog-file__name">{vaultImportFile?.name ?? t(dict, 'app.backup.chooseFile')}</span>
          {#if vaultImportFile}<span class="app-dialog-file__size">{formatBytes(vaultImportFile.size, locale)}</span>{/if}
        </span>
      </label>
      {#if vaultImportError?.at === 'file'}<p id="app-vault-import-file-error" class="field-error app-dialog-error">{vaultImportError.text}</p>{/if}
      <div class="app-dialog-field" oninput={() => { if (vaultImportError?.at === 'password') vaultImportError = null; }}>
        <label for="app-vault-import-pw">{t(dict, 'app.backup.password')}</label>
        <PassphraseField {dict} mode="enter" id="app-vault-import-pw" bind:value={vaultImportPw} invalid={vaultImportError?.at === 'password'} describedby={vaultImportError?.at === 'password' ? 'app-vault-import-pw-error' : undefined} onsubmit={() => void handleVaultImport()} />
        {#if vaultImportError?.at === 'password'}<p id="app-vault-import-pw-error" class="field-error app-dialog-error" role="alert">{vaultImportError.text}</p>{/if}
      </div>
      {#snippet buttons()}
        <DialogButton class="app-dialog-cancel" onClick={closeVaultImport}>{t(dict, 'app.cancel')}</DialogButton>
        <DialogButton strong={platform === 'ios'} class="app-dialog-primary" onClick={() => void handleVaultImport()} disabled={vaultImportBusy}>{#if vaultImportBusy}<span class="app-spinner me-2" aria-hidden="true"></span>{/if}{t(dict, 'app.backup.importConfirm')}</DialogButton>
      {/snippet}
    </Dialog>

    <Dialog class={dialogStack(t(dict, 'app.cancel'), t(dict, 'whiteboard.clear.confirm'))} opened={clearBoardDialogOpen} inert={!clearBoardDialogOpen} onBackdropClick={() => { clearBoardDialogOpen = false; consumeOverlayGuard(); }} data-app-overlay="clearBoard" data-restore="#wb-menu-trigger" role="alertdialog" aria-modal="true" aria-labelledby="app-clear-board-title" aria-describedby="app-clear-board-text" tabindex="-1">
      {#snippet title()}<span id="app-clear-board-title">{t(dict, 'whiteboard.clear.title')}</span>{/snippet}
      <span id="app-clear-board-text">{clearBoardText}</span>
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
          {t(dict, 'whiteboard.clear.confirm')}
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
      aria-describedby="app-delete-body"
      tabindex="-1"
    >
      {#snippet title()}<span id="app-delete-title">{t(dict, 'app.remove.title').replace('{name}', () => removing?.label || removing?.roomId || '')}</span>{/snippet}
      <span id="app-delete-body">
        {#if removing && opensNow(removing)}
          {t(dict, removing.kind === 'whiteboard' ? 'app.remove.bodyBoard' : 'app.remove.body')}
        {:else}
          {t(dict, removing?.kind === 'whiteboard' ? 'app.remove.leftBoard' : 'app.remove.left')}
        {/if}
      </span>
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
    <div class="app-lock" role="dialog" aria-modal="true" aria-labelledby="app-lock-title" aria-describedby="app-lock-hint" tabindex="-1" bind:this={lockEl} out:letIn>
      <div class="app-lock__top">
        <span class="app-state-glyph app-lock__glyph" bind:this={lockGlyph} aria-hidden="true"><LockIcon locked size={20} /></span>
        <h1 id="app-lock-title" class="app-lock__title">{t(dict, 'app.lock.title')}</h1>
        {#if lockError && !lockLost}
          <p id="app-lock-hint" class="app-lock__hint app-lock__hint--error" role="alert">{lockError}</p>
        {:else}
          <p id="app-lock-hint" class="app-lock__hint">{t(dict, lockLost ? 'app.lock.lostBody' : 'app.lock.hint')}</p>
        {/if}
      </div>
      <div class="app-lock__actions">
        {#if lockLost}
          <SlideToConfirm label={t(dict, 'app.settings.wipeSlide')} hint={t(dict, 'app.settings.wipeSlideHint')} active onconfirm={() => void eraseEverything()} />
          <button type="button" class="app-lock__link" onclick={() => showLost(false)}>{t(dict, 'app.cancel')}</button>
        {:else}
          <Button large rounded class="app-lock__btn" disabled={lockBusy} onClick={() => void pressUnlock()}>
            {#if lockBusy}<span class="app-spinner" aria-hidden="true"></span>{/if}
            {lockError ? t(dict, 'app.lock.retry') : t(dict, 'app.lock.unlock')}
          </Button>
          {#if lockFails >= 2}
            <button type="button" class="app-lock__link" onclick={() => showLost(true)}>{t(dict, 'app.lock.lost')}</button>
          {/if}
        {/if}
      </div>
    </div>
  {/if}
</App>
