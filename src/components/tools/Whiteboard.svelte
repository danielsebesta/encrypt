<script lang="ts">
  import LockIcon from '../ui/LockIcon.svelte';
  import MorphIcon from '../ui/MorphIcon.svelte';
  import { hop, pulse, refuse } from '../../lib/motion';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import { plural } from '../../lib/plural';
  import { glide } from '../ui/glide';
  import Odometer from '../ui/Odometer.svelte';
  import Disclosure from '../ui/Disclosure.svelte';
  import { haptic } from '../../lib/haptics';
  import { Sheet } from 'konsta/svelte';
  import { syncAnswerDelay } from '../../lib/whiteboardSyncElection';
  import { ReplayWindow, safeColor } from "../../lib/roomAccess";
  import { newAlias, parseAlias, aliasWire, aliasKey, aliasName, aliasColor, aliasGradient, gradientFor, loadLabel, saveLabel, takeChosenLabel, nicknameKey, parseNickname, type Alias, type RoomLabel } from "../../lib/alias";
  import { onMount, onDestroy, tick } from 'svelte';
  import PartySocket from 'partysocket';
  import * as Y from 'yjs';
  import { Editor, Store, THEMES, COLOR_IDS, SIZE_IDS, DASH_IDS, FILL_IDS, GEO_IDS, FONTS, SIZES } from '@quickdrawjs/core';
  import type { Diff, ShapeRecord, AssetRecord, ScribbleStroke, ToolId, GeoId, Styles } from '@quickdrawjs/core';
  import '@quickdrawjs/core/quickdraw.css';
  import { deriveBoardAccess, boardLocalKey, bytesToB64, b64ToBytes } from '../../lib/whiteboardCrypto';
  import { assetBytes, burningEntry, sanitizeScribbles, validBoardChatItem, BOARD_CHAT_MAX_TEXT, BOARD_CHAT_KEEP, BOARD_ASSET_BYTES, type BoardAsset, type BoardChatItem, type UnsignedBoardChatItem } from '../../lib/whiteboardRecords';
  import { encodeBoardImage } from '../../lib/whiteboardImages';
  import { sealEnvelope, openEnvelope, freshEnvelope, signBoardItem, verifyBoardItem, BoardItemSigners, ConnectionKeys, LatestFrames, PeerSession, BoardTrust, type WhiteboardKind, type BoardMember } from '../../lib/whiteboardProtocol';
  import { safetyNumber, keyCode } from '../../lib/chatCrypto';
  import type { SigningIdentity } from '../../lib/roomSignature';
  import { keepRoomIdentity, loadRoomIdentity, loadTrustTable, saveTrustTable, type TrustTable } from '../../lib/chatIdentity';
  import { getWipeEpoch, isWipeInProgress, watchDeviceWipe, wipedSince, wipeRoomStorage, type WipeStage } from '../../lib/appWipe';
  import { forgetLocalBoards } from '../../lib/whiteboardLocalStore';
  import { dropForgottenPassword, dropRecordsOf, noteKeptPassword, notePasswordFromLink, vouchForPassword, watchRoomForgotten } from '../../lib/roomVault';
  import { parseMarkdown, revealSpoilers } from '../../lib/chatMarkdown';
  import { acceptWeakBoard, checkRoomPassword, parseBurnSuffix, roomPasswordOk, weakBoardAccepted } from '../../lib/chatRoomSettings';
  import {
    DOC_PART_BYTES, splitDocUpdate, DocPartAssembler, encodeBoardBackup, parseBoardBackup, BOARD_BACKUP_MAX_BYTES, BOARD_DOC_MAX_BYTES, BOARD_JOIN_MAX_BYTES,
    admittedShape, admittedAsset, guardBoardDoc, admitBoardChat, readBoardImport, boardImportBytes, mergeBoardImport, takeBoardPassword, takeInviteCopied, BoardSyncQueue, BoardSnapshot, BoardDocLimit,
    BoardRefetch, BoardOffer, liveBoard,
  } from '../../lib/whiteboardSync';
  import { encodeEncryptedBoardBackup, decodeEncryptedBoardBackup, isSealedBoardBackup } from '../../lib/whiteboardBackupCrypto';
  import { isAppLocked } from '../../lib/appLock';
  import { t } from '../../lib/t';
  import type { IconName } from '../../lib/iconManifest';
  import SaveRoomButton from './SaveRoomButton.svelte';
  import RoomInviteCard from './RoomInviteCard.svelte';
  import RoomGate, { growFrom, type GateState } from './RoomGate.svelte';
  import BoardMenu from './board/BoardMenu.svelte';
  import BoardPeople from './board/BoardPeople.svelte';
  import BoardFiles, { type FilesView, type SavedFile } from './board/BoardFiles.svelte';
  import StrokeSample from './board/StrokeSample.svelte';
  import { takeRoomKeyFromHash, withRoomKey } from '../../lib/roomLinkKey';
  import { genRoomPassphrase } from '../../lib/roomPassphrase';
  import { copyText } from '../../lib/clipboard';
  import { dropLockPass, readLockPass, saveLockPass } from '../../lib/roomLock';
  import { inviteText } from '../../lib/inviteText';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import { roving } from '../ui/roving';
  import { focusFirstInvalid } from '../../lib/focusInvalid';

  export let locale = 'en';
  export let roomId = '';
  export let partyHost = '';
  export let initialPassword = '';
  export let appMode = false;
  export let onExitApp: (() => void) | undefined = undefined;
  export let onPasswordAccepted: ((password: string) => void) | undefined = undefined;
  export let onForgotten: (() => void) | undefined = undefined;
  export let onRoomSaved: (() => void) | undefined = undefined;
  export let onClearRequest: ((doClear: () => void, text: string) => void) | undefined = undefined;
  export let onConnStatus: ((status: 'connected' | 'connecting' | 'loading' | 'offline' | 'asking') => void) | undefined = undefined;
  export let onHaptic: ((type: 'light' | 'medium' | 'success' | 'warning') => void) | undefined = undefined;
  export let requestReconnect = () => {};
  export let requestInvite = () => {};
  export let onOverlayChange: ((open: boolean) => void) | undefined = undefined;
  export let closeOverlay: () => boolean = () => false;

  export let dict: Record<string, string>;

  let accessToken = "";
  let channelId = "";
  const replay = new ReplayWindow();

  const DOC_FLUSH_MS = 100;
  const CURSOR_SYNC_INTERVAL_MS = 160;
  const CURSOR_MIN_MOVE = 4;
  const HEARTBEAT_INTERVAL_MS = 45000;
  // The whiteboard relay closes sockets above 300 messages or 3 MB per 10 s; stay under that with headroom.
  const RATE_WINDOW_MS = 10000;
  const RATE_MAX_MESSAGES = 240;
  const RATE_MAX_BYTES = 2_400_000;
  const RATE_DOC_HEADROOM = 400_000;
  const RATE_OPTIONAL_SHARE = 0.6;
  const LOCAL_ORIGIN = 'local';
  const IMPORT_ORIGIN = 'import';
  const RESTORE_ORIGIN = 'local-restore';
  const PRUNE_ORIGIN = 'prune';
  const LOCAL_PERSIST_MS = 800;
  // A board at its limit takes over three minutes to arrive, and the member sending it may be serving others first.
  const JOIN_SYNC_MS = 600_000;
  // The last member in line starts to answer a join after three seconds.
  const ANSWERS_MS = 8000;
  const NOTICE_MS = 6000;

  const TOOL_ICONS: Record<Exclude<ToolId, 'geo'>, IconName> = {
    select: 'mouse-pointer-2',
    hand: 'hand',
    draw: 'pencil',
    highlight: 'highlighter',
    eraser: 'eraser',
    laser: 'laser',
    arrow: 'arrow-up-right',
    line: 'slash',
    text: 'type',
    note: 'sticky-note',
  };
  const GEO_ICONS: Partial<Record<GeoId, IconName>> = {
    rectangle: 'shape-rectangle',
    ellipse: 'shape-ellipse',
    star: 'shape-star',
    diamond: 'shape-diamond',
    hexagon: 'shape-hexagon',
    triangle: 'shape-triangle',
    cloud: 'shape-cloud',
  };
  /** Which styles a kind of shape takes, the same table the engine goes by. */
  const STYLED_BY: Record<keyof Styles, string[]> = {
    color: ['draw', 'highlight', 'geo', 'arrow', 'line', 'text', 'note'],
    size: ['draw', 'highlight', 'geo', 'arrow', 'line', 'text', 'note'],
    dash: ['draw', 'geo', 'arrow', 'line'],
    fill: ['geo'],
    font: ['text', 'note', 'geo'],
  };
  const LOST_MS = 1000;
  const BACK_MS = 1500;
  const ARRIVED_MS = 2000;
  const ARRIVED_WARN_MS = 5000;
  const SLOW_MS = 8000;
  const DOOR_MS = 300;
  const NARROW_PX = 640;
  const FACES = 4;

  const TOOLS: { id: ToolId; key: string }[] = [
    { id: 'select', key: 'V' },
    { id: 'draw', key: 'D' },
    { id: 'eraser', key: 'E' },
    { id: 'geo', key: 'G' },
    { id: 'text', key: 'T' },
    { id: 'note', key: 'N' },
    { id: 'hand', key: 'H' },
    { id: 'highlight', key: 'I' },
    { id: 'arrow', key: 'A' },
    { id: 'line', key: 'L' },
    { id: 'laser', key: 'K' },
  ];
  const GEO_KEYS: Partial<Record<GeoId, string>> = { rectangle: 'R', ellipse: 'O' };

  let ws: PartySocket | null = null;
  let cryptoKey: CryptoKey | null = null;
  let alias: Alias;
  let identity: { name: string; color: string; key: string };
  let me: { alias: [number, number, number]; nick?: string };

  function useLabel(label: RoomLabel) {
    alias = label.alias;
    const { nick } = label;
    identity = { name: nick || aliasName(dict, alias), color: aliasColor(alias), key: nick ? nicknameKey(nick) : aliasKey(alias) };
    me = { alias: aliasWire(alias), ...(nick ? { nick } : {}) };
  }
  useLabel({ alias: newAlias(), nick: null });

  // Every payload is signed, so a sender is named only by a validated alias or nickname; free-form names and colors would let a member pass as someone else.
  function senderInfo(p: any) {
    const al = parseAlias(p?.alias) ?? undefined;
    const nick = parseNickname(p?.nick);
    const name = nick || (al ? aliasName(dict, al) : t(dict, 'whiteboard.guest'));
    return { name, color: al ? aliasColor(al) : safeColor(undefined), alias: al, key: nick ? nicknameKey(nick) : al ? aliasKey(al) : 'guest' };
  }

  let boardKey: SigningIdentity | null = null;
  let identityRoom = '';
  let myPk = '';
  let myKeyCode = '';
  let trust: BoardTrust | null = null;
  let trustTable: TrustTable = {};
  const connectionKeys = new ConnectionKeys();
  let memberList: BoardMember[] = [];
  let memberCodes: Record<string, { code: string; safety: string }> = {};
  let peopleOpen = false;
  let canCreate = false;
  let boardMissing = false;
  let roomFull = false;
  let snapshot: BoardSnapshot | null = null;
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let destroyed = false;
  let dropped = false;
  let keepsRecords = true;
  let heldPass: string | undefined;

  // Whoever is inside a locked board has to be able to come back, also after the board was forgotten here.
  function roomPass(): string | undefined {
    return readLockPass(channelId) ?? heldPass;
  }

  function keepRoomPass(pass: unknown) {
    if (typeof pass !== 'string' || !pass) return;
    heldPass = pass;
    if (keepsRecords) saveLockPass(channelId, pass);
  }

  function dropRoomPass() {
    heldPass = undefined;
    dropLockPass(channelId);
  }

  // The board stays open after it is forgotten, but nothing it does from then on may be stored for it again.
  function stopKeepingRecords() {
    keepsRecords = false;
    heldPass = roomPass();
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    snapshot?.invalidate();
    snapshot = null;
    onForgotten?.();
  }

  // The page that forgot the board cannot reach the session of this one, and may not know the channel its records are under.
  async function forgottenElsewhere() {
    if (!keepsRecords) return;
    stopKeepingRecords();
    await dropRecordsOf('whiteboard', roomId, channelId ? [channelId] : []);
  }

  function savedElsewhere() {
    return keepsRecords ? noteKeptPassword('whiteboard', roomId) : keepRecordsAgain();
  }

  // The board is saved again, or could not be forgotten: a reload has to find everything this page still knows.
  async function keepRecordsAgain() {
    onRoomSaved?.();
    if (keepsRecords || isWipeInProgress()) return;
    keepsRecords = true;
    if (!cryptoKey || !boardKey) return;
    const run = entryRun;
    void keepRoomIdentity(identityRoom, boardKey).catch(() => {});
    saveLabel(identityRoom, { alias, nick: me.nick ?? null });
    saveTrustTable(identityRoom, trustTable);
    if (roomLocked) saveLockPass(channelId, roomPass());
    try {
      sessionStorage.setItem(`wb-pw:${roomId}`, acceptedPassword);
      if (canCreate && !roomPasswordOk(acceptedPassword, roomId)) acceptWeakBoard(sessionStorage, roomId);
    } catch {}
    void noteKeptPassword('whiteboard', roomId);
    const localKey = await boardLocalKey(cryptoKey);
    if (destroyed || run !== entryRun || !keepsRecords || snapshot) return;
    snapshot = new BoardSnapshot(localKey, channelId);
    scheduleLocalPersist();
  }

  let connected = false;
  let netOffline = false;
  let lastConnStatus = '';
  function reportConn() {
    const st = netOffline
      ? 'offline'
      : needsPassword
        ? 'asking'
        : connected
          ? 'connected'
          : (cryptoKey && !verifying)
            ? 'connecting'
            : 'loading';
    if (st !== lastConnStatus) { lastConnStatus = st; onConnStatus?.(st); }
  }
  $: if (connected !== undefined || netOffline !== undefined || cryptoKey || needsPassword || verifying) reportConn();
  requestReconnect = () => {
    try { ws?.reconnect(); } catch {}
  };
  const onNetChange = () => {
    const was = netOffline;
    netOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    if (was && !netOffline) try { ws?.reconnect(); } catch {}
    reportConn();
  };
  let verified = false;
  let verifying = true;
  let needsPassword = false;
  let passwordInput = '';
  let passwordError = '';
  $: if (passwordError === t(dict, 'whiteboard.errorEnterPassword') && passwordInput.trim()) passwordError = '';
  let serverPresence = 0;

  let onlineUsers: { id: string; name: string; color: string; alias?: Alias; pk: string; warn: boolean }[] = [];
  let myConnId = '';

  let sharePassword = '';
  let readyOpen = false;
  let readyCopied = false;
  let readyTimer: ReturnType<typeof setTimeout> | undefined;
  let inviteOpen = false;
  let inviteQr = false;
  let backupOpen = false;
  let clearConfirmOpen = false;
  let pendingClear: (() => void) | null = null;
  let clearConfirmed = false;
  let backupMode: 'export' | 'import' = 'export';
  let backupPassword = '';
  let backupStep: 'choose' | 'password' | 'done' = 'choose';
  let backupFile: SavedFile | null = null;
  let backupError = '';
  let backupAttempted = false;
  let backupWrongPassword = false;
  let backupWeakOk = false;
  $: backupChecks = checkRoomPassword(backupPassword, '');
  $: backupPasswordRules = [
    { ok: backupChecks.length, label: t(dict, 'common.passwordRuleLength') },
    { ok: backupChecks.variety, label: t(dict, 'common.passwordRuleVariety') },
    { ok: backupChecks.strength, label: t(dict, 'common.passwordRuleStrength') },
  ];
  $: backupTooWeak = backupMode === 'export' && !backupWeakOk && !roomPasswordOk(backupPassword, '');
  $: backupPasswordError = !backupAttempted ? '' : !backupPassword.trim() ? t(dict, backupMode === 'export' ? 'common.error.newPassword' : 'common.error.password') : backupTooWeak ? t(dict, 'common.passwordWeak') : backupWrongPassword ? t(dict, 'whiteboard.encryptedWrongPassword') : '';
  let filesView: FilesView = 'save';
  $: filesView = backupMode === 'import' ? 'open' : backupStep === 'choose' ? 'save' : backupStep === 'password' ? 'lock' : 'sealed';
  let backupFieldsEl: HTMLElement | undefined;
  let backupBusy = false;
  let pendingEncryptedImport = '';

  let ydoc: Y.Doc;
  let yrecords: Y.Map<ShapeRecord>;
  let yassets: Y.Map<BoardAsset>;
  let ychat: Y.Array<BoardChatItem>;
  let docLimit: BoardDocLimit;
  let stopStoreListener: (() => void) | undefined;

  type ChatView = { id: string; html: string; name: string; color: string; mine: boolean; at: number; expiresAt?: number; pk: string; warn: boolean };
  let chatOpen = false;
  let chatInput = '';
  let chatSaved: ChatView[] = [];
  let chatBurning: ChatView[] = [];
  let chatUnread = 0;
  let chatNow = Date.now();
  let chatListEl: HTMLElement;
  let chatInputEl: HTMLInputElement;
  const store = new Store();
  let editor: Editor | null = null;
  let pendingFit = false;

  let tool: ToolId = 'draw';
  let geoKind: GeoId = 'rectangle';
  let styles: Partial<Record<keyof Styles, string | null>> = {};
  let selectionSize = 0;
  let canUndo = false;
  let canRedo = false;
  let zoom = 1;
  let camTick = 0;
  let gridOn = true;
  let shapeCount = 0;
  let entryCount = 0;
  let themeId: 'light' | 'dark' = 'light';
  let styleOpen = false;
  let menuOpen = false;
  $: if (appMode) onOverlayChange?.(menuOpen || styleOpen || inviteOpen || backupOpen || peopleOpen);
  closeOverlay = () => {
    if (backupOpen) { if (!backupBusy) backupOpen = false; return true; }
    if (peopleOpen) { peopleOpen = false; return true; }
    if (inviteOpen) { inviteOpen = false; return true; }
    if (menuOpen) { menuOpen = false; return true; }
    if (styleOpen) { styleOpen = false; return true; }
    return false;
  };
  let wbMenuEl: HTMLButtonElement | undefined = undefined;
  let isFullscreen = false;
  let fullscreenSupported = false;
  let rootEl: HTMLDivElement;
  let importInput: HTMLInputElement;
  let imageInput: HTMLInputElement;
  let notice: { text: string; error: boolean; move?: boolean } | null = null;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;

  type Cursor = { id: string; x: number; y: number; name: string; color: string; alias?: Alias; pk: string; warn: boolean; lastSeen: number };
  let cursors: Cursor[] = [];
  const remoteScribbles = new Map<string, { list: ScribbleStroke[]; at: number }>();
  let lastCursorSent = 0;
  let lastCursorX = -1e9;
  let lastCursorY = -1e9;
  let lastPointer: { x: number; y: number } | null = null;
  let laserTimer: ReturnType<typeof setTimeout> | null = null;
  let pageHidden = false;

  let roomLocked = false;
  let lockedOut = false;
  let gate: GateState | null = null;
  $: gate = lockedOut ? 'locked' : roomFull ? 'full' : needsPassword ? (boardMissing ? 'missing' : 'password') : verifying ? 'opening' : null;

  let typedAtDoor = false;
  let atDoor = true;
  let doorTimer: ReturnType<typeof setTimeout> | undefined;
  $: if (gate) atDoor = true;
  else if (atDoor && !doorTimer) doorTimer = setTimeout(stepInside, prefersReducedMotion() ? 0 : DOOR_MS);

  function stepInside() {
    doorTimer = undefined;
    if (gate || destroyed) return;
    const card = appMode ? undefined : rootEl?.querySelector('.room-gate__card')?.getBoundingClientRect();
    atDoor = false;
    setTimeout(() => { hintReady = true; }, serverPresence > 1 ? 2500 : 0);
    void tick().then(() => growFrom(rootEl, card));
  }

  function doorField(): HTMLInputElement | null | undefined {
    return rootEl?.querySelector<HTMLInputElement>('.room-gate .input');
  }

  $: if (gate === 'missing' && typedAtDoor) void tick().then(() => {
    const field = doorField();
    field?.focus({ preventScroll: true });
    field?.select();
    refuse(field);
  });
  let greeted = false;
  $: if (gate === 'password' && !greeted) {
    greeted = true;
    if (window.matchMedia('(pointer: fine)').matches) void tick().then(() => doorField()?.focus({ preventScroll: true }));
  }

  let doorSlow = false;
  let slowTimer: ReturnType<typeof setTimeout> | undefined;
  $: knocking = gate === 'opening' && !!cryptoKey && !connected;
  $: followKnock(knocking);

  function followKnock(waiting: boolean) {
    clearTimeout(slowTimer);
    doorSlow = false;
    if (waiting) slowTimer = setTimeout(() => { doorSlow = true; }, SLOW_MS);
  }

  let link: 'fine' | 'lost' | 'back' = 'fine';
  let linkTimer: ReturnType<typeof setTimeout> | undefined;
  $: followLink(verified && !gate, connected);

  function followLink(inside: boolean, online: boolean) {
    clearTimeout(linkTimer);
    if (!inside) link = 'fine';
    else if (!online) linkTimer = setTimeout(() => { link = 'lost'; }, LOST_MS);
    else if (link === 'lost') {
      link = 'back';
      linkTimer = setTimeout(() => { link = 'fine'; }, BACK_MS);
    } else link = 'fine';
  }

  let hintReady = false;
  let hintDone = false;
  $: if (shapeCount) hintDone = true;

  let narrow = false;
  let styleMoreOpen = false;
  let styledTypes: string[] = [];
  let boardBytes = 0;
  let nameCopied = false;
  let nameTimer: ReturnType<typeof setTimeout> | undefined;
  let pictureCopied = false;
  let pictureTimer: ReturnType<typeof setTimeout> | undefined;
  let canCopyPicture = false;
  let lockSettling = false;

  async function copyName() {
    if (!(await copyText(roomId))) return;
    nameCopied = true;
    clearTimeout(nameTimer);
    nameTimer = setTimeout(() => { nameCopied = false; }, BACK_MS);
  }

  async function copyPicture() {
    if (!editor?.selection.size) return;
    const png = editor.exportImage({ ids: new Set(editor.selection), background: true, scale: 2 }).then((blob) => blob ?? Promise.reject(new Error('empty')));
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      pictureCopied = true;
      clearTimeout(pictureTimer);
      pictureTimer = setTimeout(() => { pictureCopied = false; }, BACK_MS);
    } catch {
      showNotice(t(dict, 'whiteboard.copyPictureFailed'));
    }
  }

  /** The new board opens in its own tab, so this one and the words about the file stay until they are dismissed. */
  function moveBoard() {
    const fits = !!ydoc && liveBoard(ydoc).length <= BOARD_BACKUP_MAX_BYTES;
    exportBoard();
    if (!fits) return;
    fullNotice = false;
    showNotice(t(dict, 'whiteboard.movedBoard'), false);
    if (noticeTimer) clearTimeout(noticeTimer);
    if (!appMode) window.open('/whiteboard', '_blank', 'noopener');
  }

  let apple = false;
  $: ctrl = apple ? '⌘' : locale.startsWith('de') ? 'Strg+' : 'Ctrl+';

  function genId(): string {
    const arr = crypto.getRandomValues(new Uint8Array(8));
    return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
  }

  async function initRoom() {
    if (typeof window === 'undefined') return;
    const linked = takeRoomKeyFromHash();
    const run = entryRun;
    const forgotten = linked ? '' : await dropForgottenPassword('whiteboard', roomId);
    if (destroyed || run !== entryRun) return;
    const { password, share } = takeBoardPassword(sessionStorage, roomId, {
      given: forgotten && initialPassword === forgotten ? '' : initialPassword.trim(),
      appMode,
      locked: !appMode && isAppLocked(),
      linkKey: () => linked,
    });
    sharePassword = share;
    readyOpen = !!share;
    readyCopied = takeInviteCopied(sessionStorage, roomId) && readyOpen;
    if (password) {
      if (password === linked) void notePasswordFromLink('whiteboard', roomId, linked);
      passwordInput = password;
      await enterWithPassword(password);
    } else {
      needsPassword = true;
    }
  }

  let linkedPassword = '';

  // An invite pasted into a tab that already shows this board changes only the fragment and loads nothing.
  function onHashChange() {
    const linked = takeRoomKeyFromHash();
    if (!linked) return;
    if (!needsPassword) {
      if (linked.trim() === passwordInput.trim()) return;
      if (passwordConfirmed || boardHasContent()) {
        showNotice(t(dict, 'whiteboard.linkOtherPassword'));
        return;
      }
      leaveUnconfirmedBoard();
    }
    entryRun++;
    linkedPassword = linked.trim();
    passwordInput = linked;
    passwordError = '';
  }

  // Nothing vouches for the password this board was opened with, so it is asked for again.
  function leaveUnconfirmedBoard() {
    ws?.close();
    ws = null;
    resetMembership();
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    snapshot?.invalidate();
    snapshot = null;
    acceptedPassword = '';
    sharePassword = '';
    readyOpen = false;
    inviteOpen = false;
    connected = false;
    verified = false;
    verifying = true;
    roomFull = false;
    lockedOut = false;
    boardMissing = false;
    try { sessionStorage.removeItem(`wb-pw:${roomId}`); } catch {}
    needsPassword = true;
  }

  async function submitPassword() {
    passwordError = '';
    if (!passwordInput.trim()) {
      passwordError = t(dict, 'whiteboard.errorEnterPassword');
      await tick();
      doorField()?.focus();
      return;
    }
    boardMissing = false;
    typedAtDoor = true;
    const typed = passwordInput.trim();
    if (typed === linkedPassword) void notePasswordFromLink('whiteboard', roomId, typed);
    else vouchForPassword('whiteboard', roomId);
    await enterWithPassword(typed);
  }

  // The board name alone would mix groups that only share a name, so everything about who is who hangs on the channel.
  async function setupIdentity(channel: string, pwd: string): Promise<boolean> {
    const room = `whiteboard:${channel}`;
    if (boardKey && identityRoom === room) return true;
    const epoch = getWipeEpoch();
    const key = await loadRoomIdentity(room);
    if (destroyed || wipedSince(epoch)) return false;
    const chosen = takeChosenLabel(roomId);
    useLabel(loadLabel(room, pwd === sharePassword ? chosen : null));
    boardKey = key;
    identityRoom = room;
    myPk = key.publicKey;
    memberList = [];
    memberCodes = {};
    comparedKeys = new Set();
    differingKeys = new Set();
    trustTable = loadTrustTable(room);
    trust = new BoardTrust(trustTable, { pk: myPk, key: identity.key, name: identity.name }, (table) => { if (keepsRecords && !isWipeInProgress()) saveTrustTable(room, table); }, onTrustChange, labelName);
    myKeyCode = await keyCode(myPk);
    return true;
  }

  function labelName(key: string): string {
    if (key.startsWith('nick:')) return key.slice(5);
    return senderInfo({ alias: key.split('-').map(Number) }).name;
  }

  let entryRun = 0;
  let acceptedPassword = '';
  let reportedPassword = '';
  let passwordConfirmed = false;
  $: if (verified && passwordConfirmed && acceptedPassword && acceptedPassword !== reportedPassword) {
    reportedPassword = acceptedPassword;
    onPasswordAccepted?.(acceptedPassword);
  }

  async function enterWithPassword(pwd: string) {
    const run = ++entryRun;
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    snapshot?.invalidate();
    snapshot = null;
    try {
      const access = await deriveBoardAccess(pwd, roomId);
      if (run !== entryRun) return;
      if (channelId !== access.channel) heldPass = undefined;
      accessToken = access.token; channelId = access.channel;
      cryptoKey = access.key;
      const localKey = await boardLocalKey(access.key);
      if (run !== entryRun || !(await setupIdentity(access.channel, pwd))) return;
      // Left or wiped while the key was derived: nothing may be stored for this board any more.
      if (destroyed || run !== entryRun) return;
      canCreate = roomPasswordOk(pwd, roomId) || weakBoardAccepted(sessionStorage, roomId);
      boardMissing = false;
      needsPassword = false;
      acceptedPassword = pwd;
      try { if (keepsRecords) sessionStorage.setItem(`wb-pw:${roomId}`, pwd); } catch {}
      void noteKeptPassword('whiteboard', roomId);
      snapshot = keepsRecords ? new BoardSnapshot(localKey, access.channel) : null;
      setupYjs();
      await restoreLocalBoard();
      if (!destroyed && run === entryRun) connectWs();
    } catch {
      if (run !== entryRun) return;
      passwordError = t(dict, 'whiteboard.errorDeriveKey');
      needsPassword = true;
    }
  }

  function boardHasContent(): boolean {
    return !!(ydoc && (store.size || ychat?.length));
  }

  // What a snapshot keeps is the document, which may be empty while the editor still holds an unused picture.
  function docHasContent(): boolean {
    return !!(yrecords.size || ychat.length);
  }

  async function restoreLocalBoard() {
    const target = snapshot;
    if (!target || !ydoc) return;
    const update = await target.load();
    if (!update || target !== snapshot || destroyed) return;
    try {
      docLimit.apply(update, RESTORE_ORIGIN, Infinity);
      if (boardHasContent()) pendingFit = true;
    } catch {}
    target.follow(docHasContent());
  }

  let boardFull = false;
  // Deleted entries alone fill the board, so only a new one helps.
  let boardSpent = false;
  let fullNotice = false;
  // Someone holds a board that is too large to be sent here.
  let boardUnsent = false;
  let joiningUntil = 0;
  const refetch = new BoardRefetch();
  let refetchTimer: ReturnType<typeof setTimeout> | undefined;
  // The timer waits only until the board can be measured, not for a fetch.
  let refetchLooking = false;

  function boardFullText(spent = boardSpent): string {
    return t(dict, spent ? 'whiteboard.boardSpent' : 'whiteboard.boardFull').replace('{size}', megabytes(BOARD_DOC_MAX_BYTES));
  }

  $: shownNotice = notice ?? (fullNotice ? { text: boardUnsent && !boardSpent ? t(dict, 'whiteboard.boardUnsent') : boardFullText(boardSpent), error: true, move: boardSpent } : null);
  $: if (shownNotice) menuOpen = styleOpen = false;

  function markFull(): boolean {
    if (boardFull && (boardSpent || entryCount)) return false;
    boardFull = true;
    boardSpent = docLimit.spent;
    if (boardSpent) fullNotice = true;
    return true;
  }

  function noteBoardFull() {
    if (markFull() && !boardSpent) showNotice(boardFullText());
  }

  function megabytes(bytes: number): string {
    return String(Math.floor(bytes / 1024 / 1024));
  }

  /** An empty update stands for a board that is too large to be sent. */
  function applyRemote(update: Uint8Array, whole = false) {
    if (!update.length) {
      if (!boardUnsent) boardUnsent = fullNotice = true;
      return;
    }
    // What the others drew on a full board lies past the limit, and a newcomer still has to get it.
    if (docLimit.apply(update, 'remote', whole && Date.now() < joiningUntil ? BOARD_JOIN_MAX_BYTES : BOARD_DOC_MAX_BYTES, whole)) {
      if (whole && docLimit.size > BOARD_DOC_MAX_BYTES && docLimit.settle() && docLimit.size > BOARD_DOC_MAX_BYTES) noteBoardFull();
      return;
    }
    if (docLimit.refused) {
      if (!refetch.pending) fullNotice = true;
      markFull();
    }
    refetch.miss(docLimit.refused, docLimit.refusedLeast);
    scheduleRefetch();
  }

  function scheduleRefetch() {
    if (refetchTimer && !refetchLooking) return;
    const due = refetch.due(docLimit);
    if (refetchTimer && due === null && docLimit.settlesIn) return;
    clearTimeout(refetchTimer);
    refetchTimer = undefined;
    // While the board cannot be measured, it is looked at again later instead of being fetched.
    const wait = due ?? (refetch.pending ? docLimit.settlesIn : 0);
    if (!wait) return;
    refetchLooking = due === null;
    refetchTimer = setTimeout(() => {
      refetchTimer = undefined;
      if (due === null || assembler.pending || refetch.due(docLimit) === null) return scheduleRefetch();
      refetch.start();
      fullNotice = boardUnsent = false;
      // The deletions that made the room are sent first, and a board on its way to someone is not cut off.
      void Promise.all([docQueue, boardQueue]).then(() => { if (!destroyed && !needsPassword && !roomFull && !lockedOut) ws?.reconnect(); }).catch(() => {});
    }, wait);
  }

  function noteBoardSize(bytes: number) {
    if (bytes < BOARD_DOC_MAX_BYTES * 0.9) boardFull = boardSpent = false;
    else if (bytes > BOARD_DOC_MAX_BYTES || (boardFull && !entryCount)) noteBoardFull();
    scheduleRefetch();
  }

  let persistingLocal = false;
  let persistAgain = false;

  function scheduleLocalPersist() {
    if (destroyed || !snapshot || !ydoc) return;
    if (snapshot.follow(docHasContent()) && docLimit.settle()) noteBoardSize(docLimit.size);
    if (persistingLocal) {
      persistAgain = true;
      return;
    }
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => { void persistLocalBoard(); }, LOCAL_PERSIST_MS);
  }

  /** Snapshot bytes for IDB, null for a board that never held anything. An emptied one is kept: it can still tell an older copy what was deleted. */
  function captureLocalUpdate(): Uint8Array | null {
    if (!snapshot || !ydoc) return null;
    flushToDoc(true);
    if (!docUsed()) return null;
    return docLimit.encode();
  }

  async function persistLocalBoard() {
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    const target = snapshot;
    if (destroyed || !target) return;
    if (persistingLocal) {
      persistAgain = true;
      return;
    }
    const update = captureLocalUpdate();
    if (!update) return;
    persistingLocal = true;
    persistAgain = false;
    try {
      await target.save(update);
      noteBoardSize(update.length);
    } catch {
    } finally {
      persistingLocal = false;
      if (persistAgain) {
        persistAgain = false;
        scheduleLocalPersist();
      }
    }
  }

  /** Sync encode before teardown so leave/Back cannot race ydoc.destroy() or wipe IDB. */
  function flushLocalBoardOnLeave() {
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    snapshot?.invalidate();
    try {
      const update = captureLocalUpdate();
      if (update) void snapshot?.save(update).catch(() => {});
    } catch {}
  }

  const sentLog: { at: number; bytes: number }[] = [];

  function rateUsage() {
    const cutoff = Date.now() - RATE_WINDOW_MS;
    while (sentLog.length && sentLog[0].at < cutoff) sentLog.shift();
    let bytes = 0;
    for (const s of sentLog) bytes += s.bytes;
    return { count: sentLog.length, bytes };
  }

  function socketSend(message: string, essential = false): boolean {
    if (!ws || ws.readyState !== 1) return false;
    if (!essential) {
      const use = rateUsage();
      if (use.count + 1 > RATE_MAX_MESSAGES * RATE_OPTIONAL_SHARE || use.bytes + message.length > RATE_MAX_BYTES * RATE_OPTIONAL_SHARE) return false;
    }
    sentLog.push({ at: Date.now(), bytes: message.length });
    try { ws.send(message); return true; } catch { return false; }
  }

  const dirty = new Set<string>();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  function scheduleFlush(delay = DOC_FLUSH_MS) {
    if (!flushTimer) flushTimer = setTimeout(flushToDoc, delay);
  }

  function flushToDoc(force = false) {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    if (!dirty.size || !ydoc) return;
    const use = rateUsage();
    if (!force && (use.count + 8 > RATE_MAX_MESSAGES || use.bytes + RATE_DOC_HEADROOM > RATE_MAX_BYTES)) {
      scheduleFlush(500);
      return;
    }
    const refused = new Set<string>();
    ydoc.transact(() => {
      for (const id of dirty) {
        const rec = store.get(id);
        if (rec && rec.typeName === 'shape') {
          if (rec.type === 'image' && !shareAsset(rec.props.assetId, refused)) continue;
          yrecords.set(id, rec);
        } else if (!rec) {
          const old = yrecords.get(id);
          if (old) {
            yrecords.delete(id);
            if (old.type === 'image') releaseAsset(old.props?.assetId);
          } else if (yassets.has(id)) {
            yassets.delete(id);
          }
        }
      }
    }, LOCAL_ORIGIN);
    dirty.clear();
    if (refused.size) dropRefusedImages(refused);
  }

  function boardAssetBytes(): number {
    let total = 0;
    for (const a of yassets.values()) total += assetBytes(a.data);
    return total;
  }

  function toAssetRecord(id: string, a: BoardAsset): AssetRecord {
    return { id, typeName: 'asset', src: `data:${a.mime};base64,${a.data}`, w: a.width, h: a.height };
  }

  function fromAssetRecord(rec: AssetRecord): BoardAsset | null {
    const match = /^data:(image\/[a-z]+);base64,(.+)$/.exec(rec.src);
    return match ? { mime: match[1], width: rec.w, height: rec.h, data: match[2] } : null;
  }

  function shareAsset(assetId: unknown, refused: Set<string>): boolean {
    if (typeof assetId !== 'string' || refused.has(assetId)) return false;
    if (yassets.has(assetId)) return true;
    const rec = store.asset(assetId);
    if (!rec) return true;
    const asset = fromAssetRecord(rec);
    if (!asset || !admittedAsset(asset, assetId) || boardAssetBytes() + assetBytes(asset.data) > BOARD_ASSET_BYTES) {
      refused.add(assetId);
      return false;
    }
    yassets.set(assetId, asset);
    return true;
  }

  function releaseAsset(assetId: unknown) {
    if (typeof assetId !== 'string' || !yassets.has(assetId)) return;
    for (const r of yrecords.values()) if (r.type === 'image' && r.props?.assetId === assetId) return;
    yassets.delete(assetId);
  }

  function boardFullNotice() {
    showNotice(t(dict, 'whiteboard.imageBoardFull').replace('{size}', String(BOARD_ASSET_BYTES / 1024 / 1024)));
  }

  function dropRefusedImages(refused: Set<string>) {
    const ids = store.shapes().filter((s) => s.type === 'image' && refused.has(s.props.assetId)).map((s) => s.id);
    store.remove([...ids, ...refused], 'remote');
    boardFullNotice();
  }

  async function insertImages(blobs: Blob[], at?: { x: number; y: number }) {
    const images = blobs.filter((b) => b.type.startsWith('image/'));
    if (!editor || !ydoc || !images.length) return;
    const placed: string[] = [];
    for (const blob of images) {
      let asset: BoardAsset;
      try {
        asset = await encodeBoardImage(blob);
      } catch {
        showNotice(t(dict, 'whiteboard.imageUnreadable'));
        continue;
      }
      if (!editor) return;
      if (boardAssetBytes() + assetBytes(asset.data) > BOARD_ASSET_BYTES) {
        boardFullNotice();
        break;
      }
      const vp = editor.viewportPageBounds();
      const scale = Math.min(1, (vp.w * 0.6) / asset.width, (vp.h * 0.6) / asset.height);
      const w = Math.max(8, asset.width * scale);
      const h = Math.max(8, asset.height * scale);
      const cx = at ? at.x : vp.x + vp.w / 2;
      const cy = at ? at.y : vp.y + vp.h / 2;
      const stamp = genId();
      const assetId = `asset:${stamp}`;
      const shapeId = `shape:${stamp}`;
      store.transact(() => {
        store.put(toAssetRecord(assetId, asset));
        store.put({ id: shapeId, typeName: 'shape', type: 'image', x: cx - w / 2, y: cy - h / 2, rot: 0, z: store.maxZ() + 1, props: { w, h, assetId } });
      });
      flushToDoc(true);
      if (store.get(shapeId)) placed.push(shapeId);
      if (at) at = { x: at.x + 24, y: at.y + 24 };
    }
    if (placed.length && editor) {
      editor.setTool('select');
      editor.setSelection(placed);
    }
  }

  function chooseImage() {
    imageInput?.click();
  }

  function onImagePicked() {
    const files = imageInput?.files ? [...imageInput.files] : [];
    if (imageInput) imageInput.value = '';
    void insertImages(files);
  }

  function setupYjs() {
    boardFull = false;
    boardSpent = false;
    fullNotice = false;
    boardUnsent = false;
    refetch.forget();
    openDoc();
    stopStoreListener?.();
    stopStoreListener = store.listen((diff: Diff) => {
      for (const id of Object.keys(diff.added)) dirty.add(id);
      for (const id of Object.keys(diff.updated)) dirty.add(id);
      for (const id of Object.keys(diff.removed)) dirty.add(id);
      scheduleFlush();
    }, { source: 'user' });
  }

  function openDoc() {
    ydoc?.destroy();
    ydoc = new Y.Doc();
    yrecords = ydoc.getMap('records');
    yassets = ydoc.getMap('assets');
    ychat = ydoc.getArray('chat');
    docLimit = new BoardDocLimit(ydoc);
    guardBoardDoc(ydoc, { local: LOCAL_ORIGIN, prune: PRUNE_ORIGIN });
    ychat.observe((_event, tr) => {
      void refreshSavedChat(tr.origin !== LOCAL_ORIGIN && tr.origin !== RESTORE_ORIGIN && tr.origin !== PRUNE_ORIGIN);
    });

    const countEntries = () => { entryCount = yrecords.size + yassets.size; };
    yrecords.observe(countEntries);
    yassets.observe(countEntries);
    countEntries();

    yrecords.observe((event, tr) => {
      if (tr.origin === LOCAL_ORIGIN) return;
      const wasEmpty = store.shapes().length === 0;
      const diff: Diff = { added: {}, removed: {}, updated: {} };
      event.changes.keys.forEach((change, key) => {
        if (change.action === 'delete') {
          const cur = store.get(key);
          if (cur?.typeName === 'shape') diff.removed[key] = cur;
          return;
        }
        const rec = yrecords.get(key);
        if (admittedShape(rec, key)) diff.added[key] = rec;
      });
      store.applyDiff(diff, 'remote');
      if (wasEmpty && Object.keys(diff.added).length) {
        if (editor) editor.fitContent({ animate: 200 });
        else pendingFit = true;
      }
    });

    yassets.observe((event, tr) => {
      if (tr.origin === LOCAL_ORIGIN) return;
      const diff: Diff = { added: {}, removed: {}, updated: {} };
      event.changes.keys.forEach((change, key) => {
        if (change.action === 'delete') {
          const cur = store.asset(key);
          if (cur && !store.shapes().some((s) => s.type === 'image' && s.props.assetId === key)) diff.removed[key] = cur;
          return;
        }
        const asset = yassets.get(key);
        if (!store.asset(key) && admittedAsset(asset, key)) diff.added[key] = toAssetRecord(key, asset);
      });
      store.applyDiff(diff, 'remote');
    });

    ydoc.on('update', (update: Uint8Array, origin: any) => {
      if (origin !== 'remote' && origin !== RESTORE_ORIGIN && origin !== PRUNE_ORIGIN) queueDocUpdate(update);
      if (origin !== RESTORE_ORIGIN) scheduleLocalPersist();
    });
  }

  // Edits have a queue of their own, so that a stroke never waits until a whole board has been sent.
  let docQueue: Promise<void> = Promise.resolve();
  let boardQueue: Promise<void> = Promise.resolve();
  let assembler = new DocPartAssembler();
  let syncProgress: { received: number; total: number } | null = null;
  let peers = new PeerSession();
  let inbound: Promise<void> = Promise.resolve();
  const cursorBacklog = new LatestFrames();
  const boardSync = new BoardSyncQueue(
    queueBoardTransfer,
    async (to) => {
      if (!ws || !verified || !ydoc) return;
      flushToDoc();
      await sendDocUpdate(docLimit.encode(), { to: to || undefined, whole: true });
    },
  );

  function queueBoardTransfer(task: () => Promise<void>) {
    boardQueue = boardQueue.then(task).catch(() => {});
  }

  let offer: BoardOffer | null = null;
  let offerTimer: ReturnType<typeof setTimeout> | undefined;

  function dropOffer() {
    clearTimeout(offerTimer);
    offerTimer = undefined;
    offer = null;
  }

  /**
   * What was restored from this device, the others may never have received. When the time for answers is over, they get what those
   * who answered lack, or the whole board unless everyone present has answered. Nothing a member sends moves that moment or repeats it.
   */
  function settleOffer() {
    const answers = offer;
    dropOffer();
    if (!answers || serverPresence <= 1) return;
    if (answers.count < serverPresence - 1) {
      boardSync.request('');
      return;
    }
    const update = answers.missing(ydoc);
    if (update) queueBoardTransfer(() => sendDocUpdate(update, {}));
  }

  // Everything known about the others belongs to one relay connection.
  function resetMembership() {
    peers = new PeerSession();
    dropOffer();
    boardSync.clear();
    assembler = new DocPartAssembler();
    syncProgress = null;
    myConnId = '';
    onlineUsers = [];
    cursors = [];
    remoteScribbles.clear();
    pushRemoteScribbles();
  }

  function queueDocUpdate(update: Uint8Array) {
    docQueue = docQueue.then(() => sendDocUpdate(update, { live: true })).catch(() => {});
  }

  // Passed by the budget but not sent yet.
  let reservedBytes = 0;
  let transferSentAt = [-Infinity, -Infinity];

  // A board transfer leaves room for edits and spreads its parts, so a stroke drawn meanwhile waits a few seconds at most.
  async function waitForBudget(bytes: number, live: boolean) {
    for (;;) {
      const use = rateUsage();
      const now = Date.now();
      const large = !live && bytes > RATE_DOC_HEADROOM;
      const spread = !large || now - transferSentAt[0] >= RATE_WINDOW_MS || now - transferSentAt[1] >= RATE_WINDOW_MS / 3;
      const [messages, spare] = live ? [1, 0] : [9, RATE_DOC_HEADROOM];
      if (!ws || (spread && use.count + messages <= RATE_MAX_MESSAGES && use.bytes + reservedBytes + bytes + spare <= RATE_MAX_BYTES)) {
        reservedBytes += bytes;
        if (large) transferSentAt = [transferSentAt[1], now];
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }

  function seal(kind: WhiteboardKind, body: Record<string, unknown>): Promise<string> | null {
    return cryptoKey && boardKey ? sealEnvelope(cryptoKey, boardKey, kind, body, channelId) : null;
  }

  // Parts are stamped only once the rate budget allows sending them, so a long sync never goes out with a stale stamp.
  async function sendDocEnvelope(kind: 'doc' | 'doc-part', bytes: Uint8Array, { to, whole = false, live = false }: DocSend) {
    const size = Math.ceil(bytes.length * 16 / 9) + 1024;
    await waitForBudget(size, live);
    try {
      const payload = await seal(kind, { data: bytesToB64(bytes), ...(whole ? { board: true } : {}) });
      if (!payload) return;
      const id = genId();
      const message = JSON.stringify(to
        ? { type: 'envelope-to', to, kind, payload, id }
        : { type: 'envelope', kind, payload, id });
      socketSend(message, true);
    } finally {
      reservedBytes -= size;
    }
  }

  function docParts(update: Uint8Array): Uint8Array[] | null {
    return update.length <= DOC_PART_BYTES ? [update] : splitDocUpdate(update);
  }

  type DocSend = { to?: string; whole?: boolean; live?: boolean };

  async function sendDocUpdate(update: Uint8Array, options: DocSend) {
    if (!cryptoKey || !ws || !verified) return;
    const session = peers;
    const parts = docParts(update);
    if (!parts) {
      noteBoardFull();
      await sendDocEnvelope('doc', new Uint8Array(), options);
      return;
    }
    const kind = parts.length === 1 ? 'doc' : 'doc-part';
    for (const part of parts) {
      // Nobody can put together parts that came over two connections, and a reconnect sends the whole board anyway.
      if (session !== peers || (options.to && peers.left(options.to))) return;
      await sendDocEnvelope(kind, part, options);
    }
  }

  function roomLink(): string {
    if (typeof window === 'undefined') return '';
    return location.href.split('#')[0];
  }

  $: invitePassword = sharePassword || (verified ? passwordInput.trim() : '');

  function openInvite(qr = false) {
    inviteQr = qr;
    inviteOpen = true;
    readyOpen = false;
    styleOpen = false;
    menuOpen = false;
  }
  requestInvite = () => openInvite();

  async function copyInvite() {
    if (!(await copyText(inviteText(dict, 'board', withRoomKey(roomLink(), sharePassword))))) {
      openInvite();
      return;
    }
    readyCopied = true;
    clearTimeout(readyTimer);
    readyTimer = setTimeout(() => { readyOpen = false; }, 1500);
  }

  // An emptied board still knows what was deleted, and whoever missed that has to hear about it.
  function docUsed(): boolean {
    return !!ydoc?.store.clients.size;
  }

  function scheduleSyncAnswer(newcomer: string) {
    // Someone who joins while the offer is open gets the board together with everyone else. Alone, they could build on what the others never receive.
    if (offer) return;
    const delay = syncAnswerDelay(myConnId, newcomer, onlineUsers.map(u => u.id), docUsed());
    if (delay !== null) boardSync.request(newcomer, delay);
  }

  function enterBoard() {
    if (!verified && serverPresence > 1 && docUsed()) {
      offer = new BoardOffer();
      offerTimer = setTimeout(settleOffer, ANSWERS_MS);
    }
    verified = true;
    verifying = false;
  }

  let heartbeatInterval: ReturnType<typeof setInterval> | undefined;

  function connectWs() {
    verifying = true;
    ws = new PartySocket({
      host: partyHost || window.location.host,
      room: channelId,
      party: 'whiteboard',
      minReconnectionDelay: 500,
      maxReconnectionDelay: 8000,
      reconnectionDelayGrowFactor: 1.4,
      connectionTimeout: 8000,
      maxRetries: Infinity,
    });

    ws.addEventListener('open', async () => {
      resetMembership();
      joiningUntil = Date.now() + JOIN_SYNC_MS;
      connected = true;
      const rejoin = verified;
      socketSend(JSON.stringify({ type: 'join', token: accessToken, pass: roomPass() }), true);
      const verifyPayload = await seal('verify', me);
      if (verifyPayload) socketSend(JSON.stringify({ type: 'envelope', kind: 'verify', payload: verifyPayload, id: 'verify-' + genId() }), true);
      if (rejoin && docUsed()) boardSync.request('');
    });

    ws.addEventListener('close', (event) => {
      if (event.code === 4008 && event.reason === 'ROOM_FULL') {
        roomFull = true;
        verifying = false;
        try { ws?.close(); } catch {}
      }
      if (event.code === 4001) {
        dropRoomPass();
        lockedOut = true;
        verifying = false;
        try { ws?.close(); } catch {}
      }
      connected = false;
    });

    ws.addEventListener('error', () => {});

    // Frames are handled one at a time, so a departure cannot overtake what that peer sent before it.
    // A cursor frame still waiting behind a newer one from the same peer is skipped, so signature checks cannot fall behind.
    ws.addEventListener('message', (event) => {
      const session = peers;
      let data: any;
      try { data = JSON.parse(event.data); } catch { return; }
      const cursorFrom = data?.type === 'envelope' && data.kind === 'cursor' && typeof data.from === 'string' ? data.from : '';
      if (cursorFrom) cursorBacklog.queue(cursorFrom, data);
      inbound = inbound.then(() => (cursorFrom && !cursorBacklog.take(cursorFrom, data) ? undefined : handleServerMessage(data, session))).catch(() => {});
    });

    if (heartbeatInterval) clearInterval(heartbeatInterval);
    heartbeatInterval = setInterval(() => {
      if (pageHidden) return;
      socketSend('{"type":"ping"}');
    }, HEARTBEAT_INTERVAL_MS);
  }

  async function handleServerMessage(data: any, session: PeerSession) {
    if (destroyed || !data || typeof data !== 'object') return;
    // After a reconnect, an earlier connection's frames may still carry board content but say nothing about presence.
    if (data.type !== 'envelope' && session !== peers) return;

    if (data.type === 'init') {
      myConnId = data.connId || '';
      serverPresence = data.presence;
      roomLocked = !!data.locked;
      lockedOut = false;
      if (!roomLocked) dropRoomPass();
      if (verifying && serverPresence <= 1) {
        if (!canCreate && !boardHasContent()) {
          verifying = false;
          boardMissing = true;
          needsPassword = true;
          ws?.close();
          return;
        }
        if (sharePassword || boardHasContent()) passwordConfirmed = true;
        enterBoard();
      } else if (verifying && serverPresence > 1) {
        setTimeout(() => {
          if (verifying && !verified) enterBoard();
        }, 4000);
      }
      return;
    }
    if (data.type === 'presence') { serverPresence = data.count; return; }
    if (data.type === 'locked') { roomLocked = true; settled('lock'); readyOpen = false; keepRoomPass(data.pass); return; }
    if (data.type === 'unlocked') { roomLocked = false; settled('unlock'); dropRoomPass(); return; }
    if (data.type === 'peer-leave') {
      session.leave(data.id);
      offer?.forget(data.id);
      boardSync.cancel(data.id);
      onlineUsers = onlineUsers.filter(u => u.id !== data.id);
      cursors = cursors.filter(c => c.id !== data.id);
      assembler.drop(data.id);
      if (remoteScribbles.delete(data.id)) pushRemoteScribbles();
      return;
    }
    if (data.type !== 'envelope') return;
    if (!cryptoKey || !trust) return;
    if (typeof data.payload !== 'string' || data.payload.length > 720000 || typeof data.from !== 'string' || !data.from) return;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data.payload));
    if (!replay.accept(Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join(''))) return;

    const opened = await openEnvelope(cryptoKey, data.payload, data.kind, channelId);
    if (!opened || !freshEnvelope(replay, data.kind, opened.body) || !connectionKeys.bind(data.from, opened.signer)) return;
    const { body, signer } = opened;
    const from: string = data.from;
    passwordConfirmed = true;
    if (verifying) enterBoard();
    const present = () => session === peers && !session.left(from);

    try {
      if (data.kind === 'cursor') {
        if (!present()) return;
        const who = senderInfo(body);
        const warn = !trust.note(signer, who.key, who.name, who.alias);
        if (Number.isFinite(body.x) && Number.isFinite(body.y)) upsertCursor(from, body.x as number, body.y as number, who, signer, warn);
        if ('laser' in body) {
          remoteScribbles.set(from, { list: sanitizeScribbles(body.laser), at: Date.now() });
          pushRemoteScribbles();
        }
        return;
      }

      if (data.kind === 'doc') {
        const update = b64ToBytes(body.data as string);
        applyRemote(update, body.board === true);
        if (body.board && present()) offer?.hear(from, update);
        return;
      }

      if (data.kind === 'chat') {
        const item = body.item;
        if (!validBoardChatItem(item) || !item.ttl || item._pk !== signer) return;
        if (await verifyBoardItem(item, channelId) !== signer) return;
        const entry = burningEntry(item);
        if (!entry || chatBurning.some((m) => m.id === entry.id)) return;
        chatBurning = [...chatBurning, { ...toChatView(item, signer), ...entry }].slice(-BOARD_CHAT_KEEP);
        noteIncomingChat(1);
        return;
      }

      if (data.kind === 'doc-part') {
        const result = assembler.accept(from, b64ToBytes(body.data as string));
        if (!result) return;
        syncProgress = result.update ? null : { received: result.received, total: result.total };
        if (result.update) applyRemote(result.update, body.board === true);
        if (result.update && body.board && present()) offer?.hear(from, result.update);
        return;
      }

      if (data.kind === 'verify') {
        if (session !== peers || !session.greet(from)) return;
        const who = senderInfo(body);
        addOnlineUser(from, who, signer, !trust.note(signer, who.key, who.name, who.alias), true);
        if (verified && ws) {
          const ack = await seal('verify-ack', me);
          if (!present()) return;
          if (ack) socketSend(JSON.stringify({ type: 'envelope', kind: 'verify-ack', payload: ack, id: 'vack-' + genId() }), true);
          scheduleSyncAnswer(from);
        }
        return;
      }

      if (data.kind === 'verify-ack') {
        if (!present()) return;
        const who = senderInfo(body);
        addOnlineUser(from, who, signer, !trust.note(signer, who.key, who.name, who.alias));
        return;
      }
    } catch {}
  }

  type Who = { name: string; color: string; alias?: Alias; key: string };

  let arrived: { pk: string; name: string; warn: boolean } | null = null;
  let arrivedTimer: ReturnType<typeof setTimeout> | undefined;

  function arriving(node: HTMLElement, pk: string) {
    if (arrived?.pk === pk) hop(node, 0).update(1);
  }

  /** `knocked`: this member has just come, the others answered because this browser did. */
  function addOnlineUser(id: string, who: Who, pk: string, warn: boolean, knocked = false) {
    if (knocked && !onlineUsers.some((u) => u.pk === pk)) {
      arrived = { pk, name: who.name, warn };
      clearTimeout(arrivedTimer);
      arrivedTimer = setTimeout(() => { arrived = null; }, warn ? ARRIVED_WARN_MS : ARRIVED_MS);
    }
    const user = { id, name: who.name, color: who.color, alias: who.alias, pk, warn };
    onlineUsers = [...onlineUsers.filter(u => u.id !== id && u.pk !== pk), user];
  }

  function upsertCursor(id: string, x: number, y: number, who: Who, pk: string, warn: boolean) {
    const next: Cursor = { id, x, y, name: who.name, color: who.color, alias: who.alias, pk, warn, lastSeen: Date.now() };
    const idx = cursors.findIndex(c => c.id === id);
    if (idx >= 0) {
      cursors[idx] = next;
      cursors = cursors;
    } else {
      cursors = [...cursors, next];
    }
  }

  function onTrustChange() {
    if (!trust) return;
    memberList = [...trust.members.values()];
    for (const m of memberList) {
      if (memberCodes[m.pk]) continue;
      memberCodes[m.pk] = { code: '', safety: '' };
      void Promise.all([keyCode(m.pk), safetyNumber(myPk, m.pk)]).then(([code, safety]) => {
        memberCodes = { ...memberCodes, [m.pk]: { code, safety } };
      });
    }
  }

  function trustMember(pk: string) {
    if (!trust?.accept(pk)) return;
    const clear = <T extends { pk: string; warn: boolean }>(list: T[]) => list.map((x) => x.pk === pk ? { ...x, warn: false } : x);
    chatSaved = clear(chatSaved);
    chatBurning = clear(chatBurning);
    cursors = clear(cursors);
    onlineUsers = clear(onlineUsers);
  }

  $: keyWarnings = memberList.filter((m) => !m.trusted).length;

  // Kept for as long as the page is open. They only mark what somebody compared; whose key is accepted is up to `trust`.
  let comparedKeys = new Set<string>();
  let differingKeys = new Set<string>();
  let comparePk = '';
  $: keyAlarm = differingKeys.size ? 'danger' : keyWarnings ? 'warn' : '';

  function mark(keys: Set<string>, pk: string, on: boolean): Set<string> {
    const next = new Set(keys);
    if (on) next.add(pk);
    else next.delete(pk);
    return next;
  }

  function openPeople(pk = '') {
    const here = onlineUsers.map((u) => u.pk);
    const pending = memberList.filter((m) => !m.trusted).sort((a, b) => Number(here.includes(b.pk)) - Number(here.includes(a.pk)))[0]?.pk;
    comparePk = pk || pending || (here.length === 1 && !comparedKeys.has(here[0]) ? here[0] : '');
    styleOpen = false;
    menuOpen = false;
    peopleOpen = true;
  }

  function pushRemoteScribbles() {
    if (!editor) return;
    const cutoff = Date.now() - 2500;
    const all: ScribbleStroke[] = [];
    for (const [id, entry] of remoteScribbles) {
      if (entry.at < cutoff) remoteScribbles.delete(id);
      else all.push(...entry.list);
    }
    editor.setRemoteScribbles(all);
  }

  function settled(kind: 'lock' | 'unlock') {
    haptic(kind === 'lock' ? 'medium' : 'light');
    if (kind === 'lock') {
      pulse(rootEl);
      lockSettling = true;
    }
    if (!gate) showNotice(t(dict, kind === 'lock' ? 'whiteboard.lock.on' : 'whiteboard.lock.off'), false);
  }

  function toggleLock() {
    socketSend(JSON.stringify({ type: roomLocked ? 'unlock' : 'lock' }), true);
  }

  function peersPresent() {
    return verified && !!cryptoKey && connected && serverPresence > 1 && !pageHidden;
  }

  // Signing takes a few milliseconds with ML-DSA, so a cursor update waits for the previous one instead of piling up.
  let cursorSending = false;
  let laserBehind = false;

  async function sendCursor(x: number, y: number, laser?: ScribbleStroke[]) {
    if (!ws) return;
    if (cursorSending) {
      if (laser) laserBehind = true;
      return;
    }
    cursorSending = true;
    try {
      const body: Record<string, unknown> = { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, ...me };
      if (laser) body.laser = laser;
      const payload = await seal('cursor', body);
      if (!payload || !socketSend(JSON.stringify({ type: 'envelope', kind: 'cursor', payload, id: 'c-' + genId() }))) return;
      lastCursorSent = Date.now();
      lastCursorX = x;
      lastCursorY = y;
    } catch {} finally {
      cursorSending = false;
      if (laserBehind) {
        laserBehind = false;
        onScribbles();
      }
    }
  }

  function onBoardPointerMove(e: PointerEvent) {
    if (!editor) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const p = editor.screenToPage(e.clientX - r.left, e.clientY - r.top);
    lastPointer = p;
    if (!peersPresent() || editor.tool === 'laser') return;
    if (Date.now() - lastCursorSent < CURSOR_SYNC_INTERVAL_MS) return;
    if (Math.hypot(p.x - lastCursorX, p.y - lastCursorY) * editor.camera.z < CURSOR_MIN_MOVE) return;
    sendCursor(p.x, p.y);
  }

  function onScribbles() {
    if (!editor || !peersPresent() || laserTimer) return;
    const wait = Math.max(0, CURSOR_SYNC_INTERVAL_MS - (Date.now() - lastCursorSent));
    laserTimer = setTimeout(() => {
      laserTimer = null;
      if (!editor) return;
      const p = lastPointer ?? { x: lastCursorX, y: lastCursorY };
      sendCursor(p.x, p.y, sanitizeScribbles(editor.getScribbles()));
    }, wait);
  }

  function isDarkTheme() {
    return document.documentElement.classList.contains('dark');
  }

  function cssColor(value: string): string {
    const probe = document.createElement('span');
    probe.style.cssText = `position: fixed; visibility: hidden; pointer-events: none; color: ${value}`;
    document.body.appendChild(probe);
    const resolved = getComputedStyle(probe).color;
    probe.remove();
    return resolved;
  }

  function syncBoardTheme() {
    themeId = isDarkTheme() ? 'dark' : 'light';
    const theme = THEMES[themeId];
    const ink = (share: number) => cssColor(`color-mix(in srgb, var(--text) ${share}%, transparent)`);
    theme.background = cssColor(appMode ? 'var(--app-bg, var(--bg))' : 'var(--bg)');
    theme.grid.dot = { minor: ink(18), major: ink(32) };
    theme.grid.line = { minor: ink(7), major: ink(14) };
  }

  function stageHeight(node: HTMLElement) {
    const ro = new ResizeObserver(() => {
      node.style.setProperty('--wb-stage-h', `${node.clientHeight}px`);
      narrow = node.clientWidth < NARROW_PX;
    });
    ro.observe(node);
    return { destroy: () => ro.disconnect() };
  }

  function syncUi() {
    if (!editor) return;
    tool = editor.tool;
    geoKind = editor.geoKind;
    styles = editor.currentStyles();
    selectionSize = editor.selection.size;
    styledTypes = selectionSize ? [...editor.selection].map((id) => store.get(id)?.type ?? '') : [tool];
    canUndo = store.canUndo;
    canRedo = store.canRedo;
    gridOn = editor.grid !== 'none';
    zoom = editor.camera.z;
  }

  function onBoardKeydown(e: KeyboardEvent) {
    if (!editor || editor.editing || e.defaultPrevented) return;
    const meta = e.ctrlKey || e.metaKey;
    if (meta && e.key.toLowerCase() === 'y') { e.preventDefault(); store.redo(); return; }
    if (meta || e.altKey) return;
    if (!editor.selection.size && e.key.startsWith('Arrow')) {
      e.preventDefault();
      const d = e.shiftKey ? 240 : 60;
      editor.pan(e.key === 'ArrowLeft' ? d : e.key === 'ArrowRight' ? -d : 0, e.key === 'ArrowUp' ? d : e.key === 'ArrowDown' ? -d : 0);
      return;
    }
    if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomBy(1.25); }
    else if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomBy(0.8); }
  }

  function blockFileDrop(e: DragEvent) {
    if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
  }

  function onBoardWheel(e: WheelEvent) {
    if (!editor || !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    e.stopPropagation();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1;
    const delta = Math.max(-50, Math.min(50, e.deltaY * unit));
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    editor.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-delta * 0.005));
  }

  function blockMiddleClick(e: MouseEvent) {
    if (e.button === 1) e.preventDefault();
  }

  function board(node: HTMLDivElement) {
    syncBoardTheme();
    const ed = new Editor({ container: node, store, theme: themeId, grid: 'dots' });
    node.dataset.qdTheme = themeId;
    ed.importImageBlobs = insertImages;
    ed.pickImage = chooseImage;
    ed.setTool(tool);
    editor = ed;
    const offs = [
      ed.on('tool', syncUi),
      ed.on('styles', syncUi),
      ed.on('selection', syncUi),
      ed.on('history', syncUi),
      ed.on('grid', syncUi),
      ed.on('change', () => { shapeCount = store.shapes().length; syncUi(); }),
      ed.on('camera', () => { zoom = ed.camera.z; camTick++; }),
      ed.on('scribbles', onScribbles),
    ];
    node.addEventListener('pointermove', onBoardPointerMove);
    node.addEventListener('keydown', onBoardKeydown);
    node.addEventListener('drop', blockFileDrop);
    node.addEventListener('wheel', onBoardWheel, { capture: true, passive: false });
    node.addEventListener('mousedown', blockMiddleClick);
    node.addEventListener('auxclick', blockMiddleClick);
    shapeCount = store.shapes().length;
    syncUi();
    if (pendingFit || store.size) { pendingFit = false; ed.fitContent(); }
    return {
      destroy() {
        offs.forEach(off => off());
        node.removeEventListener('pointermove', onBoardPointerMove);
        node.removeEventListener('keydown', onBoardKeydown);
        node.removeEventListener('drop', blockFileDrop);
        node.removeEventListener('wheel', onBoardWheel, { capture: true });
        node.removeEventListener('mousedown', blockMiddleClick);
        node.removeEventListener('auxclick', blockMiddleClick);
        ed.destroy();
        if (editor === ed) editor = null;
      },
    };
  }

  function pickTool(id: ToolId) {
    editor?.setTool(id);
    styleOpen = false;
  }

  function pickGeo(kind: GeoId) {
    if (!editor) return;
    editor.setGeoKind(kind);
    editor.setTool('geo');
  }

  function setStyle<K extends keyof Styles>(key: K, value: Styles[K]) {
    editor?.setStyle(key, value);
  }

  function zoomBy(mult: number) {
    if (!editor) return;
    const { w, h } = editor.viewSize();
    editor.zoomAt(w / 2, h / 2, mult, { animate: 140 });
  }

  function zoomReset() {
    if (!editor) return;
    const { w, h } = editor.viewSize();
    editor.zoomAt(w / 2, h / 2, 1 / editor.camera.z, { animate: 180 });
  }

  function zoomFit() {
    editor?.fitContent({ animate: 220 });
    menuOpen = false;
  }

  function focusBoard() {
    editor?.container.focus({ preventScroll: true });
  }

  function deleteSelected() {
    onHaptic?.('medium');
    editor?.deleteSelection();
    focusBoard();
  }

  function clearAll() {
    menuOpen = false;
    if (!editor || !(store.size || entryCount)) return;
    const doClear = () => {
      onHaptic?.('medium');
      editor?.clearBoard();
      flushToDoc(true);
      // Entries the editor never showed have to go as well.
      ydoc.transact(() => {
        for (const map of [yrecords, yassets]) for (const key of [...map.keys()]) map.delete(key);
      }, LOCAL_ORIGIN);
      focusBoard();
      void snapshot?.clear();
      void persistLocalBoard();
      if (boardFull) noteBoardSize(docLimit.measure());
      if (boardSpent) fullNotice = true;
    };
    if (appMode && onClearRequest) return onClearRequest(doClear, clearText);
    pendingClear = doClear;
    clearConfirmOpen = true;
  }

  $: clearText = shapeCount ? plural(dict, locale, 'whiteboard.clear.text', shapeCount) : t(dict, 'whiteboard.clear.textAll');

  function toggleGrid() {
    editor?.setGrid(gridOn ? 'none' : 'dots');
  }

  function saveFile(blob: Blob, name: string): SavedFile {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { name, size: blob.size };
  }

  function showNotice(text: string, error = true) {
    notice = { text, error };
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { notice = null; noticeTimer = null; }, NOTICE_MS);
  }

  async function exportPng(): Promise<SavedFile | undefined> {
    const blob = await editor?.exportImage({ background: true, scale: 2 }).catch(() => null);
    const name = roomId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'whiteboard';
    if (blob) return saveFile(blob, `${name}.png`);
  }

  function exportBoard(): SavedFile | undefined {
    if (!ydoc) return;
    flushToDoc();
    const update = liveBoard(ydoc);
    if (update.length > BOARD_BACKUP_MAX_BYTES) {
      showNotice(boardFullText());
      return;
    }
    const name = roomId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'whiteboard';
    return saveFile(new Blob([encodeBoardBackup(update)], { type: 'application/json' }), `${name}.board.json`);
  }

  function chooseImport() {
    menuOpen = false;
    importInput?.click();
  }

  // The menu gives the focus back to its button first, which is where the dialog returns it.
  async function chooseExport() {
    menuOpen = false;
    if (!ydoc || shapeCount === 0) return;
    await tick();
    openBackupDialog('export');
  }

  /** A file that could not be made is explained on the board, which the dialog would cover. */
  async function saveCopy(kind: 'picture' | 'copy'): Promise<SavedFile | undefined> {
    const made = kind === 'picture' ? await exportPng() : exportBoard();
    if (!made) {
      backupOpen = false;
      if (kind === 'picture') showNotice(t(dict, 'whiteboard.files.failed'));
    }
    return made;
  }

  // A made password can happen to break a rule, and nobody should be told off for it.
  function makeBackupPassword(): string {
    let phrase = genRoomPassphrase();
    for (let tries = 0; tries < 20 && !roomPasswordOk(phrase, ''); tries++) phrase = genRoomPassphrase();
    return phrase;
  }

  function openBackupDialog(mode: 'export' | 'import') {
    backupMode = mode;
    backupStep = 'choose';
    backupFile = null;
    backupPassword = '';
    backupError = '';
    backupAttempted = false;
    backupWrongPassword = false;
    backupBusy = false;
    backupOpen = true;
  }

  function closeBackupDialog() {
    backupOpen = false;
    backupPassword = '';
    backupError = '';
    backupAttempted = false;
    backupWrongPassword = false;
    backupBusy = false;
    pendingEncryptedImport = '';
    wbMenuEl?.focus();
  }

  async function applyBoardUpdate(update: Uint8Array) {
    const doc = ydoc;
    if (!doc) return;
    const tooLarge = t(dict, 'whiteboard.importTooLarge').replace('{size}', megabytes(BOARD_BACKUP_MAX_BYTES));
    if (update.length > BOARD_BACKUP_MAX_BYTES) { showNotice(tooLarge); return; }
    const content = await readBoardImport(update, channelId);
    if (doc !== ydoc || destroyed) return;
    if (!content) { showNotice(t(dict, 'whiteboard.importInvalid')); return; }
    flushToDoc(true);
    if (!docLimit.fits(boardImportBytes(doc, content))) {
      showNotice(docLimit.spent ? boardFullText(true) : t(dict, 'whiteboard.importNoRoom').replace('{size}', megabytes(BOARD_DOC_MAX_BYTES)));
      return;
    }
    if (!mergeBoardImport(doc, content, IMPORT_ORIGIN)) { boardFullNotice(); return; }
    editor?.fitContent({ animate: 200 });
    showNotice(t(dict, 'whiteboard.importDone'), false);
  }

  async function importBoard() {
    const file = importInput?.files?.[0];
    if (importInput) importInput.value = '';
    if (!file || !ydoc) return;
    const tooLarge = t(dict, 'whiteboard.importTooLarge').replace('{size}', megabytes(BOARD_BACKUP_MAX_BYTES));
    if (file.size > BOARD_BACKUP_MAX_BYTES * 3) { showNotice(tooLarge); return; }
    const text = await file.text();
    if (destroyed) return;
    if (isSealedBoardBackup(text)) {
      openBackupDialog('import');
      pendingEncryptedImport = text;
      backupFile = { name: file.name, size: file.size };
      return;
    }
    const parsed = parseBoardBackup(text);
    if ('error' in parsed) { showNotice(parsed.error === 'too-large' ? tooLarge : t(dict, 'whiteboard.importInvalid')); return; }
    await applyBoardUpdate(parsed.update);
  }

  async function refusePassword() {
    await tick();
    await tick();
    const field = backupFieldsEl?.querySelector<HTMLInputElement>('.passphrase :is(input, textarea)');
    field?.focus({ preventScroll: true });
    field?.select();
    refuse(field);
  }

  async function confirmBackupPassword() {
    if (backupBusy) return;
    backupError = '';
    backupAttempted = true;
    backupWrongPassword = false;
    const password = backupPassword.trim();
    if (!password) {
      void focusFirstInvalid(backupFieldsEl);
      return;
    }
    if (backupMode === 'export') {
      if (backupTooWeak) {
        void focusFirstInvalid(backupFieldsEl);
        return;
      }
      if (!ydoc) return;
      backupBusy = true;
      try {
        flushToDoc();
        const name = roomId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'whiteboard';
        const text = await encodeEncryptedBoardBackup(liveBoard(ydoc), password);
        backupFile = saveFile(new Blob([text], { type: 'application/json' }), `${name}.board.sealed.json`);
        backupStep = 'done';
      } catch {
        backupError = t(dict, 'whiteboard.files.failed');
      } finally {
        backupBusy = false;
      }
      return;
    }
    backupBusy = true;
    try {
      const update = await decodeEncryptedBoardBackup(pendingEncryptedImport, password);
      backupStep = 'done';
      if (!prefersReducedMotion()) await new Promise((resolve) => setTimeout(resolve, DOOR_MS));
      closeBackupDialog();
      await applyBoardUpdate(update);
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      if (message === 'too-large') {
        backupError = t(dict, 'whiteboard.importTooLarge').replace('{size}', megabytes(BOARD_BACKUP_MAX_BYTES));
      } else if (message === 'Wrong password') {
        backupWrongPassword = true;
        void refusePassword();
      } else {
        backupError = t(dict, 'whiteboard.importInvalid');
      }
    } finally {
      backupBusy = false;
    }
  }

  async function toggleFullscreen() {
    menuOpen = false;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await rootEl?.requestFullscreen();
    } catch {}
  }

  function onFullscreenChange() {
    isFullscreen = !!document.fullscreenElement && document.fullscreenElement === rootEl;
  }

  function onWindowPointerDown(e: PointerEvent) {
    const target = e.target as Element | null;
    if (styleOpen && !target?.closest('[data-wb-style]')) styleOpen = false;
    if (menuOpen && !target?.closest('[data-wb-menu]')) menuOpen = false;
    if (!target?.closest('.wb-board')) return;
    readyOpen = false;
    hintDone = true;
  }

  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || backupOpen || clearConfirmOpen || inviteOpen || peopleOpen) return;
    if (chatOpen) {
      chatOpen = false;
      document.getElementById('wb-chat-trigger')?.focus();
      return;
    }
    if (!styleOpen && !menuOpen) return;
    const trigger = styleOpen ? 'wb-style-trigger' : 'wb-menu-trigger';
    styleOpen = false;
    menuOpen = false;
    document.getElementById(trigger)?.focus();
  }

  function toChatView(item: BoardChatItem, signer: string): ChatView {
    const who = senderInfo(item);
    const mine = signer === myPk;
    const warn = !mine && !!trust && !trust.note(signer, who.key, who.name, who.alias);
    return { id: item.id, html: parseMarkdown(item.text), name: who.name, color: who.color, mine, at: item.at, pk: signer, warn };
  }

  // Saved messages travel inside the shared document, relayed by whoever syncs it, so each one is checked against its author's own signature.
  const itemSigners = new BoardItemSigners();
  let chatRefresh = 0;
  let chatRemoteSeen = false;

  async function refreshSavedChat(remote: boolean) {
    const run = ++chatRefresh;
    chatRemoteSeen ||= remote;
    const room = channelId;
    const admitted = await admitBoardChat(ychat, (item) => itemSigners.of(item, room), PRUNE_ORIGIN);
    // A pass that dropped something has already started a newer one through the observer.
    if (run !== chatRefresh || destroyed) return;
    const before = chatSaved.length;
    const next = admitted.map(({ item, signer }) => toChatView(item, signer));
    chatSaved = next;
    if (chatRemoteSeen && next.length > before) noteIncomingChat(next.length - before);
    chatRemoteSeen = false;
  }

  async function noteIncomingChat(count: number) {
    if (!chatOpen) chatUnread += count;
    await tick();
    if (chatListEl) chatListEl.scrollTop = chatListEl.scrollHeight;
  }

  async function toggleChat() {
    chatOpen = !chatOpen;
    styleOpen = false;
    menuOpen = false;
    if (!chatOpen) return;
    chatUnread = 0;
    await tick();
    if (chatListEl) chatListEl.scrollTop = chatListEl.scrollHeight;
    chatInputEl?.focus();
  }

  async function sendChat() {
    const raw = chatInput.trim().slice(0, BOARD_CHAT_MAX_TEXT);
    if (!raw || !ydoc || !boardKey) return;
    const burn = parseBurnSuffix(raw);
    const draft: UnsignedBoardChatItem = { id: genId(), text: burn ? burn.text : raw, ...me, at: Date.now() };
    if (burn) draft.ttl = burn.ttl;
    chatInput = '';
    chatInputEl?.focus();
    let item: BoardChatItem;
    try { item = await signBoardItem(boardKey, draft, channelId); } catch { return; }
    if (burn) {
      const entry = burningEntry(item);
      if (entry) chatBurning = [...chatBurning, { ...toChatView(item, myPk), ...entry }];
      try {
        const payload = await seal('chat', { item });
        if (payload) socketSend(JSON.stringify({ type: 'envelope', kind: 'chat', payload, id: 'chat-' + genId() }), true);
      } catch {}
    } else {
      ydoc.transact(() => {
        ychat.push([item]);
        if (ychat.length > BOARD_CHAT_KEEP) ychat.delete(0, ychat.length - BOARD_CHAT_KEEP);
      }, LOCAL_ORIGIN);
    }
    await tick();
    if (chatListEl) chatListEl.scrollTop = chatListEl.scrollHeight;
  }

  $: chatView = [...chatSaved, ...chatBurning].sort((a, b) => a.at - b.at);

  function toScreen(x: number, y: number, _tick: number) {
    return editor ? editor.pageToScreen(x, y) : { x: -9999, y: -9999 };
  }

  $: activeColor = (styles.color ?? null) as string | null;
  $: swatch = THEMES[themeId].colors[(activeColor ?? 'black') as keyof typeof THEMES.light.colors].stroke;
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 });
  $: zoomLabel = percent.format(zoom);
  const megabyte = new Intl.NumberFormat(locale, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 0 });
  const decimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  $: ink = activeColor ? swatch : 'var(--muted)';
  $: nib = `${SIZES[(styles.size ?? 'm') as keyof typeof SIZES]}px`;
  $: styleKeys = (Object.keys(STYLED_BY) as (keyof Styles)[]).filter((key) => styledTypes.some((type) => STYLED_BY[key].includes(type)));
  $: shownStyles = styleKeys.length ? styleKeys : (Object.keys(STYLED_BY) as (keyof Styles)[]);
  $: moreStyles = shownStyles.filter((key) => key !== 'color' && key !== 'size');
  $: people = onlineUsers.length ? plural(dict, locale, 'whiteboard.here', onlineUsers.length + 1) : t(dict, 'whiteboard.here.alone');
  $: fillLabel = boardBytes < BOARD_DOC_MAX_BYTES * 0.75 ? '' : `${decimal.format(Math.min(boardBytes, BOARD_DOC_MAX_BYTES) / 1024 / 1024)} / ${megabyte.format(Number(megabytes(BOARD_DOC_MAX_BYTES)))}`;
  const seconds = new Intl.NumberFormat(locale, { style: 'unit', unit: 'second', unitDisplay: 'narrow' });

  function beforeUnloadHandler(e: BeforeUnloadEvent) {
    e.preventDefault();
    e.returnValue = '';
  }

  $: if (typeof window !== 'undefined') {
    if (verified && !dropped) window.addEventListener('beforeunload', beforeUnloadHandler);
    else window.removeEventListener('beforeunload', beforeUnloadHandler);
  }

  function handleVisibility() {
    if (typeof document === 'undefined') return;
    pageHidden = document.hidden;
    if (pageHidden) void persistLocalBoard();
  }

  function handlePageHide() {
    void persistLocalBoard();
  }

  let cursorCleanInterval: ReturnType<typeof setInterval>;
  let chatTimer: ReturnType<typeof setInterval>;
  let themeObserver: MutationObserver | null = null;

  let stopWatchingWipe: (() => void) | undefined;
  let stopWatchingForgotten: (() => void) | undefined;

  // Another tab wiped the device: this page forgets the board before it reloads.
  function dropBoard(stage: WipeStage) {
    dropped = true;
    destroyed = true;
    entryRun++;
    window.removeEventListener('beforeunload', beforeUnloadHandler);
    // The reload would open the board this address names. In the app, the shell changes the address.
    if (!appMode) history.replaceState(null, '', '/whiteboard');
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    snapshot?.invalidate();
    snapshot = null;
    dropOffer();
    boardSync.clear();
    ws?.close();
    ws = null;
    cryptoKey = null;
    boardKey = null;
    accessToken = '';
    passwordInput = '';
    linkedPassword = '';
    sharePassword = '';
    acceptedPassword = '';
    heldPass = undefined;
    backupPassword = '';
    backupFile = null;
    pendingEncryptedImport = '';
    chatInput = '';
    connected = false;
    verified = false;
    verifying = true;
    needsPassword = false;
    if (ydoc) openDoc();
    store.remove(store.all().map((r) => r.id), 'remote');
    dirty.clear();
    chatSaved = [];
    chatBurning = [];
    cursors = [];
    onlineUsers = [];
    memberList = [];
    memberCodes = {};
    comparedKeys = new Set();
    differingKeys = new Set();
    arrived = null;
    trust = null;
    wipeRoomStorage(stage === 'running' ? localStorage : null, sessionStorage);
    if (stage === 'running') return forgetLocalBoards();
  }

  onMount(() => {
    stopWatchingForgotten = watchRoomForgotten('whiteboard', roomId, forgottenElsewhere, savedElsewhere);
    stopWatchingWipe = watchDeviceWipe(dropBoard);
    initRoom();
    fullscreenSupported = !!document.fullscreenEnabled;
    canCopyPicture = typeof ClipboardItem !== 'undefined' && !!navigator.clipboard?.write;
    apple = /Mac|iPhone|iPad/.test(navigator.platform);
    document.addEventListener('visibilitychange', handleVisibility);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pointerdown', onWindowPointerDown, true);
    window.addEventListener('keydown', onWindowKeydown);
    window.addEventListener('online', onNetChange);
    window.addEventListener('offline', onNetChange);
    netOffline = !navigator.onLine;
    themeObserver = new MutationObserver(() => {
      syncBoardTheme();
      editor?.setTheme(themeId);
      editor?.requestRender();
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-app-scheme', 'data-app-amoled'] });
    cursorCleanInterval = setInterval(() => {
      const cutoff = Date.now() - 4000;
      const before = cursors.length;
      cursors = cursors.filter(c => c.lastSeen > cutoff);
      if (cursors.length !== before) cursors = cursors;
      boardBytes = docLimit?.size ?? 0;
    }, 2000);
    chatTimer = setInterval(() => {
      if (!chatBurning.length) return;
      chatNow = Date.now();
      const alive = chatBurning.filter((m) => (m.expiresAt ?? 0) > chatNow);
      if (alive.length !== chatBurning.length) chatBurning = alive;
    }, 500);
  });

  onDestroy(() => {
    stopWatchingWipe?.();
    stopWatchingForgotten?.();
    flushLocalBoardOnLeave();
    destroyed = true;
    dropOffer();
    boardSync.clear();
    ws?.close();
    if (typeof window !== 'undefined') {
      window.removeEventListener('beforeunload', beforeUnloadHandler);
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pointerdown', onWindowPointerDown, true);
      window.removeEventListener('keydown', onWindowKeydown);
      window.removeEventListener('online', onNetChange);
      window.removeEventListener('offline', onNetChange);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibility);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
    }
    themeObserver?.disconnect();
    clearInterval(cursorCleanInterval);
    clearInterval(chatTimer);
    if (heartbeatInterval) clearInterval(heartbeatInterval);
    if (flushTimer) clearTimeout(flushTimer);
    if (persistTimer) clearTimeout(persistTimer);
    if (laserTimer) clearTimeout(laserTimer);
    if (noticeTimer) clearTimeout(noticeTimer);
    for (const timer of [readyTimer, doorTimer, slowTimer, linkTimer, nameTimer, pictureTimer, arrivedTimer]) clearTimeout(timer);
    clearTimeout(refetchTimer);
    ydoc?.destroy();
  });
</script>

{#snippet more(keys: (keyof Styles)[])}
  {#if keys.includes('dash')}
    <div class="wb-field" role="group" aria-labelledby="wb-dash-label">
      <span id="wb-dash-label" class="label wb-legend">{t(dict, 'whiteboard.dash')}</span>
      <div class="wb-seg" use:roving use:glide={{ attr: 'aria-pressed' }}>
        {#each DASH_IDS as d}
          <button type="button" class="btn-ghost btn-icon wb-btn" aria-pressed={styles.dash === d} aria-label={t(dict, `whiteboard.dashes.${d}`)} title={t(dict, `whiteboard.dashes.${d}`)} on:click={() => setStyle('dash', d)}>
            <StrokeSample dash={d} />
          </button>
        {/each}
      </div>
    </div>
  {/if}
  {#if keys.includes('fill')}
    <div class="wb-field" role="group" aria-labelledby="wb-fill-label">
      <span id="wb-fill-label" class="label wb-legend">{t(dict, 'whiteboard.fill')}</span>
      <div class="wb-seg" use:roving use:glide={{ attr: 'aria-pressed' }}>
        {#each FILL_IDS as f}
          <button type="button" class="btn-ghost btn-icon wb-btn" aria-pressed={styles.fill === f} aria-label={t(dict, `whiteboard.fills.${f}`)} title={t(dict, `whiteboard.fills.${f}`)} on:click={() => setStyle('fill', f)}>
            <StrokeSample fill={f} body={THEMES[themeId].colors[(activeColor ?? 'black') as keyof typeof THEMES.light.colors].fill} />
          </button>
        {/each}
      </div>
    </div>
  {/if}
  {#if keys.includes('font')}
    <div class="wb-field" role="group" aria-labelledby="wb-font-label">
      <span id="wb-font-label" class="label wb-legend">{t(dict, 'whiteboard.font')}</span>
      <div class="wb-seg" use:roving use:glide={{ attr: 'aria-pressed' }}>
        {#each Object.keys(FONTS) as f}
          <button type="button" class="btn-ghost btn-icon wb-btn" aria-pressed={styles.font === f} aria-label={t(dict, `whiteboard.fonts.${f}`)} title={t(dict, `whiteboard.fonts.${f}`)} style="font-family: {FONTS[f as keyof typeof FONTS]}" on:click={() => setStyle('font', f as Styles['font'])}>Aa</button>
        {/each}
      </div>
    </div>
  {/if}
{/snippet}

<div class="wb-container" class:wb-container--door={(gate || atDoor) && !appMode} class:wb-container--fullscreen={isFullscreen} class:wb-container--settling={lockSettling} bind:this={rootEl} on:animationend={(e) => { if (e.target === rootEl) lockSettling = false; }}>
  {#if gate || atDoor}
    <RoomGate
      {dict}
      kind="board"
      room={dropped ? '' : roomId}
      state={gate ?? 'entered'}
      {appMode}
      bind:password={passwordInput}
      error={passwordError}
      step={gate !== 'opening' ? '' : cryptoKey ? 'knock' : passwordInput ? 'key' : ''}
      {connected}
      people={serverPresence > 1}
      note={doorSlow ? t(dict, 'whiteboard.door.slow') : ''}
      onsubmit={submitPassword}
      onretry={() => { roomFull = false; lockedOut = false; verifying = true; try { ws?.reconnect(); } catch {} }}
      onleave={() => onExitApp?.()}
    />

  {:else}
    <div class="wb-stage" use:stageHeight>
      <div
        class="wb-board"
        use:board
        role="application"
        aria-label={t(dict, 'whiteboard.canvasLabel')}
        aria-describedby="wb-keyboard-help"
        aria-roledescription={t(dict, 'whiteboard.canvasRole')}
      ></div>
      <p id="wb-keyboard-help" class="sr-only">{t(dict, 'whiteboard.keyboardHelp')}</p>

      {#each cursors as c (c.id)}
        {#if c.id !== myConnId && c.pk !== myPk}
          {@const s = toScreen(c.x, c.y, camTick)}
          <div class="wb-cursor" style="transform: translate({s.x}px, {s.y}px); --wb-peer: {c.color}" aria-hidden="true">
            <svg width="18" height="22" viewBox="0 0 18 22"><path d="M1 1v17l4.5-4 3 7 3-1.4-3-6.6H15z" stroke-width="1.4" stroke-linejoin="round"/></svg>
            <span class="wb-cursor__name">{c.name}{#if c.warn}<Icon name="triangle-exclamation-point" class="wb-key-mark" />{/if}</span>
          </div>
        {/if}
      {/each}

      <div class="wb-bar wb-bar--start">
        <div class="wb-pill" role="toolbar" aria-label={t(dict, 'whiteboard.history')} use:roving>
          <button type="button" class="btn-ghost btn-icon wb-btn" on:click={() => store.undo()} disabled={!canUndo} aria-label={t(dict, 'whiteboard.undo')} title={`${t(dict, 'whiteboard.undo')} (${ctrl}Z)`} aria-keyshortcuts={apple ? 'Meta+Z' : 'Control+Z'}>
            <Icon name="undo-2" size={20} />
          </button>
          <button type="button" class="btn-ghost btn-icon wb-btn" on:click={() => store.redo()} disabled={!canRedo} aria-label={t(dict, 'whiteboard.redo')} title={`${t(dict, 'whiteboard.redo')} (${apple ? '⇧⌘Z' : `${ctrl}Y`})`} aria-keyshortcuts={apple ? 'Meta+Shift+Z' : 'Control+Y'}>
            <Icon name="redo-2" size={20} />
          </button>
        </div>
        <div class="wb-pill wb-zoom" role="toolbar" aria-label={t(dict, 'whiteboard.zoom')} use:roving>
          <button type="button" class="btn-ghost btn-icon wb-btn" on:click={() => zoomBy(0.8)} aria-label={t(dict, 'whiteboard.zoomOut')} title={t(dict, 'whiteboard.zoomOut')}>
            <Icon name="zoom-out" size={20} />
          </button>
          <button type="button" class="btn-ghost wb-btn wb-btn--text" on:click={zoomReset} aria-label={`${zoomLabel}, ${t(dict, 'whiteboard.zoomReset')}`} title={t(dict, 'whiteboard.zoomReset')}>{zoomLabel}</button>
          <button type="button" class="btn-ghost btn-icon wb-btn" on:click={() => zoomBy(1.25)} aria-label={t(dict, 'whiteboard.zoomIn')} title={t(dict, 'whiteboard.zoomIn')}>
            <Icon name="zoom-in" size={20} />
          </button>
          <button type="button" class="btn-ghost btn-icon wb-btn" on:click={zoomFit} aria-label={t(dict, 'whiteboard.zoomFit')} title={`${t(dict, 'whiteboard.zoomFit')} (Shift+1)`}>
            <Icon name="maximize" size={20} />
          </button>
        </div>
      </div>

      {#if readyOpen}
        <div class="wb-pill wb-ready" role="group" aria-label={t(dict, 'whiteboard.ready')}>
          <span class="wb-ready__text" role="status">{t(dict, 'whiteboard.ready')}</span>
          <button type="button" class="btn-secondary" on:click={copyInvite}><MorphIcon done={readyCopied} />{t(dict, readyCopied ? 'chat.inviteCard.copiedInvite' : 'chat.inviteCard.copyInvite')}</button>
          <button type="button" class="btn-ghost btn-icon" on:click={() => openInvite(true)} aria-label={t(dict, 'common.send.qr')} title={t(dict, 'common.send.qr')}><Icon name="qr-code" /></button>
          <button type="button" class="btn-ghost btn-icon" on:click={() => { readyOpen = false; }} aria-label={t(dict, 'chat.inviteCard.dismiss')} title={t(dict, 'chat.inviteCard.dismiss')}><Icon name="x" /></button>
        </div>
      {/if}

      <div class="wb-bar wb-bar--end wb-pill">
        {#if !appMode}
          <button type="button" class="btn wb-invite" aria-haspopup="dialog" title={t(dict, 'whiteboard.inviteTitle')} on:click={() => openInvite()}>
            <Icon name="users" size={20} /><span class="wb-invite__text">{t(dict, 'whiteboard.invite')}</span>
          </button>
        {/if}
        <span class="wb-anchor">
        <button
          id="wb-chat-trigger"
          type="button"
          class="btn-ghost btn-icon wb-btn wb-chat-trigger"
          aria-expanded={chatOpen}
          aria-controls="wb-chat"
          aria-label={chatUnread ? `${t(dict, 'whiteboard.chat')} (${t(dict, 'whiteboard.chatUnread').replace('{n}', String(chatUnread))})` : t(dict, 'whiteboard.chat')}
          title={t(dict, 'whiteboard.chat')}
          on:click={toggleChat}
        >
          <Icon name="message-square" size={20} />
        </button>
        {#if chatUnread}<span class="badge badge--danger wb-chat-badge" aria-hidden="true">{chatUnread > 9 ? '9+' : chatUnread}</span>{/if}
        </span>
        <div class="wb-pop" data-wb-menu>
          <button
            bind:this={wbMenuEl}
            id="wb-menu-trigger"
            type="button"
            class="btn-ghost btn-icon wb-btn"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-controls="wb-menu"
            aria-label={t(dict, 'whiteboard.menu')}
            title={t(dict, 'whiteboard.menu')}
            on:click={() => { menuOpen = !menuOpen; styleOpen = false; }}
          >
            <Icon name="ellipsis-vertical" size={20} />
          </button>
          <BoardMenu
            {dict}
            {appMode}
            bind:open={menuOpen}
            trigger={wbMenuEl}
            {shapeCount}
            {entryCount}
            {gridOn}
            {isFullscreen}
            {fullscreenSupported}
            bind:clearConfirmOpen
            {clearText}
            commands={{
              saveFile: chooseExport, openFile: chooseImport, zoomFit, toggleGrid, toggleFullscreen, clearAll,
              confirmClear: () => { clearConfirmed = true; clearConfirmOpen = false; },
              closeClear: () => { if (clearConfirmed) pendingClear?.(); clearConfirmed = false; pendingClear = null; },
            }}
          >
            {#snippet saveRoom(variant)}
              <SaveRoomButton {dict} kind="whiteboard" {roomId} mode="live" password={passwordInput} ready={verified} {variant} onopen={() => { menuOpen = false; }} onforget={stopKeepingRecords} onsaved={keepRecordsAgain} />
            {/snippet}
          </BoardMenu>
        </div>
      </div>

      {#if chatOpen}
        <section id="wb-chat" class="wb-chat popover" aria-label={t(dict, 'whiteboard.chat')}>
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <ol class="wb-chat__list wb-chat__log" class:wb-chat__log--empty={!chatView.length} bind:this={chatListEl} use:revealSpoilers aria-live="polite" aria-label={t(dict, 'whiteboard.chat')} tabindex={chatView.length ? 0 : undefined}>
            {#each chatView as m, i (m.id)}
              {@const first = chatView[i - 1]?.pk !== m.pk}
              <li class="wb-chat__msg" class:wb-chat__msg--mine={m.mine} class:wb-chat__msg--first={first}>
                {#if m.mine}
                  <span class="sr-only">{t(dict, 'whiteboard.you')}:</span>
                {:else if first}
                  <span class="wb-chat__name">
                    <span class="wb-chat__swatch" style="background: {m.color}" aria-hidden="true"></span>
                    {m.name}
                    {#if m.warn}<button type="button" class="btn-ghost btn-sm text-warn wb-key-btn" title={t(dict, 'whiteboard.keyNewHint')} aria-describedby="wb-key-hint-{m.id}" on:click={() => openPeople(m.pk)}><Icon name="triangle-exclamation-point" />{t(dict, 'whiteboard.keyNew')}</button><span id="wb-key-hint-{m.id}" class="sr-only">{t(dict, 'whiteboard.keyNewHint')}</span>{/if}
                  </span>
                {/if}
                <div class="wb-chat__text">
                  <div class="chat-md">{@html m.html}</div>
                  {#if m.expiresAt}
                    <span class="sr-only">{t(dict, 'whiteboard.chatDisappears')}</span>
                    <span class="wb-chat__timer" title={t(dict, 'whiteboard.chatDisappears')} aria-hidden="true">{seconds.format(Math.max(0, Math.ceil((m.expiresAt - chatNow) / 1000)))}</span>
                  {/if}
                </div>
              </li>
            {/each}
          </ol>
          <form class="wb-chat__form" on:submit|preventDefault={sendChat}>
            <input
              bind:this={chatInputEl}
              bind:value={chatInput}
              class="input wb-chat__input"
              type="text"
              maxlength={BOARD_CHAT_MAX_TEXT}
              placeholder={t(dict, 'whiteboard.chatPlaceholder')}
              aria-label={t(dict, 'whiteboard.chatPlaceholder')}
              autocomplete="off"
              spellcheck="false"
              enterkeyhint="send"
              data-lpignore="true"
              data-1p-ignore
            />
            {#if chatInput.trim()}
              <button type="submit" class="btn-ghost btn-icon btn-sm wb-chat__send" disabled={!connected} aria-label={t(dict, 'whiteboard.chatSend')} title={t(dict, 'whiteboard.chatSend')}>
                <Icon name="send" size={20} />
              </button>
            {/if}
          </form>
        </section>
      {/if}

      <BoardPeople
        {dict}
        {appMode}
        bind:open={peopleOpen}
        me={{ name: identity.name, alias, code: myKeyCode }}
        members={memberList.map((m) => ({ ...m }))}
        codes={memberCodes}
        online={onlineUsers.map((u) => u.pk)}
        verified={comparedKeys}
        differing={differingKeys}
        focus={comparePk}
        ontrust={trustMember}
        onverify={(pk, ok) => { comparedKeys = mark(comparedKeys, pk, ok); }}
        ondiffer={(pk, differs) => { differingKeys = mark(differingKeys, pk, differs); }}
        oninvite={() => { peopleOpen = false; openInvite(); }}
        onclose={() => { comparePk = ''; }}
      />
      <BoardFiles
        {dict}
        {locale}
        {appMode}
        bind:open={backupOpen}
        view={filesView}
        bind:password={backupPassword}
        bind:weakOk={backupWeakOk}
        bind:fieldsEl={backupFieldsEl}
        rules={backupPasswordRules}
        passwordError={backupPasswordError}
        error={backupError}
        busy={backupBusy}
        file={backupFile}
        unlocked={backupMode === 'import' && backupStep === 'done'}
        generate={makeBackupPassword}
        onsave={saveCopy}
        onlock={() => { backupPassword ||= makeBackupPassword(); backupStep = 'password'; }}
        onback={() => { backupStep = 'choose'; backupAttempted = false; backupError = ''; }}
        onretype={() => { backupWrongPassword = false; backupError = ''; }}
        onsubmit={confirmBackupPassword}
        onclose={closeBackupDialog}
      />

      <input bind:this={imageInput} type="file" accept="image/*" multiple class="sr-only" tabindex="-1" aria-hidden="true" on:change={onImagePicked} />
      <input bind:this={importInput} type="file" accept="application/json,.json" class="sr-only" tabindex="-1" aria-hidden="true" on:change={importBoard} />
      {#if hintReady && !syncProgress}
        <div class="wb-hint" class:wb-hint--gone={hintDone} aria-hidden={hintDone}>
          <p>{t(dict, 'whiteboard.hint')}</p>
          <p class="wb-hint__keys">
            <span><kbd>D</kbd> {t(dict, 'whiteboard.tool.draw')}</span>
            <span><kbd>T</kbd> {t(dict, 'whiteboard.tool.text')}</span>
            <span><kbd>N</kbd> {t(dict, 'whiteboard.tool.note')}</span>
            <span><kbd>{t(dict, 'whiteboard.hint.space')}</kbd> {t(dict, 'whiteboard.hint.move')}</span>
          </p>
        </div>
      {/if}

      <div class="wb-dock-wrap">
        {#if shownNotice}
          <div class="wb-notice status" class:status--error={shownNotice.error} class:status--ok={!shownNotice.error} role={shownNotice.error ? 'alert' : 'status'}>
            <span class="wb-notice__text">{shownNotice.text}</span>
            {#if shownNotice.move}
              <button type="button" class="btn-secondary btn-sm wb-notice__act" on:click={moveBoard}>{t(dict, 'whiteboard.moveBoard')}</button>
            {/if}
            <button type="button" class="btn-ghost btn-icon btn-sm wb-notice__close" on:click={() => { if (notice) notice = null; else fullNotice = false; }} aria-label={t(dict, 'whiteboard.noticeClose')} title={t(dict, 'whiteboard.noticeClose')}>
              <Icon name="x" size={16} />
            </button>
          </div>
        {/if}

        <div class="wb-tools">
          {#if !styleOpen && tool === 'geo'}
            <div class="wb-pill wb-row wb-geo" role="toolbar" aria-label={t(dict, 'whiteboard.geoKinds')} use:roving use:glide={{ attr: 'aria-pressed' }}>
              {#each GEO_IDS as g}
                {@const label = t(dict, `whiteboard.geo.${g}`)}
                {@const geoIcon = GEO_ICONS[g]}
                <button type="button" class="btn-ghost btn-icon wb-btn" aria-pressed={geoKind === g} aria-label={label} title={GEO_KEYS[g] ? `${label} (${GEO_KEYS[g]})` : label} on:click={() => pickGeo(g)}>
                  {#if geoIcon}<Icon name={geoIcon} size={20} />{:else}{label}{/if}
                </button>
              {/each}
            </div>
          {:else if !styleOpen && selectionSize > 0}
            <div class="wb-pill wb-row wb-selection" role="toolbar" aria-label={t(dict, 'whiteboard.selectionActions')} use:roving>
              <button type="button" class="btn-ghost btn-icon wb-btn" on:click={() => editor?.duplicateSelection()} aria-label={t(dict, 'whiteboard.duplicate')} title={`${t(dict, 'whiteboard.duplicate')} (${ctrl}D)`}>
                <Icon name="copy" size={20} />
              </button>
              <button type="button" class="btn-ghost btn-icon wb-btn" on:click={() => editor?.bringToFront()} aria-label={t(dict, 'whiteboard.bringToFront')} title={`${t(dict, 'whiteboard.bringToFront')} (])`}>
                <Icon name="bring-to-front" size={20} />
              </button>
              <button type="button" class="btn-ghost btn-icon wb-btn" on:click={() => editor?.sendToBack()} aria-label={t(dict, 'whiteboard.sendToBack')} title={`${t(dict, 'whiteboard.sendToBack')} ([)`}>
                <Icon name="send-to-back" size={20} />
              </button>
              {#if canCopyPicture}
                <button type="button" class="btn-ghost btn-icon wb-btn" on:click={copyPicture} aria-label={`${t(dict, 'whiteboard.copyPicture')}. ${t(dict, 'whiteboard.copyPictureHint')}`} title={`${t(dict, 'whiteboard.copyPicture')}. ${t(dict, 'whiteboard.copyPictureHint')}`}>
                  <MorphIcon name="clipboard" done={pictureCopied} />
                </button>
                <span class="sr-only" role="status">{pictureCopied ? t(dict, 'common.copied') : ''}</span>
              {/if}
              <button type="button" class="btn-ghost btn-icon wb-btn text-danger" on:click={deleteSelected} aria-label={t(dict, 'whiteboard.delete')} title={`${t(dict, 'whiteboard.delete')} (Del)`}>
                <Icon name="trash" size={20} />
              </button>
            </div>
          {/if}

          <div id="wb-style-panel" class="menu wb-panel" class:menu--open={styleOpen} role="group" aria-label={t(dict, 'whiteboard.style')} style="--wb-ink: {ink}" data-wb-style>
            <div class="wb-field" role="group" aria-labelledby="wb-color-label">
              <span id="wb-color-label" class="label wb-legend">{t(dict, 'whiteboard.color')}</span>
              <div class="wb-colors" use:roving={{ columns: 6 }} use:glide={{ attr: 'aria-pressed' }}>
                {#each COLOR_IDS as c}
                  <button
                    type="button"
                    class="btn-ghost btn-icon wb-color"
                    aria-pressed={activeColor === c}
                    aria-label={t(dict, `whiteboard.colors.${c}`)}
                    title={t(dict, `whiteboard.colors.${c}`)}
                    style="--wb-swatch: {THEMES[themeId].colors[c].stroke}"
                    on:click={() => setStyle('color', c)}
                  ></button>
                {/each}
              </div>
            </div>
            <div class="wb-field" role="group" aria-labelledby="wb-size-label">
              <span id="wb-size-label" class="label wb-legend">{t(dict, 'whiteboard.size')}</span>
              <div class="wb-seg" use:roving use:glide={{ attr: 'aria-pressed' }}>
                {#each SIZE_IDS as size}
                  <button type="button" class="btn-ghost btn-icon wb-btn" aria-pressed={styles.size === size} aria-label={t(dict, `whiteboard.sizes.${size}`)} title={t(dict, `whiteboard.sizes.${size}`)} on:click={() => setStyle('size', size)}>
                    <StrokeSample {size} />
                  </button>
                {/each}
              </div>
            </div>
            {#if moreStyles.length}
              {#if narrow}
                <Disclosure title={t(dict, 'whiteboard.styleMore')} bind:open={styleMoreOpen} bodyClass="wb-more">{@render more(moreStyles)}</Disclosure>
              {:else}
                {@render more(moreStyles)}
              {/if}
            {/if}
          </div>

          <div class="wb-pill wb-dock" role="toolbar" aria-label={t(dict, 'whiteboard.toolbar')} style="--wb-ink: {ink}; --wb-nib: {nib}" use:roving use:glide={{ attr: 'aria-pressed' }}>
            {#each TOOLS as item}
              {@const label = t(dict, `whiteboard.tool.${item.id}`)}
              {@const icon = item.id === 'geo' ? (GEO_ICONS[geoKind] ?? 'shape-rectangle') : TOOL_ICONS[item.id]}
              <button
                type="button"
                class="btn-ghost btn-icon wb-btn wb-tool"
                class:wb-tool--ink={STYLED_BY.color.includes(item.id)}
                aria-pressed={tool === item.id}
                aria-label={label}
                title={`${label} (${item.key})`}
                aria-keyshortcuts={item.key}
                on:click={() => pickTool(item.id)}
              >
                <span class="wb-tool__art">
                  <Icon name={icon} size={20} />
                  {#if STYLED_BY.color.includes(item.id)}<Icon name={icon} size={20} class="wb-tip wb-tip--{item.id}" />{/if}
                </span>
              </button>
            {/each}
            <button type="button" class="btn-ghost btn-icon wb-btn wb-tool" aria-label={t(dict, 'whiteboard.insertImage')} title={t(dict, 'whiteboard.insertImage')} on:click={chooseImage}>
              <Icon name="image" size={20} />
            </button>
            <button
              id="wb-style-trigger"
              type="button"
              class="btn-ghost btn-icon wb-btn wb-ink"
              aria-expanded={styleOpen}
              aria-controls="wb-style-panel"
              aria-label={t(dict, 'whiteboard.style')}
              title={t(dict, 'whiteboard.style')}
              data-wb-style
              on:click={() => { styleOpen = !styleOpen; menuOpen = false; }}
            >
              <span class="wb-swatch" class:wb-swatch--mixed={!activeColor}></span>
              <span class="wb-ink__sample"><StrokeSample size={styles.size} dash={styles.dash} /></span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <div class="wb-footer">
      <div class="wb-footer__start">
        {#if !appMode}
          <span class="wb-state" aria-hidden="true"><span class={connected ? 'wb-link-dot' : 'spinner'}></span></span>
        {/if}
        <button
          id="wb-people-trigger"
          type="button"
          class="btn-ghost btn-sm wb-people-trigger"
          aria-haspopup="dialog"
          aria-expanded={peopleOpen}
          aria-label={[t(dict, 'whiteboard.people'), people, keyWarnings ? t(dict, 'whiteboard.keyWarnings').replace('{n}', String(keyWarnings)) : '', keyAlarm === 'danger' ? t(dict, 'chat.verifyMismatchShort') : ''].filter(Boolean).join(', ')}
          title={t(dict, 'whiteboard.people')}
          on:click={() => openPeople()}
        >
          <span class="wb-faces" aria-hidden="true">
            <span class="wb-avatar" style="background: {aliasGradient(alias, identity.name)}"></span>
            {#each onlineUsers.slice(-FACES) as user (user.id)}
              <span class="wb-avatar" class:wb-avatar--warn={user.warn} use:arriving={user.pk} style="background: {gradientFor(user.alias, user.name)}"></span>
            {/each}
          </span>
          {#if onlineUsers.length > FACES}<span class="wb-faces__more" aria-hidden="true">+<Odometer text={String(onlineUsers.length - FACES)} /></span>{/if}
          {#if keyAlarm}<Icon name="shield" class="wb-alarm wb-alarm--{keyAlarm}" />{/if}
        </button>
        {#if !appMode}
          <button type="button" class="btn-ghost btn-sm wb-room" class:wb-room--away={link !== 'fine' || arrived} title={t(dict, 'whiteboard.copyName')} aria-label={`${roomId}. ${t(dict, 'whiteboard.copyName')}`} on:click={copyName}>
            <span class="wb-room__name">{roomId}</span><MorphIcon done={nameCopied} />
          </button>
          <span class="sr-only" role="status">{nameCopied ? t(dict, 'common.copied') : ''}</span>
        {/if}
        <span class="wb-says" class:wb-says--lost={link === 'lost'} class:wb-says--back={link === 'back' || (arrived && !arrived.warn && link === 'fine')} class:wb-says--warn={arrived?.warn && link === 'fine'} role="status">
          {#key `${link}${arrived?.pk ?? ''}`}
            <span class="swap-in">
              {#if link === 'lost'}
                <span class="wb-says__long">{t(dict, 'whiteboard.offline')}</span><span class="wb-says__short">{t(dict, 'whiteboard.offlineShort')}</span>
              {:else if link === 'back'}
                {t(dict, 'whiteboard.backOnline')}
              {:else if arrived}
                {@const line = t(dict, arrived.warn ? 'chat.keyNewTitle' : 'whiteboard.arrived').replace('{name}', () => arrived?.name ?? '')}
                {#if arrived.warn}<span class="wb-says__long">{line}</span><span class="wb-says__short">{t(dict, 'chat.keyNew')}: {arrived.name}</span>{:else}{line}{/if}
              {:else if syncProgress}
                {t(dict, 'whiteboard.syncing').replace('{received}', String(syncProgress.received)).replace('{total}', String(syncProgress.total))}
              {:else}
                <span class="wb-says__quiet"><Odometer text={people} /></span>
              {/if}
            </span>
          {/key}
        </span>
        {#if fillLabel && link === 'fine'}<span class="wb-fill">{fillLabel}</span>{/if}
      </div>
      <button
        type="button"
        class="btn-ghost btn-sm wb-lock"
        aria-pressed={roomLocked}
        aria-label={t(dict, 'whiteboard.lock.name')}
        title={t(dict, roomLocked ? 'common.roomLock.unlockHint' : 'whiteboard.lock.hint')}
        on:click={toggleLock}
      >
        <LockIcon locked={roomLocked} />
        <span class="wb-lock__text" aria-hidden="true">
          <span class:wb-lock__off={roomLocked}>{t(dict, 'whiteboard.lock.open')}</span>
          <span class:wb-lock__off={!roomLocked}>{t(dict, 'whiteboard.lock.shut')}</span>
        </span>
      </button>
    </div>
  {/if}
</div>

{#if appMode}
  <Sheet opened={inviteOpen} inert={!inviteOpen} onBackdropClick={() => { inviteOpen = false; }} class="app-sheet pb-safe" role="dialog" aria-modal="true" aria-label={t(dict, 'whiteboard.inviteTitle')}>
    <div class="app-sheet__handle"></div>
    <div class="app-invite-sheet">
      <RoomInviteCard {dict} {appMode} kind="board" title={t(dict, 'whiteboard.inviteTitle')} url={roomLink()} password={invitePassword} onUnlock={roomLocked ? toggleLock : null} onDismiss={() => { inviteOpen = false; }} />
    </div>
  </Sheet>
{:else if inviteOpen}
  <Modal open {dict} class="invite-modal" title={t(dict, 'whiteboard.inviteTitle')} badge={roomId} initialFocus="[data-handoff-copy]" onclose={() => { inviteOpen = false; }}>
    <RoomInviteCard {dict} kind="board" url={roomLink()} password={invitePassword} startQr={inviteQr} onUnlock={roomLocked ? toggleLock : null} />
  </Modal>
{/if}

<style>
  .wb-container {
    display: flex;
    flex-direction: column;
    height: max(22rem, calc(100dvh - 5.75rem));
    border-radius: var(--radius-lg);
    overflow: hidden;
    border: 1px solid var(--line-soft);
    background: var(--surface);
  }
  @media (max-width: 639px) {
    .wb-container {
      height: max(22rem, calc(100dvh - 5rem));
      border-inline: 0;
      border-radius: 0;
    }
  }
  .wb-container--fullscreen {
    height: 100dvh;
    border-radius: 0;
    border: 0;
  }

  .wb-container--door {
    height: auto;
    border: 0;
    border-radius: 0;
    background: none;
    overflow: visible;
  }
  @media (max-width: 639px) {
    .wb-container--door { padding-inline: 1rem; }
  }
  .wb-container--settling {
    outline: 1px solid transparent;
    outline-offset: -1px;
    animation: wb-settling var(--duration-spring) var(--ease-out);
  }
  @keyframes wb-settling {
    from, 60% { outline-color: var(--accent); }
  }

  .wb-stage {
    --wb-bar: 3rem;
    --wb-docked: 3.5rem;
    flex: 1;
    min-height: 0;
    position: relative;
    overflow: hidden;
    container-type: inline-size;
  }
  @media (pointer: coarse) {
    .wb-stage { --wb-bar: 3.25rem; --wb-docked: 3.75rem; }
  }

  .wb-board {
    position: absolute;
    inset: 0;
    background: var(--bg);
  }
  :global(html[data-app-platform]) .wb-board {
    background: var(--app-bg);
  }
  .wb-board:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .wb-bar {
    position: absolute;
    top: 0.5rem;
    display: flex;
    gap: 0.375rem;
    pointer-events: none;
    z-index: 2;
  }
  .wb-bar--start { left: 0.5rem; }
  .wb-bar--end { right: 0.5rem; z-index: 3; }

  .wb-pill {
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 3px;
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--surface);
    box-shadow: var(--shadow-float);
    pointer-events: auto;
  }
  .wb-pill :global(:is(button, summary):focus-visible),
  .wb-panel :global(:is(button, summary):focus-visible) { outline-offset: -2px; }
  .wb-anchor { position: relative; }

  .wb-btn--text {
    min-width: 3.25rem;
    padding-inline: 0.375rem;
    font-variant-numeric: tabular-nums;
  }

  .wb-swatch {
    width: 20px;
    height: 20px;
    flex: none;
    border-radius: 50%;
    border: 1px solid var(--control-line);
    background: var(--wb-ink);
    transition: background-color var(--duration-fast) var(--ease-out);
  }

  .wb-swatch--mixed { background: none; }

  .wb-panel {
    --menu-from: 0.25rem;
    top: auto;
    left: auto;
    right: 0;
    bottom: calc(100% + 0.375rem);
    width: 19rem;
    min-width: 0;
    max-height: calc(var(--wb-stage-h, 70dvh) - var(--wb-docked) - 1.5rem);
    margin: 0;
    gap: 0.75rem;
    padding: 0.75rem;
    overflow-y: auto;
    overscroll-behavior: contain;
    text-align: left;
  }
  .wb-field { min-width: 0; }
  .wb-legend {
    display: block;
    margin-bottom: 0.25rem;
  }
  .wb-colors {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 2px;
  }
  .wb-color {
    width: 100%;
    min-width: 0;
  }
  .wb-color::before {
    content: '';
    width: 1.25rem;
    height: 1.25rem;
    border-radius: 50%;
    border: 1px solid var(--control-line);
    background: var(--wb-swatch);
    transition: scale var(--duration-spring) var(--ease-spring);
  }
  .wb-color[aria-pressed="true"]::before { scale: 1.2; }
  .wb-seg {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 2px;
  }
  .wb-seg .wb-btn { width: 100%; min-width: 0; }
  .wb-seg :global(.wb-sample) { color: var(--wb-ink); }
  .wb-panel :global(.wb-more) { gap: 0.75rem; }

  .wb-hint {
    position: absolute;
    inset: 0;
    display: grid;
    align-content: center;
    justify-items: center;
    gap: 0.5rem;
    padding-inline: 1.5rem;
    color: var(--muted);
    text-align: center;
    text-wrap: balance;
    pointer-events: none;
    animation: wb-hint-in var(--duration-base) var(--ease-out);
    transition: opacity var(--duration-base) var(--ease-out), visibility var(--duration-base);
  }
  .wb-hint--gone { opacity: 0; visibility: hidden; }
  .wb-hint p { margin: 0; }
  @keyframes wb-hint-in {
    from { opacity: 0; }
  }
  .wb-hint__keys {
    display: none;
    gap: 1.25rem;
    font-size: 0.75rem;
    line-height: 1rem;
  }
  .wb-hint kbd {
    margin-right: 0.125rem;
    font-family: var(--font-mono);
    color: var(--text);
  }

  .wb-notice {
    width: min(30rem, 100%);
    align-items: center;
    padding-block: 0.375rem;
    padding-right: 0.375rem;
    border: 1px solid currentColor;
    box-shadow: var(--shadow-float);
    pointer-events: auto;
    animation: wb-notice-in var(--duration-base) var(--ease-out);
  }
  .wb-notice.status--ok { border-color: var(--accent-line); }
  .wb-notice__text { flex: 1; min-width: 0; }
  .wb-notice :global(button) { flex: none; }
  .wb-notice__close { --btn-fg: currentColor; }
  @keyframes wb-notice-in {
    from { opacity: 0; transform: translateY(0.25rem); }
  }

  .wb-dock-wrap {
    position: absolute;
    left: 0.5rem;
    right: 0.5rem;
    bottom: 0.5rem;
    display: grid;
    justify-items: center;
    gap: 0.5rem;
    pointer-events: none;
    z-index: 2;
  }
  .wb-tools {
    position: relative;
    display: grid;
    justify-items: center;
    gap: 0.375rem;
    max-width: 100%;
  }
  .wb-row { animation: wb-notice-in var(--duration-menu) var(--ease-out); }

  .wb-tool__art {
    display: grid;
    transition: transform var(--duration-spring) var(--ease-spring);
  }
  .wb-tool__art :global(.icon) { grid-area: 1 / 1; }
  .wb-tool--ink { position: relative; }
  .wb-tool--ink::after {
    content: '';
    position: absolute;
    left: 50%;
    bottom: 8px;
    width: var(--wb-nib);
    height: var(--wb-nib);
    border-radius: 50%;
    outline: 1px solid color-mix(in srgb, var(--wb-ink) 60%, var(--text));
    background: var(--wb-ink);
    translate: -50% 50%;
    scale: 0;
    transition: scale var(--duration-spring) var(--ease-spring), background-color var(--duration-fast) var(--ease-out), width var(--duration-spring) var(--ease-spring), height var(--duration-spring) var(--ease-spring);
  }
  .wb-tool--ink[aria-pressed="true"] .wb-tool__art { transform: translateY(-5px); }
  .wb-tool--ink[aria-pressed="true"]::after { scale: 1; }
  .wb-tool :global(.wb-tip) {
    color: var(--wb-ink);
    opacity: 0;
    clip-path: inset(50% 0 0 0);
    transition: opacity var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
  }
  .wb-tool[aria-pressed="true"] :global(.wb-tip) { opacity: 1; }
  .wb-tool :global(.wb-tip--draw) { clip-path: polygon(0 32%, 68% 100%, 0 100%); }
  .wb-tool :global(.wb-tip--highlight) { clip-path: inset(82% 0 0 0); }
  .wb-tool :global(:is(.wb-tip--arrow, .wb-tip--line)) { clip-path: polygon(15% 0, 100% 0, 100% 85%); }

  .wb-ink { margin-left: 9px; }
  .wb-ink::before {
    content: '';
    position: absolute;
    left: -6px;
    top: 0;
    bottom: 0;
    width: 1px;
    background: var(--line);
    pointer-events: none;
  }
  .wb-ink { position: relative; }
  .wb-ink[aria-expanded="true"] { background: var(--hover); }
  .wb-ink__sample { display: none; color: var(--wb-ink); }

  .wb-cursor {
    position: absolute;
    left: 0;
    top: 0;
    display: flex;
    align-items: flex-start;
    gap: 2px;
    pointer-events: none;
    z-index: 1;
    transition: transform var(--duration-base) linear;
    will-change: transform;
  }
  .wb-cursor path {
    fill: var(--wb-peer);
    stroke: var(--bg);
  }
  .wb-cursor__name {
    margin-top: 14px;
    padding: 1px 6px 1px 9px;
    border-radius: var(--radius-md);
    border: 1px solid var(--line);
    background: var(--bg);
    box-shadow: inset 3px 0 0 var(--wb-peer);
    color: var(--text);
    font-size: 0.75rem;
    font-weight: 600;
    white-space: nowrap;
  }
  @media (prefers-reduced-motion: reduce) {
    .wb-cursor { transition: none; }
  }

  .wb-chat-trigger[aria-expanded="true"] {
    --btn-fg: var(--accent-strong);
    border-color: var(--accent-line);
    background: var(--accent-weak);
  }
  .wb-chat-badge {
    position: absolute;
    top: -6px;
    right: -6px;
    pointer-events: none;
  }
  .wb-chat {
    position: absolute;
    top: calc(var(--wb-bar) + 1rem);
    right: 0.5rem;
    width: min(18rem, calc(100% - 1rem));
    max-height: min(20rem, calc(100% - var(--wb-bar) - var(--wb-docked) - 2rem));
    display: flex;
    flex-direction: column;
    z-index: 4;
    overflow: hidden;
  }
  .wb-chat__list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.75rem;
  }
  .wb-chat__log {
    gap: 0.125rem;
    padding: 0.5rem 0.5rem 0;
  }
  .wb-chat__log--empty {
    padding: 0;
  }
  .wb-chat__msg {
    display: grid;
    justify-items: start;
    gap: 0.125rem;
    max-width: 88%;
    align-self: flex-start;
  }
  .wb-chat__msg--first:not(:first-child) {
    margin-top: 0.375rem;
  }
  .wb-chat__msg--mine {
    align-self: flex-end;
  }
  .wb-chat__text {
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
    min-width: 0;
    padding: 0.25rem 0.625rem;
    border-radius: var(--radius-lg);
    background: var(--line-soft);
    font-size: 0.875rem;
    line-height: 1.45;
    color: var(--text);
    overflow-wrap: anywhere;
  }
  .wb-chat__msg--mine .wb-chat__text {
    background: var(--accent-weak);
  }
  .wb-chat__name {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem;
    padding-inline: 0.125rem;
    font-size: 0.75rem;
    font-weight: 500;
    color: var(--muted);
  }
  .wb-chat__name .wb-key-btn { padding-inline: 0.5rem; }
  .wb-chat__swatch {
    width: 0.625rem;
    height: 0.625rem;
    flex: none;
    box-sizing: border-box;
    border-radius: 50%;
    border: 1px solid var(--line);
  }
  .wb-chat__timer {
    flex: none;
    font-size: 0.75rem;
    font-weight: 500;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  :global(.wb-key-mark) {
    flex: none;
    margin-left: 4px;
    color: var(--warn);
    vertical-align: -3px;
  }
  .wb-chat__form {
    display: grid;
    align-items: center;
    padding: 0.5rem;
  }
  .wb-chat__input {
    grid-area: 1 / 1;
    padding-right: 2.75rem;
  }
  .wb-chat__send {
    --btn-fg: var(--accent);
    grid-area: 1 / 1;
    justify-self: end;
    margin-right: 0.25rem;
  }

  @container (min-width: 640px) {
    @media (pointer: fine) {
      .wb-hint__keys { display: flex; }
    }
  }
  @container (max-width: 639px) {
    .wb-pill.wb-zoom { display: none; }
    .wb-panel,
    .wb-chat { --wb-docked: 7rem; }
    .wb-panel { max-height: calc(var(--wb-stage-h, 70dvh) - var(--wb-bar) - var(--wb-docked) - 1rem); }

    .wb-notice { flex-wrap: wrap; }
    .wb-notice__text { flex-basis: 60%; }
    .wb-notice .wb-notice__act { order: 1; flex: 1 1 100%; }

    .wb-tools {
      width: min(100%, 28rem);
      justify-items: stretch;
    }
    .wb-tools .wb-btn { width: 100%; min-width: 0; }
    .wb-row {
      display: grid;
      grid-auto-flow: column;
      grid-auto-columns: minmax(0, 1fr);
    }
    .wb-dock {
      display: grid;
      grid-template-columns: repeat(7, minmax(0, 1fr));
    }
    .wb-ink {
      grid-column: 7;
      grid-row: 1 / 3;
      height: 100%;
      flex-direction: column;
      gap: 0.75rem;
      margin: 0;
    }
    .wb-ink::before { left: -1.5px; }
    .wb-ink .wb-swatch { width: 24px; height: 24px; }
    .wb-ink__sample { display: grid; width: 32px; }
    .wb-ink__sample :global(.wb-sample) { width: 100%; height: auto; overflow: visible; }

    .wb-panel {
      left: 0;
      width: auto;
      max-width: none;
      gap: 0.5rem;
      padding: 0.5rem;
    }
    .wb-panel > .wb-field > .wb-legend {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    .wb-panel :global(.more > summary) { margin-inline: -0.25rem 0; padding-left: 0.25rem; }
  }
  @container (max-width: 339px) {
    .wb-dock-wrap { left: 3px; right: 3px; }
    .wb-tools .wb-pill { gap: 0; padding: 2px; }
  }

  .wb-ready {
    position: absolute;
    top: 0.5rem;
    left: 50%;
    max-width: calc(100% - 1rem);
    padding-left: 0.75rem;
    white-space: nowrap;
    transform: translateX(-50%);
    animation: wb-ready-in var(--duration-base) var(--ease-out);
    z-index: 2;
  }
  .wb-ready__text {
    margin-right: 0.5rem;
    font-size: 0.875rem;
    font-weight: 500;
  }
  @keyframes wb-ready-in {
    from { opacity: 0; transform: translate(-50%, -0.5rem); }
  }
  @media (prefers-reduced-motion: reduce) {
    .wb-ready { animation: none; }
  }
  @container (max-width: 1000px) {
    .wb-ready { top: calc(var(--wb-bar) + 1rem); }
  }
  .wb-ready :global(button) { flex: none; }
  @container (max-width: 420px) {
    .wb-ready { padding-left: 3px; }
    .wb-ready__text {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
  }
  @container (max-width: 639px) {
    .wb-invite { width: 2.5rem; padding: 0; }
    .wb-invite__text {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  }
  @media (pointer: coarse) {
    @container (max-width: 639px) {
      .wb-invite { width: 2.75rem; }
    }
  }
  .wb-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding: 0.25rem 0.5rem;
    border-top: 1px solid var(--line-soft);
    font-size: 0.75rem;
    line-height: 1rem;
    color: var(--muted);
  }
  .wb-footer .btn-sm { font-size: 0.75rem; }
  .wb-footer__start {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
  }
  .wb-state {
    display: grid;
    place-items: center;
    width: 16px;
    height: 16px;
    flex: none;
  }

  .wb-link-dot {
    width: 8px;
    height: 8px;
    flex: none;
    border-radius: 50%;
    background: var(--accent);
  }

  .wb-avatar {
    width: 24px;
    height: 24px;
    box-sizing: border-box;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    overflow: hidden;
    background-color: var(--surface-2);
    border: 2px solid var(--surface);
  }
  .wb-avatar--warn { border-color: var(--warn); }
  .wb-people-trigger {
    padding-block: 0;
    padding-inline: 0.25rem;
  }
  .wb-people-trigger[aria-expanded="true"] { background: var(--surface-2); }
  .wb-faces { display: flex; }
  .wb-faces > * + * { margin-inline-start: -0.375rem; }
  .wb-faces__more {
    display: inline-flex;
    font-family: var(--font-mono);
  }
  .wb-people-trigger :global(.wb-alarm--warn) { color: var(--warn); }
  .wb-people-trigger :global(.wb-alarm--danger) { color: var(--danger); }

  .wb-room {
    min-width: 0;
    gap: 0.375rem;
    padding-inline: 0.375rem;
    color: var(--text);
    font-family: var(--font-mono);
    font-weight: 400;
  }
  .wb-room__name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .wb-room :global(.morph) { color: var(--muted); }
  .wb-room :global(.morph--done) { color: var(--accent); }
  .wb-says {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .wb-says__short { display: none; }
  .wb-says--lost,
  .wb-says--warn { color: var(--warn); font-weight: 500; }
  .wb-says--back { color: var(--accent-strong); font-weight: 500; }
  .wb-fill {
    flex: none;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .wb-lock__text { display: grid; justify-items: start; }
  .wb-lock__text > * { grid-area: 1 / 1; transition: opacity var(--duration-fast) var(--ease-out); }
  .wb-lock__off { opacity: 0; }

  @media (max-width: 639px) {
    .wb-says__long { display: none; }
    .wb-says__short { display: inline; }
  }
  @media (max-width: 479px) {
    .wb-room--away,
    .wb-says__quiet { display: none; }
    .wb-lock { width: 2rem; padding: 0; }
    .wb-lock__text { display: none; }
  }
  @media (max-width: 479px) and (pointer: coarse) {
    .wb-lock { width: 2.75rem; }
  }

  @media (forced-colors: active) {
    .wb-swatch,
    .wb-color::before,
    .wb-chat__swatch,
    .wb-avatar,
    .wb-link-dot {
      forced-color-adjust: none;
    }
    .wb-chat-trigger[aria-expanded="true"],
    .wb-people-trigger[aria-expanded="true"] {
      forced-color-adjust: none;
      border-color: Highlight;
      background: Highlight;
      color: HighlightText;
    }
  }
</style>
