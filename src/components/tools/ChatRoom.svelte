<script lang="ts">
  import LockIcon from '../ui/LockIcon.svelte';
  import Reel from '../ui/Reel.svelte';
  import { hop, pixelReveal, pulse } from '../../lib/motion';
  import { haptic } from '../../lib/haptics';
  import { Button, Dialog, DialogButton, List, ListItem, MenuList, MenuListItem, Message, Popover, Progressbar, Sheet } from 'konsta/svelte';
  import {
    CLOCK_SKEW_MS, PREVIEW_MEMORY, PreviewBudget, ROW_MEMORY, SEND_PREVIEW_REQUESTS, MESSAGE_MAX_AGE_MS, LIVE_SYNC_BURNS, LIVE_SYNC_MESSAGES, PREVIEW_BACKLOG, AnswerQueue, BurnedIds, ConnectionClients, JoinChallenge, LiveSyncInbox, LiveSyncScheduler, RelayBudget, type AnswerLane,
    autoPreviewAllowed, claimedClient, isContent, liveExpiry, messageTime, messageTtl, planSyncBatches, previewTransferBytes, previewableImage, relayedContentOk, rowCost,
    screenSyncItems, signedTextOk, speaksForClient, stampPayload, syncPauseMs, validPayload,
  } from '../../lib/chatProtocol';
  import {
    Absences,
    MEMBER_LEAVE_GRACE_MS,
    PRESENCE_ROUND_MS,
    RETURN_WORD_MS,
    announcedGone,
    isDuplicateMemberNotice,
    memberEventId,
    shouldSuppressJoin,
    stillAnnounced,
    type MemberNotice,
  } from '../../lib/chatMemberEvents';
  import { padPayload, SIGNATURE_BYTES } from '../../lib/padding';
  import { bindLabel, keepRoomIdentity, labelSettled, loadRoomIdentity, noteLabel, loadTrustTable, saveTrustTable, type TrustTable } from '../../lib/chatIdentity';
  import { ForwardSecrecySession, PENDING, validEphemeralKey, type FsMember } from '../../lib/chatRatchet';
  const joinChallenge = new JoinChallenge();
  let roomIdentity: SigningIdentity | null = null;
  async function signForRoom(payload: Record<string, unknown>, pad: boolean): Promise<string> {
    if (!roomIdentity) throw new Error('No room identity');
    const stamped = stampPayload(JSON.stringify(payload), channelId);
    return signPayload(roomIdentity, pad ? padPayload(stamped, SIGNATURE_BYTES) : stamped);
  }
  // Padding hides how long a payload is before it is sealed under the room key.
  const encryptMessage = async (key: CryptoKey, text: string) => sealMessage(key, await signForRoom(JSON.parse(text), true));
  import { randomIndex } from "../../lib/random";
  import { roomSecret, safeColor, ReplayWindow, CappedSet, overflow, type RoomSecret } from "../../lib/roomAccess";
  import { newAlias, parseAlias, aliasWire, aliasKey, aliasName, aliasColor, aliasGradient, gradientFor, parseNickname, nicknameKey, loadLabel, saveLabel, takeChosenLabel, NICKNAME_RE, type Alias } from "../../lib/alias";
  let accessToken = "";
  let channelId = "";
  const replay = new ReplayWindow();
  import { newPresenceState, presenceDeparture } from '../../lib/chatPresence';
  import { dropLockPass, readLockPass, saveLockPass } from '../../lib/roomLock';
  import { ToggleQueue } from '../../lib/toggleQueue';
  import { onMount, onDestroy, tick as settled } from 'svelte';
  import PartySocket from 'partysocket';
  import {
    roomMessageKey,
    encryptMessage as sealMessage, decryptMessage, arrayToB64url,
    safetyNumber, keyCode,
    roomForwardSecret, forwardLocalKey, sealLocal, openLocal,
  } from '../../lib/chatCrypto';
  import { idNonce, idTag, ownedId, ownsId, signPayload, signerTag, verifyPayload, type SigningIdentity } from '../../lib/roomSignature';
  import { encryptDataWithKey, decryptData } from '../../lib/fileCrypto';
  import { isKeyEnvelope } from '../../lib/keyEnvelope';
  import { uploadFirstParty, sendWithUploadPass } from '../../lib/firstPartyUpload';
  import { decryptSendBlob, downloadFirstSource, downloadSources, isSendUrl, prepareSendUpload } from '../../lib/sendClient';
  import { getWipeEpoch, isWipeInProgress, watchDeviceWipe, wipedSince, wipeRoomStorage, type WipeStage } from '../../lib/appWipe';
  import { dropForgottenPassword, dropRecordsOf, noteKeptPassword, notePasswordFromLink, vouchForPassword, watchRoomForgotten } from '../../lib/roomVault';
  import { isAppLocked } from '../../lib/appLock';
  import { MAX_SINGLE_UPLOAD_BYTES, FIRST_PARTY_ENVELOPE_LIMIT, SEND_ENVELOPE_LIMIT } from '../../lib/httpLimits';
  import {
    TransferMeter,
    formatTransferLine,
    transferRatio,
    type TransferSnapshot,
  } from '../../lib/transferProgress';
  import { t, tApp } from '../../lib/t';
  import Icon from '../Icon.svelte';
  import { menu } from '../ui/menu';
  import Modal from '../Modal.svelte';
  import ProgressPulse from '../ProgressPulse.svelte';
  import SaveRoomButton from './SaveRoomButton.svelte';
  import RoomInviteCard from './RoomInviteCard.svelte';
  import { inviteText } from '../../lib/inviteText';
  import CopyButton from '../CopyButton.svelte';
  import { takeRoomKeyFromHash, withRoomKey } from '../../lib/roomLinkKey';
  import { normalizeChatMode, chatModeTtlSeconds, chatModeKeepsHistory, formatDuration, parseBurnSuffix, roomPasswordOk, configStamp, roomLookup, type ChatMode } from '../../lib/chatRoomSettings';
  import { parseMarkdown, plainSnippet, revealSpoilers } from '../../lib/chatMarkdown';
  import { ReactionBook, REACTION_EMOJI, validMessageRef, type ReactionEmoji } from '../../lib/chatReactions';
  import { longPress } from '../../lib/longPress';
  import { buildMicChain } from '../../lib/micChain';
  import { swipeReply } from '../../lib/swipeReply';
  import { dropWithdrawal, forgetPushRoom, loadPushRevocationInfo, pushTagFor, rememberPushRoom, storePushRevocationInfo, subscribeForPush } from '../../lib/pushClient';
  import { zoomPan } from '../../lib/zoomPan';
  import ChatMembers from './ChatMembers.svelte';
  import { NotificationBurst, loadNotifyPref, saveNotifyPref, titleWithUnread } from '../../lib/chatAttention';
  import {
    SCHEDULE_PRESETS,
    formatScheduleAt,
    readSealedDrafts,
    scheduleAt,
    validSendAt,
    writeSealedDrafts,
    type ScheduledDraft,
  } from '../../lib/chatSchedule';
  import { readSealedOutbox, writeSealedOutbox, type OutboxEntry } from '../../lib/chatOutbox';
  import ChatMessageActions from './ChatMessageActions.svelte';
  import ChatReactions from './ChatReactions.svelte';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import ChatQuote from './ChatQuote.svelte';
  import ChatVoiceMessage from './ChatVoiceMessage.svelte';
  import ChatComposer from './ChatComposer.svelte';
  import EmojiPicker from './EmojiPicker.svelte';
  import { mountCallPip } from './callPipWindow.svelte';
  import ChatCall from './ChatCall.svelte';
  import { formatClock, validVoiceDuration, voicePeaks, voiceFileName, voiceTypeOf, type VoiceRecording } from '../../lib/voiceMessage';
  import { buildChatHistoryExport, chatHistoryExportJson, chatHistoryFileName } from '../../lib/chatHistoryExport';
  import { ANSWER_WINDOW_MS, MAX_GREETINGS_PER_WINDOW, MAX_JOINS_PER_WINDOW, MAX_KEY_REQUESTS_PER_WINDOW, MAX_OFFERS_PER_WINDOW, MediaKeySchedule, RateWindow, admitCallClient, createCallKeyPair, deriveWrapKey, isCallPublicKey, isMediaKeyId, mediaKeyContext, unwrapMediaKey, hideVoiceActivity, wrapMediaKey, type CallKeyPair, type MediaKey } from '../../lib/callCrypto';
  import { createKemKeyPair, kemOpen, kemSeal, validKemCiphertext, validKemKey, type KemKeyPair, type KemSeal } from '../../lib/hybridKem';
  import { CallFrameEncryption, frameTransformMode } from '../../lib/callTransform';
  import {
    appShotsEnabled,
    shotChatMessages,
    shotMaterialChatMessages,
    shotMaterialReactions,
    SHOT_CHAT_ROOM_MATERIAL,
    shotMembers,
    shotReactions,
    SHOT_SIGNER,
  } from '../../lib/appStoreShots';

  export let locale = 'en';
  export let roomId = '';
  export let partyHost = '';
  export let appMode = false;
  export let roomLabel = '';
  export let onOpenBoardApp: ((roomId: string, password: string) => void) | undefined = undefined;
  export let onExitApp: (() => void) | undefined = undefined;
  export let onSavedPassword: (() => Promise<string | null>) | undefined = undefined;
  export let savedPasswordReady = false;
  export let onPasswordAccepted: ((password: string) => void) | undefined = undefined;
  export let onForgotten: (() => void) | undefined = undefined;
  export let onRoomSaved: (() => void) | undefined = undefined;
  export let appAway = false;
  export let onNotice: ((message: string) => void) | undefined = undefined;
  export let onConnStatus: ((status: 'connected' | 'connecting' | 'loading' | 'offline') => void) | undefined = undefined;
  export let requestReconnect = () => {};
  export let requestCall: () => void = () => {};
  export let requestHangup: () => void = () => {};
  export let notifyIntent: boolean | null = null;
  export let onNotifyIntent: (on: boolean) => void = () => {};
  export let onRoomMode: ((mode: ChatMode) => void) | undefined = undefined;
  export let requestRoomMenu: () => void = () => {};
  export let requestRoomInfo: () => void = () => {};
  export let onShareApp: (() => void) | undefined = undefined;
  export let appCallState = { ready: false, joining: false, active: false };
  export let onOverlayChange: ((open: boolean) => void) | undefined = undefined;
  export let closeOverlay: () => boolean = () => false;

  export let dict: Record<string, string>;

  type Message = {
    id: string;
    text: string;
    sender: string;
    initials: string;
    color: string;
    alias?: Alias;
    nick?: string;
    mine: boolean;
    time: number;
    ttl: number;
    remaining: number;
    file?: ChatFile;
    fileError?: boolean;
    fileData?: { data: Uint8Array; name: string };
    preview?: { type: 'image' | 'text'; url?: string; text?: string; expanded?: boolean; width?: number; height?: number };
    previewState?: 'loading' | 'ready' | 'failed';
    revealed?: boolean;
    once?: boolean;
    whiteboard?: WhiteboardInvite;
    pk?: string;
    /** Who sent or passed it on, or 'local' for what this browser kept. */
    via?: string;
    keyWarning?: boolean;
    signed?: string;
    replyTo?: string;
    pending?: boolean;
    unacked?: boolean;
    slow?: boolean;
    failed?: boolean;
    notice?: MemberNotice;
  };

  type ChatFile = { name: string; size: number; urls: string[]; key: string; voice?: true; duration?: number; peaks?: number[] };

  type Member = {
    pk: string;
    key: string;
    name: string;
    initials: string;
    color: string;
    alias?: Alias;
    trusted: boolean;
    renamedAt?: number;
    safety: string;
    code: string;
  };

  type ChatRoomMode = ChatMode;

  type RoomConfig = {
    mode: ChatRoomMode;
    authMode: 'password';
    createdAt: number;
    v?: 3;
  };

  type ChatPayload = {
    type?: string;
    id?: string;
    roomId?: string;
    password?: string;
    text?: string;
    alias?: [number, number, number];
    nick?: string;
    ttl?: number;
    file?: ChatFile;
    createdAt?: number;
    replyTo?: string;
    target?: string;
    emoji?: ReactionEmoji;
    remove?: true;
    once?: true;
    kind?: 'joined' | 'left' | 'renamed';
    name?: string;
    from?: string;
    to?: string;
  };

  type ServerEnvelope = {
    type: 'message';
    id?: string;
    payload: string;
    createdAt?: number;
    from?: string;
  };

  type LocalHistoryEnvelope = { type: 'message'; id: string; v: 3; sealed: string; createdAt?: number };

  type Origin = 'local' | 'sync' | null;
  type ProcessContext = {
    fromHistory: boolean;
    origin: Origin;
    createdAt?: number;
    wire?: string;
    signed?: string;
    fsSender?: string;
    conn?: string;
    signer?: string;
    /** The member who passed on a synced item. */
    via?: string;
  };
  type Signer = { id: string; ed: string };

  type WhiteboardInvite = {
    roomId: string;
    password: string;
    sender: string;
    color: string;
    alias?: Alias;
    createdAt: number;
  };

  type CallMode = 'audio' | 'video';

  type CallPeer = {
    id: string;
    name: string;
    initials: string;
    color: string;
    alias?: Alias;
    pc: RTCPeerConnection;
    audioTransceiver: RTCRtpTransceiver | null;
    videoTransceiver: RTCRtpTransceiver | null;
    audioSender: RTCRtpSender | null;
    videoSender: RTCRtpSender | null;
    stream: MediaStream | null;
    state: RTCPeerConnectionState;
    iceState: RTCIceConnectionState;
    muted: boolean;
    cameraOff: boolean;
    screenSharing: boolean;
    makingOffer: boolean;
    needsRenegotiation: boolean;
    restartTimer?: ReturnType<typeof setTimeout>;
    restartAttempts: number;
    lastRestartAt: number;
    volume: number;
    audioMuted: boolean;
    audioLevel: number;
    speaking: boolean;
    mediaPub?: string;
    mediaKem?: string;
    sharedKeyId?: number;
    keyTicket: number;
  };

  type CallSignal = {
    type: 'call-signal';
    action: 'join' | 'presence' | 'offer' | 'answer' | 'ice' | 'leave' | 'media' | 'restart' | 'media-key' | 'media-key-request';
    callId: string;
    from: string;
    fromAlias?: [number, number, number];
    fromNick?: string;
    to?: string;
    mode?: CallMode;
    reply?: boolean;
    sdp?: RTCSessionDescriptionInit;
    candidate?: RTCIceCandidateInit;
    audio?: boolean;
    video?: boolean;
    screen?: boolean;
    pub?: string;
    kem?: string;
    keyId?: number;
    wrapped?: string;
    e?: string;
  };

  type TurnConfig = {
    iceServers?: RTCIceServer[];
    turnReady?: boolean;
    ttl?: number;
    expiresAt?: number;
  };

  type ActiveCallNotice = {
    from: string;
    name: string;
    color: string;
    alias?: Alias;
  };

  type ServerQuality = 'unknown' | 'good' | 'fair' | 'poor' | 'offline';
  type RelayProvider = 'encrypt-1' | 'cloudflare' | 'metered' | 'turn' | 'unknown';

  type RelayRoute = {
    provider: RelayProvider;
    name: string;
    host: string;
    location: string;
    protocol: string;
  };

  type RelayStatsSnapshot = {
    rttMs: number | null;
    url: string;
    protocol: string;
    connected: boolean;
    pairState: string;
    nominated: boolean;
    localCandidateType: string;
    remoteCandidateType: string;
  };

  type CallDebugEvent = {
    time: number;
    label: string;
    data: Record<string, unknown>;
  };

  type CallFullscreenTarget = {
    source: 'local' | 'peer';
    peerId?: string;
  };

  type CallFullscreenMedia = {
    name: string;
    stream: MediaStream;
    isScreen: boolean;
  };

  type AudioLevelTarget = 'local' | 'peer';

  type AudioLevelMonitor = {
    context: AudioContext;
    analyser: AnalyserNode;
    source: MediaStreamAudioSourceNode;
    data: Uint8Array;
    frame: number;
    trackId: string;
    target: AudioLevelTarget;
    peerId?: string;
    speaking: boolean;
    lastUiAt: number;
    level: number;
    heardAt: number;
  };

  let ws: PartySocket | null = null;
  let netOffline = false;
  let lightbox: { url: string; name: string } | null = null;
  let lightboxEl: HTMLDivElement | undefined;
  let lightboxOpener: HTMLElement | null = null;
  function openLightbox(url: string, name = '') {
    lightboxOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    lightbox = { url, name };
    window.addEventListener('keydown', onLightboxKey);
    requestAnimationFrame(() => requestAnimationFrame(() => lightboxEl?.focus()));
  }
  function saveLightboxImage() {
    if (!lightbox) return;
    const a = document.createElement('a');
    a.href = lightbox.url;
    a.download = lightbox.name || 'image';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  function closeLightbox() {
    const opener = lightboxOpener;
    lightboxOpener = null;
    lightbox = null;
    if (typeof window === 'undefined') return;
    window.removeEventListener('keydown', onLightboxKey);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      if (opener && opener !== document.body && opener.isConnected) opener.focus();
      else document.querySelector<HTMLElement>('.chat-preview-img-btn')?.focus();
    }));
  }
  function onLightboxKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      closeLightbox();
    }
  }
  let lastConnStatus = '';
  function reportConn() {
    const st = netOffline
      ? 'offline'
      : connected || needsPassword
        ? 'connected'
        : (cryptoKey && !checkingRoom && !(verifying && !everVerified))
          ? 'connecting'
          : 'loading';
    if (st !== lastConnStatus) { lastConnStatus = st; onConnStatus?.(st); }
  }
  $: if (connected !== undefined || netOffline !== undefined || cryptoKey || needsPassword || checkingRoom || verifying || everVerified) reportConn();
  requestReconnect = () => {
    try { ws?.reconnect(); } catch {}
  };
  requestCall = () => { closeHeaderMenu(); void startCall(); };
  requestHangup = () => { if (callActive) void endCall(true); };
  requestRoomMenu = () => { headerMenuOpen = !headerMenuOpen; membersOpen = false; burnConfirmMsg = null; profileOpen = false; };
  requestRoomInfo = () => { membersOpen = !membersOpen; burnConfirmMsg = null; headerMenuOpen = false; };
  closeOverlay = () => {
    if (lightbox) { closeLightbox(); return true; }
    if (emojiTarget) { closeEmoji(); return true; }
    if (actionMenuFor) { actionMenuFor = null; return true; }
    if (composerMenuOpen) { composerMenuOpen = false; return true; }
    if (headerMenuOpen) { headerMenuOpen = false; return true; }
    if (profileOpen) { profileOpen = false; return true; }
    if (callSettingsOpen) { callSettingsOpen = false; return true; }
    if (membersOpen) { membersOpen = false; nameEditing = false; return true; }
    if (inviteOpen) { inviteOpen = false; return true; }
    if (activeCallNotice && !callActive) { dismissCallNotice(); return true; }
    return false;
  };
  const onNetChange = () => {
    const was = netOffline;
    netOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    if (was && !netOffline) try { ws?.reconnect(); } catch {}
    reportConn();
  };
  const isIosDevice = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  // iOS may background the page without tearing the JS context down. We close the socket while
  // hidden so a stale connection does not linger as a ghost member, then join again on return.
  // Pause follows document.hidden only — pagehide alone must not sticky-block rejoining.
  let socketPaused = false;
  let disconnectedAt = 0;
  const noteSocketGone = () => { if (!disconnectedAt) disconnectedAt = Date.now(); };
  const onPageHide = () => {
    // Keep signaling up for an active call — iOS fires pagehide for Control Center /
    // permission sheets, and closing here dropped ICE restarts and camera renegotiation.
    if (callActive) return;
    noteSocketGone();
    try { ws?.close(1000, 'pagehide'); } catch {}
  };
  const onPageShow = () => {
    if (!isIosDevice()) return;
    socketPaused = typeof document !== 'undefined' && document.hidden;
    if (!socketPaused) try { ws?.reconnect(); } catch {}
  };
  const onViewportResize = () => { if (stickToBottom) scrollToBottom(true); };
  let cryptoKey: CryptoKey | null = null;
  let alias: Alias = newAlias();
  let nickname: string | null = null;
  let identity = { name: nickname || aliasName(dict, alias), color: aliasColor(alias) };

  function myLabelKey(): string {
    return nickname ? nicknameKey(nickname) : aliasKey(alias);
  }

  // A sender is named only by a validated alias or nickname; free-form names and colors would let a member pass as someone else.
  function senderInfo(p: any) {
    const nick = parseNickname(p?.nick ?? p?.fromNick) ?? undefined;
    const al = parseAlias(p?.alias ?? p?.fromAlias) ?? undefined;
    const name = nick || (al ? aliasName(dict, al) : t(dict, 'chat.guest'));
    const color = al ? aliasColor(al) : safeColor(null);
    const key = nick ? nicknameKey(nick) : al ? aliasKey(al) : name;
    return { name, color, alias: al, nick, initials: getInitials(name), key };
  }
  let messages: Message[] = [];
  $: youAre = t(dict, 'chat.empty.you').split('{name}');
  $: threadEmpty = !messages.some((m) => m.sender);
  let inputText = '';
  let connected = false;
  let verified = false;
  let verifying = false;
  let everVerified = false;
  let checkingRoom = false;
  let needsPassword = false;
  let passwordInput = '';
  let passwordError = '';
  type Typer = { id: string; sender: string; color: string; alias?: Alias; until: number };
  const TYPING_HOLD_MS = 6000;
  const TYPING_PING_MS = 2500;
  let typers: Typer[] = [];
  let typingSweep: ReturnType<typeof setTimeout> | undefined;
  function sweepTypers() {
    clearTimeout(typingSweep);
    const now = Date.now();
    const live = typers.filter((x) => x.until > now);
    if (live.length !== typers.length) typers = live;
    if (live.length) typingSweep = setTimeout(sweepTypers, Math.max(120, Math.min(...live.map((x) => x.until)) - now + 20));
  }
  function typingFade(_node: Element, { duration = 180 } = {}) {
    return { duration, css: (k: number) => `opacity:${k};transform:translateY(${(1 - k) * 4}px)` };
  }
  function dropTyper(id: string) {
    if (typers.some((x) => x.id === id)) typers = typers.filter((x) => x.id !== id);
  }
  let blurred = false;
  $: appAway = blurWhenAway && blurred;
  let roomConfig: RoomConfig = { mode: 'live', authMode: 'password', createdAt: 0, v: 3 };
  let pendingRoomConfig: RoomConfig | null = null;
  let weakOk = false;
  let localHistoryKey = '';
  let localHistoryLoaded = false;
  const seenMessageIds = new CappedSet<string>(50_000);
  let destroyed = false;
  let dropped = false;
  let keepsRecords = true;
  // What the room would have in storage, kept in memory while it is forgotten in case it is saved again.
  let heldHistory: LocalHistoryEnvelope[] | null = null;
  let heldBurns: StoredBurn[] | null = null;
  let heldPass: string | undefined;

  // Whoever is inside a locked room has to be able to come back, also after the room was forgotten here.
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

  function mayStore(): boolean {
    return keepsRecords && !isWipeInProgress();
  }

  // The room stays open after it is forgotten, but nothing it does from then on may be stored for it again.
  function stopKeepingRecords(): Promise<void> {
    if (!keepsRecords) return outboxWrite;
    // Muted while its tag and endpoint are still on record, so that the relay can be told again later.
    if (notifyOn) void toggleNotifications();
    heldHistory = readLocalHistory();
    heldBurns = readBurned(trustRoom);
    heldPass = roomPass();
    keepsRecords = false;
    clearTimeout(outboxPersistTimer);
    outboxPersistTimer = undefined;
    onForgotten?.();
    return outboxWrite;
  }

  // The page that forgot the room cannot reach the session of this one, and may not know the channel its records are under.
  async function forgottenElsewhere() {
    if (!keepsRecords) return;
    if (notifyOn) {
      notifyOn = false;
      notifyBurst.reset();
      pushEpoch++;
    }
    await stopKeepingRecords();
    await dropRecordsOf('chat', roomId, channelId ? [channelId] : []);
    sendPushMute();
  }

  function savedElsewhere() {
    if (keepsRecords) void noteKeptPassword('chat', roomId);
    else keepRecordsAgain();
  }

  // The room is saved again, or could not be forgotten: a reload has to find everything this page still knows.
  function keepRecordsAgain() {
    onRoomSaved?.();
    if (keepsRecords || isWipeInProgress()) return;
    keepsRecords = true;
    const [history, burns] = [heldHistory, heldBurns];
    heldHistory = heldBurns = null;
    if (notifyOn) {
      saveNotifyPref(localStorage, roomId, true);
      void syncPush();
    }
    if (!roomIdentity || !channelId) return;
    void keepRoomIdentity(trustRoom, roomIdentity).catch(() => {});
    saveLabel(trustRoom, { alias, nick: nickname });
    storeTrust(trustTable);
    storeVerified();
    // Another tab with the room open may have stored its own part first.
    if (burns?.length) writeBurned(trustRoom, [...readBurned(trustRoom).filter(([id]) => !burns.some((entry) => entry[0] === id)), ...burns]);
    if (history?.length) {
      const known = new Set(history.map((item) => item.id));
      const others = readLocalHistory().filter(({ id }) => !known.has(id) && !burnedIds.has(id) && !takenBack.has(id));
      writeLocalHistory([...others, ...history].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)));
    }
    if (roomLocked) saveLockPass(channelId, roomPass());
    try {
      if (acceptedPassword) sessionStorage.setItem(`chat-pw:${roomId}`, acceptedPassword);
      if (keyConfig) localStorage.setItem(`${MODE_PREFIX}${channelId}`, configStamp(keyConfig));
    } catch {}
    void noteKeptPassword('chat', roomId);
    persistOutboxNow();
    void persistScheduledDrafts();
  }
  let onlineUsers: { key: string; name: string; initials: string; color: string; alias?: Alias }[] = [];
  let uploading = false;
  let uploadSnap: TransferSnapshot | null = null;
  const uploadMeter = new TransferMeter();
  $: uploadLine = uploadSnap ? formatTransferLine(dict, t, uploadSnap) : '';
  $: uploadBar = transferRatio(uploadSnap);
  let fileError = '';
  $: if (appMode && onNotice && fileError) {
    onNotice(fileError);
    fileError = '';
  }
  let fileInputEl: HTMLInputElement | undefined;
  let sharePassword = '';
  let shareCopiedLink = false;
  let inviteOpen = false;
  let exportFlash = false;
  let exportFlashTimer: ReturnType<typeof setTimeout> | null = null;
  let clientId = '';
  let burnConfirmMsg: Message | null = null;
  let membersOpen = false;
  let headerMenuOpen = false;
  let nameEditing = false;
  let nameInputEl: HTMLInputElement | null = null;
  let unsupportedBrowser = false;
  let profileOpen = false;
  let profileEl: HTMLElement | null = null;
  let membersBtnEl: HTMLButtonElement | undefined;
  let nickInput = '';
  let previewAlias: Alias = alias;

  let nickError = '';
  $: if (nickError && (!nickInput.trim() || NICKNAME_RE.test(nickInput.trim()))) nickError = '';
  $: if (passwordError === t(dict, 'chat.errorEnterPassword') && passwordInput.trim()) passwordError = '';
  let historyReady = false;
  let clock = Date.now();
  const FILE_LIFETIME_MS = 24 * 60 * 60 * 1000;
  let callStartedAt = 0;
  let callStartKnown = false;
  const callParticipants = new Set<string>();
  let myKeyCode = '';
  let trustTable: TrustTable = {};
  let trustRoom = roomId;
  let keyConfig: RoomConfig | null = null;
  let pendingSecret: RoomSecret | null = null;
  let roomMissing = false;
  let roomFull = false;
  let roomLocked = false;
  let lockedOut = false;
  let configChanged = false;
  const members = new Map<string, Member>();
  let memberList: Member[] = [];
  let mySignerId = '';
  let fsSession: ForwardSecrecySession | null = null;
  let localKey: CryptoKey | null = null;
  let lastPresenceCount = 0;
  const presenceState = newPresenceState();
  let inbound: Promise<void> = Promise.resolve();
  let callSignals: Promise<void> = Promise.resolve();
  let wantTimer: ReturnType<typeof setTimeout> | undefined;
  let callActive = false;
  let callJoining = false;
  $: appCallState = { ready: connected && verified && !callJoining && !callActive, joining: callJoining, active: callActive };
  $: if (appMode && onNotice && callError && !callActive) { onNotice(callError); callError = ''; }
  let callError = '';
  let activeCallNotice: ActiveCallNotice | null = null;
  let callNoticeDismissed = false;
  let localStream: MediaStream | null = null;
  let callPeers: CallPeer[] = [];
  let micMuted = true;
  let cameraOff = true;
  let screenSharing = false;
  let screenTrack: MediaStreamTrack | null = null;
  let callAudioMuted = false;
  let callVolume = 1;
  let callSettingsOpen = false;
  let callChatOpen = true;
  let callMinimized = false;
  let chatBodyWidth = 0;
  $: callWide = chatBodyWidth >= 760;
  $: if (!callActive) callMinimized = false;
  $: callChatVisible = !callActive || callMinimized || (callWide && callChatOpen);

  const CALL_SPLIT_KEY = 'encrypt-call-split';
  const SPLIT_CHAT_MIN = 260;
  const SPLIT_CALL_MIN = 320;
  let chatBodyEl: HTMLDivElement | undefined;
  let splitWidth: number | null = (() => {
    try {
      const saved = Number(JSON.parse(localStorage.getItem(CALL_SPLIT_KEY) || '{}').w);
      return Number.isFinite(saved) && saved > 0 ? saved : null;
    } catch {
      return null;
    }
  })();
  $: splitShown = callActive && !callMinimized && callWide && callChatVisible;
  $: splitDefaultW = Math.min(Math.max(chatBodyWidth * 0.34, 280), 380);
  $: splitChatW = splitWidth === null ? null : Math.round(Math.min(Math.max(splitWidth, SPLIT_CHAT_MIN), Math.max(SPLIT_CHAT_MIN, chatBodyWidth - SPLIT_CALL_MIN)));
  $: splitCallShare = Math.min(80, Math.max(20, Math.round(100 - ((splitChatW ?? splitDefaultW) / Math.max(1, chatBodyWidth)) * 100)));

  function saveCallSplit(width: number | null) {
    splitWidth = width === null ? null : Math.round(width);
    try {
      if (splitWidth === null) localStorage.removeItem(CALL_SPLIT_KEY);
      else localStorage.setItem(CALL_SPLIT_KEY, JSON.stringify({ w: splitWidth }));
    } catch {}
  }

  function splitTo(clientX: number) {
    const rect = chatBodyEl?.getBoundingClientRect();
    if (rect) saveCallSplit(Math.min(Math.max(rect.right - clientX, SPLIT_CHAT_MIN), Math.max(SPLIT_CHAT_MIN, rect.width - SPLIT_CALL_MIN)));
  }

  function startSplitDrag(event: PointerEvent) {
    if (event.button !== 0) return;
    const handle = event.currentTarget as HTMLElement;
    handle.setPointerCapture(event.pointerId);
    event.preventDefault();
    const move = (e: PointerEvent) => splitTo(e.clientX);
    const stop = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  }

  function splitKey(event: KeyboardEvent) {
    const max = Math.max(SPLIT_CHAT_MIN, chatBodyWidth - SPLIT_CALL_MIN);
    const current = splitChatW ?? splitDefaultW;
    const next = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? current + 32
      : event.key === 'ArrowRight' || event.key === 'ArrowDown' ? current - 32
      : event.key === 'Home' ? max
      : event.key === 'End' ? SPLIT_CHAT_MIN
      : event.key === 'Enter' ? null
      : undefined;
    if (next === undefined) return;
    event.preventDefault();
    saveCallSplit(next === null ? null : Math.min(Math.max(next, SPLIT_CHAT_MIN), max));
  }
  let screenShareSupported = false;
  let pipSupported = false;
  let pipWindow: Window | null = null;
  let pipVideo: HTMLVideoElement | null = null;
  let pipHandle: ReturnType<typeof mountCallPip> | null = null;
  let callErrorTimer: ReturnType<typeof setTimeout> | undefined;
  $: if (callActive && callError) {
    clearTimeout(callErrorTimer);
    callErrorTimer = setTimeout(() => { callError = ''; }, 5000);
  }

  function pipStream(): MediaStream | null {
    return callPeers.find((peer) => peer.stream && peer.screenSharing)?.stream
      ?? callPeers.find((peer) => peer.stream && peer.stream.getVideoTracks().length && !peer.cameraOff)?.stream
      ?? null;
  }

  function closeCallPip() {
    pipHandle?.destroy();
    pipHandle = null;
    try { pipWindow?.close(); } catch {}
    pipWindow = null;
    if (typeof document !== 'undefined' && document.pictureInPictureElement) void document.exitPictureInPicture().catch(() => {});
    if (pipVideo) { pipVideo.srcObject = null; pipVideo.remove(); pipVideo = null; }
  }

  function pipView() {
    const speaking = callPeers.find((peer) => peer.speaking && !peer.muted);
    return {
      stream: pipStream(),
      people: [{ name: identity.name, bg: aliasGradient(alias, identity.name), on: localSpeaking && !micMuted }, ...callPeers.slice(0, 4).map((peer) => ({ name: peer.name, bg: gradientFor(peer.alias, peer.name), on: peer.speaking && !peer.muted }))],
      label: speaking ? t(dict, 'chat.callNameSpeaking').replace('{name}', speaking.name) : `${t(dict, 'chat.callInCall')} · ${callPeers.length + 1}`,
      micMuted,
      cameraOff,
    };
  }

  async function openCallPip() {
    if (!callActive) return;
    const dpip = (window as unknown as { documentPictureInPicture?: { requestWindow: (o: { width: number; height: number }) => Promise<Window> } }).documentPictureInPicture;
    if (dpip) {
      if (pipWindow) { pipWindow.focus(); return; }
      try {
        const w = await dpip.requestWindow({ width: 360, height: 260 });
        pipWindow = w;
        w.document.title = roomLabel || roomId;
        pipHandle = mountCallPip(w, {
          dict,
          ...pipView(),
          onmic: () => void toggleMic(),
          oncamera: () => void toggleCamera(),
          onreturn: () => { window.focus(); callMinimized = false; closeCallPip(); },
          onend: () => { closeCallPip(); void endCall(true); },
        });
        w.addEventListener('pagehide', () => { pipHandle?.destroy(); pipHandle = null; pipWindow = null; });
      } catch {
        pipHandle = null;
        pipWindow = null;
      }
      return;
    }
    const stream = pipStream();
    if (!stream || !document.pictureInPictureEnabled) return;
    try {
      if (!pipVideo) {
        pipVideo = document.createElement('video');
        pipVideo.muted = true; pipVideo.playsInline = true; pipVideo.autoplay = true;
        pipVideo.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;bottom:0;right:0';
        document.body.append(pipVideo);
      }
      pipVideo.srcObject = stream;
      await pipVideo.play().catch(() => {});
      await pipVideo.requestPictureInPicture();
    } catch {}
  }

  $: if (pipHandle) { void callPeers; void micMuted; void cameraOff; void localSpeaking; pipHandle.update(pipView()); }
  $: if (!callActive && (pipWindow || pipVideo)) closeCallPip();

  function setupCallMediaSession(active: boolean) {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const set = (action: string, handler: (() => void) | null) => {
      try { ms.setActionHandler(action as MediaSessionAction, handler); } catch {}
    };
    if (active) {
      try {
        ms.metadata = new MediaMetadata({ title: roomLabel || roomId, artist: t(dict, 'chat.callInCall'), artwork: [{ src: '/web-app-manifest-192x192.png', sizes: '192x192', type: 'image/png' }] });
      } catch {}
      set('togglemicrophone', () => void toggleMic());
      set('togglecamera', () => void toggleCamera());
      set('hangup', () => void endCall(true));
      if (pipSupported) set('enterpictureinpicture', () => void openCallPip());
    } else {
      for (const action of ['togglemicrophone', 'togglecamera', 'hangup', 'enterpictureinpicture']) set(action, null);
      try { ms.metadata = null; } catch {}
    }
  }
  $: setupCallMediaSession(callActive);
  $: if (callActive && typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
    const ms = navigator.mediaSession as MediaSession & { setMicrophoneActive?: (on: boolean) => Promise<void>; setCameraActive?: (on: boolean) => Promise<void> };
    void ms.setMicrophoneActive?.(!micMuted)?.catch?.(() => {});
    void ms.setCameraActive?.(!cameraOff)?.catch?.(() => {});
  }
  let callChatSeen = 0;
  let callChatUnread = false;
  let callDebugEnabled = false;
  let callDebugEvents: CallDebugEvent[] = [];
  let localAudioLevel = 0;
  let localSpeaking = false;
  const BLUR_WHEN_AWAY_STORAGE_KEY = 'chat-blur-when-away';
  let blurWhenAway = (() => {
    try { return localStorage.getItem(BLUR_WHEN_AWAY_STORAGE_KEY) !== '0'; } catch { return true; }
  })();
  let stickToBottom = true;
  let belowCount = 0;
  const NEAR_BOTTOM_PX = 180;
  let audioInputDevices: MediaDeviceInfo[] = [];
  let videoInputDevices: MediaDeviceInfo[] = [];
  let audioOutputDevices: MediaDeviceInfo[] = [];
  let selectedAudioInputId = '';
  let micProcessing: { context: AudioContext; raw: MediaStreamTrack } | null = null;
  let selectedVideoInputId = '';
  let selectedAudioOutputId = '';
  let canSelectAudioOutput = false;
  let serverLatencyMs: number | null = null;
  let serverQuality: ServerQuality = 'unknown';
  let lastServerPongAt = 0;
  let serverPingSentAt = 0;
  let serverConnectStartedAt = 0;
  let iceServers: RTCIceServer[] = [];
  let iceServersFetchedAt = 0;
  let iceServersExpiresAt = 0;
  let iceServersLoading: Promise<RTCIceServer[]> | null = null;
  let relayRoute: RelayRoute = {
    provider: 'unknown',
    name: 'TURN',
    host: '',
    location: '',
    protocol: '',
  };
  let relayRttMs: number | null = null;
  let relayQuality: ServerQuality = 'unknown';
  let relayConnected = false;
  let cloudflareRelayColo = '';
  let cloudflareRelayCountry = '';
  let cloudflareRelayTraceFetchedAt = 0;
  let callFullscreenTarget: CallFullscreenTarget | null = null;
  let callFullscreenMedia: CallFullscreenMedia | null = null;
  let callFullscreenOverlayEl: HTMLDivElement | undefined;
  let callFullscreenOpener: HTMLElement | null = null;
  let callFullscreenNativeActive = false;
  let callMediaSessionHandlersActive = false;
  let composerMenuOpen = false;
  let voiceRecording = false;
  let onceEnabled = false;
  let scheduleMenuOpen = false;
  let scheduledDrafts: ScheduledDraft[] = [];
  const scheduleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let scheduledRestoredFor = '';
  let outboxRestoredFor = '';
  let outboxPersistTimer: ReturnType<typeof setTimeout> | undefined;
  let outboxPersistEpoch = 0;
  const burnedIds = new BurnedIds();
  const pendingBurns = new Set<string>();
  const MAX_PENDING_BURNS = 2000;
  let burnLog: { target: string; signed: string }[] = [];
  let scheduleClock = Date.now();
  let safetyPrompt: Member | null = null;
  let onlinePks = new Set<string>();
  let verifiedPks = new Set<string>();
  const VERIFIED_PREFIX = 'encrypt.click:chat-verified:';

  function loadVerified(room: string): Set<string> {
    try {
      const parsed = JSON.parse(localStorage.getItem(`${VERIFIED_PREFIX}${room}`) || '[]');
      return new Set(Array.isArray(parsed) ? parsed.filter((pk): pk is string => typeof pk === 'string') : []);
    } catch {
      return new Set();
    }
  }

  function setVerified(pk: string, ok: boolean) {
    const next = new Set(verifiedPks);
    if (ok) next.add(pk); else next.delete(pk);
    verifiedPks = next;
    storeVerified();
    if (ok && safetyPrompt?.pk === pk) dismissSafetyPrompt();
  }

  function storeVerified() {
    try { if (mayStore()) localStorage.setItem(`${VERIFIED_PREFIX}${trustRoom}`, JSON.stringify([...verifiedPks])); } catch {}
  }

  function refreshOnline() {
    onlinePks = new Set([...liveClients].filter(([, ids]) => ids.size > 0).map(([pk]) => pk));
  }
  const safetyPromptSeen = new Set<string>();
  let inputEl: HTMLInputElement | HTMLTextAreaElement | undefined;
  const kmsgColors = {
    bubbleSentIos: 'bg-[var(--app-bubble-mine)] text-[var(--app-on-bubble-mine)]',
    bubbleSentMd: 'bg-[var(--app-bubble-mine)] text-[var(--app-on-bubble-mine)]',
    bubbleReceivedIos: 'bg-[var(--app-bubble)] text-[var(--app-on-bubble)]',
    bubbleReceivedMd: 'bg-[var(--app-bubble)] text-[var(--app-on-bubble)]',
  };
  let replyTarget: Message | null = null;
  let actionMenuFor: string | null = null;
  type EmojiTarget = { kind: 'insert' } | { kind: 'react'; msg: Message };
  let emojiTarget: EmojiTarget | null = null;
  let emojiSkin: 'web' | 'ios' | 'material' = 'web';
  let emojiPos = { left: 0, top: 0, width: 352, height: 380 };
  let emojiPopEl: HTMLDivElement | undefined;
  let emojiAnchor: HTMLElement | null = null;

  function openEmoji(target: EmojiTarget, anchor?: HTMLElement | null) {
    if (emojiTarget?.kind === 'insert' && target.kind === 'insert') { closeEmoji(); return; }
    emojiSkin = appMode ? (document.documentElement.dataset.appPlatform === 'material' ? 'material' : 'ios') : 'web';
    if (!appMode) {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(352, vw - 16);
      const height = Math.min(400, vh - 24);
      const rect = anchor?.getBoundingClientRect() ?? new DOMRect(vw / 2, vh / 2, 0, 0);
      const left = Math.min(Math.max(8, rect.right - width), vw - width - 8);
      const above = rect.top - height - 8;
      const top = above >= 8 ? above : Math.min(rect.bottom + 8, vh - height - 8);
      emojiPos = { left, top: Math.max(8, top), width, height };
    }
    composerMenuOpen = false;
    emojiAnchor = anchor ?? null;
    emojiTarget = target;
  }

  function closeEmoji(refocus = true) {
    const was = emojiTarget;
    const anchor = emojiAnchor;
    emojiTarget = null;
    emojiAnchor = null;
    if (!refocus || !was) return;
    if (was.kind === 'react') {
      if (anchor?.isConnected) anchor.focus();
      else document.querySelector<HTMLElement>(`#chat-msg-${was.msg.id} .chat-kmsg-actions__btn`)?.focus();
    } else if (appMode) {
      document.querySelector<HTMLElement>('.app-composer__emoji')?.focus();
    } else {
      inputEl?.focus();
    }
  }

  function insertAtCursor(text: string) {
    const el = inputEl;
    const start = el?.selectionStart ?? inputText.length;
    const end = el?.selectionEnd ?? start;
    inputText = inputText.slice(0, start) + text + inputText.slice(end);
    handleTyping();
    void settled().then(() => {
      if (!el) return;
      const pos = start + text.length;
      if (!appMode) el.focus();
      try { el.setSelectionRange(pos, pos); } catch {}
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  function pickEmoji(emoji: string) {
    const target = emojiTarget;
    if (!target) return;
    if (target.kind === 'react') {
      if (!reactionBook.has(target.msg.id, emoji, mySignerId)) void toggleReaction(target.msg, emoji);
      return;
    }
    insertAtCursor(emoji);
  }

  function onEmojiOutside(event: PointerEvent) {
    if (!emojiTarget || appMode) return;
    const el = event.target as Element | null;
    if (emojiPopEl?.contains(el) || el?.closest?.('.chat-emoji-btn')) return;
    closeEmoji(false);
  }

  function onEmojiFocusout(event: FocusEvent) {
    const next = event.relatedTarget as Element | null;
    if (!next || next === inputEl || emojiPopEl?.contains(next) || next.closest('.chat-emoji-btn')) return;
    closeEmoji(false);
  }
  let sheetMsg: Message | undefined;
  $: if (appMode && actionMenuFor) sheetMsg = messageIndex.get(actionMenuFor) ?? sheetMsg;
  let openOverlays: Record<string, boolean> = {};
  $: syncOverlays({ emoji: emojiTarget !== null, header: headerMenuOpen, profile: profileOpen, composer: composerMenuOpen, action: actionMenuFor !== null, call: callSettingsOpen, members: membersOpen, invite: inviteOpen });
  $: if (!composerMenuOpen) scheduleMenuOpen = false;
  $: if (appMode) onOverlayChange?.(Object.values(openOverlays).some(Boolean) || Boolean(lightbox) || Boolean(activeCallNotice && !callActive));
  function syncOverlays(now: Record<string, boolean>) {
    const opened = Object.keys(now).filter((key) => now[key] && !openOverlays[key]);
    if (opened.length) {
      const keep = opened[opened.length - 1];
      if (keep !== 'header') headerMenuOpen = false;
      if (keep !== 'profile') profileOpen = false;
      if (keep !== 'composer') composerMenuOpen = false;
      if (keep !== 'action') actionMenuFor = null;
      if (keep !== 'call') callSettingsOpen = false;
      if (keep !== 'members') membersOpen = false;
      if (keep !== 'invite') inviteOpen = false;
      openOverlays = { [keep]: true };
    } else openOverlays = now;
  }
  function closeMenusOnOutside(event: PointerEvent) {
    const target = event.target as Element | null;
    if (composerMenuOpen && !target?.closest?.('.chat-attach-menu')) composerMenuOpen = false;
    if (actionMenuFor && !target?.closest?.('.msg-actions, .chat-msg-sheet')) actionMenuFor = null;
  }
  let roomMenuEl: HTMLDivElement | undefined;
  let roomMenuTriggerEl: HTMLButtonElement | undefined;
  const OVERLAY_FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';
  function overlayFocusables(root: HTMLElement | undefined | null): HTMLElement[] {
    return root ? [...root.querySelectorAll<HTMLElement>(OVERLAY_FOCUSABLE)].filter((el) => el.offsetParent !== null) : [];
  }
  function trapOverlayTab(event: KeyboardEvent, root: HTMLElement | undefined | null) {
    if (event.key !== 'Tab' || !root) return;
    const items = overlayFocusables(root);
    const active = document.activeElement as HTMLElement | null;
    if (event.shiftKey && (!active || !root.contains(active) || active === items[0])) {
      event.preventDefault();
      items[items.length - 1]?.focus();
    } else if (!event.shiftKey && (!active || !root.contains(active) || active === items[items.length - 1])) {
      event.preventDefault();
      items[0]?.focus();
    }
  }
  function overlayFocus(getRoot: () => HTMLElement | undefined | null, focusSelector?: string) {
    let opener: HTMLElement | null = null;
    let was = false;
    return (open: boolean) => {
      if (typeof document === 'undefined' || open === was) return;
      was = open;
      const expected = open;
      const back = open ? (document.activeElement instanceof HTMLElement ? document.activeElement : null) : opener;
      opener = open ? back : null;
      let tries = 0;
      const step = () => {
        if (was !== expected) return;
        const root = getRoot();
        if (expected) {
          const target = (focusSelector && root?.querySelector<HTMLElement>(focusSelector)) || overlayFocusables(root)[0];
          if (target) {
            target.focus();
            if (document.activeElement === target) return;
          }
        } else {
          if (!back?.isConnected) return;
          const active = document.activeElement;
          if (active && active !== document.body && !(root && root.contains(active))) return;
          back.focus();
          if (document.activeElement === back) return;
        }
        if (tries++ < 60) requestAnimationFrame(step);
      };
      step();
    };
  }
  const focusHeaderOverlay = overlayFocus(() => (appMode ? document.getElementById('chat-room-menu') : roomMenuEl));
  const focusActionOverlay = overlayFocus(() => document.querySelector<HTMLElement>('.chat-msg-sheet'));
  const focusMembersOverlay = overlayFocus(() => document.querySelector<HTMLElement>('.app-members-sheet'));
  const focusEmojiOverlay = overlayFocus(() => document.querySelector<HTMLElement>('.app-emoji-sheet'));
  const focusIncomingCall = overlayFocus(() => document.querySelector<HTMLElement>('.app-incoming-call'), '.app-incoming__btn--accept');
  $: focusHeaderOverlay(headerMenuOpen);
  $: focusActionOverlay(actionMenuFor !== null);
  $: focusMembersOverlay(membersOpen);
  $: focusEmojiOverlay(emojiTarget !== null);
  $: focusIncomingCall(appMode && Boolean(activeCallNotice && !callActive));
  let highlightedId = '';
  let reactionTick = 0;
  const reactionBook = new ReactionBook();
  const reactionLog: { target: string; signed: string }[] = [];
  const REACTION_LOG_LIMIT = 500;
  const ONCE_TTL_SECONDS = 60;
  const ONCE_CLEAR_MS = 8_000;
  const SCHEDULE_RETRY_MS = 15_000;
  const SCHEDULE_EXPIRED_MS = 10 * 60_000;
  const onceClearTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let unread = 0;
  let baseTitle = '';
  let notifySupported = false;
  let notifyOn = false;
  let shownNotification: Notification | null = null;
  const notifyBurst = new NotificationBurst(showNotification);

  const MAX_FILE = MAX_SINGLE_UPLOAD_BYTES;
  const TEXT_AS_FILE_LIMIT = 2000;
  const MAX_SDP_CHARS = 96_000;
  const MAX_ICE_CANDIDATE_CHARS = 4096;
  const MAX_PENDING_ICE_PER_PEER = 64;
  const MAX_CALL_PEERS = 16;
  const ICE_DISCONNECT_GRACE_MS = 2000;
  const ICE_RESTART_RETRY_MS = [4000, 6000, 10000, 15000];
  const ICE_RESTART_DEDUPE_MS = 3000;
  const MAX_ICE_RESTARTS = 10;
  const TURN_ROTATE_MARGIN_S = 600;
  const CAMERA_MAX_BITRATE = 1_200_000;
  const SCREEN_MAX_BITRATE = 2_500_000;
  const LOCAL_HISTORY_LIMIT = 1000;
  const BURN_RECORD_PREFIX = 'burn:';
  const LOCAL_HISTORY_PREFIX = 'encrypt.click:chat-history:v3:';
  const MODE_PREFIX = 'encrypt.click:chat-mode:';
  const CALL_DEBUG_STORAGE_KEY = 'encrypt.click:call-debug';
  const CALL_ID = `call:${roomId}`;
  const callPeerMap = new Map<string, CallPeer>();
  const pendingIce = new Map<string, RTCIceCandidateInit[]>();
  const offerRate = new RateWindow(MAX_OFFERS_PER_WINDOW, ANSWER_WINDOW_MS);
  const joinRate = new RateWindow(MAX_JOINS_PER_WINDOW, ANSWER_WINDOW_MS);
  const keyRate = new RateWindow(MAX_KEY_REQUESTS_PER_WINDOW, ANSWER_WINDOW_MS);
  const greetingRate = new RateWindow(MAX_GREETINGS_PER_WINDOW, ANSWER_WINDOW_MS);
  const deferredSignals = new Map<string, { signal: CallSignal; timer: ReturnType<typeof setTimeout> }>();
  const MEDIA_KEY_REQUEST_MS = 2000;
  let frameCrypto: CallFrameEncryption | null = null;
  let callKeyPair: CallKeyPair | null = null;
  let callKem: KemKeyPair | null = null;
  let mediaKeys: MediaKeySchedule | null = null;
  const mediaKeySenders = new Set<string>();
  const mediaKeyRequestedAt = new Map<string, number>();
  let lastRelayDebugKey = '';
  let localAudioMonitor: AudioLevelMonitor | null = null;
  const peerAudioMonitors = new Map<string, AudioLevelMonitor>();
  let relayStatsInterval: ReturnType<typeof setInterval> | undefined;
  let tickInterval: ReturnType<typeof setInterval>;
  let messagesEl: HTMLElement;

  $: myInitials = getInitials(identity.name);
  $: messageIndex = new Map(messages.map((msg) => [msg.id, msg]));

  function getInitials(name: string): string {
    return name.split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2);
  }

  const markdownCache = new WeakMap<Message, { text: string; html: string }>();

  function messageHtml(msg: Message): string {
    const hit = markdownCache.get(msg);
    if (hit && hit.text === msg.text) return hit.html;
    const html = parseMarkdown(msg.text);
    markdownCache.set(msg, { text: msg.text, html });
    return html;
  }

  const snippetCache = new WeakMap<Message, { text: string; snippet: string }>();

  function messageSnippet(msg: Message): string {
    const hit = snippetCache.get(msg);
    if (hit && hit.text === msg.text) return hit.snippet;
    const snippet = plainSnippet(msg.text);
    snippetCache.set(msg, { text: msg.text, snippet });
    return snippet;
  }

  // Who a row counts for. A signer who was here pays for its own rows, whoever passed them on, or the flood of whoever did
  // would take them along. Signers nobody heard count for whoever brought them. Lines of the page itself have no source.
  function sourceOf({ pk, via }: Pick<Message, 'pk' | 'via'>): string {
    const signer = pk ? signerTag(pk) : '';
    if (!signer || connectionClients.present(signer)) return signer;
    if (via === 'local') return via;
    return connectionClients.knows(signer) ? signer : via ?? signer;
  }

  const sourcePresent = (source: string) => !source || source === 'local' || source === signerTag(mySignerId) || connectionClients.present(source);
  let rowsDropped = false;

  // Applies to what others make this page keep. The member's own messages stay. Synced rows arrive after newer ones, so the
  // oldest are told by time.
  function keepRows(rows: Message[]): Message[] {
    const dropped = overflow(
      rows.filter((msg) => !msg.mine).sort((a, b) => a.time - b.time), sourceOf, rowCost, ROW_MEMORY, sourcePresent,
      (source) => connectionClients.firstHeard(source), (source) => connectionClients.stayed(source),
    );
    if (!dropped.size) return rows;
    rowsDropped = true;
    for (const { id } of dropped) {
      clearOnceTimer(id);
      releasePreview(id);
      reactionBook.forget(id);
    }
    return rows.filter((msg) => !dropped.has(msg));
  }

  function distanceFromBottom(): number {
    if (!messagesEl) return 0;
    return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight;
  }

  let pinning = false;

  function scrollToBottom(force = false) {
    if (!force && !stickToBottom) return;
    stickToBottom = true;
    belowCount = 0;
    pinning = true;
    void settled().then(() => {
      if (messagesEl && pinning) messagesEl.scrollTop = messagesEl.scrollHeight;
    });
    let last = -1;
    let stable = 0;
    let frames = 0;
    const step = () => {
      if (!messagesEl || !pinning) return;
      const height = messagesEl.scrollHeight;
      messagesEl.scrollTop = height;
      stable = height === last && distanceFromBottom() <= 1 ? stable + 1 : 0;
      last = height;
      if (stable >= 3 || ++frames > 60) {
        pinning = false;
        updateStickToBottom();
        return;
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    setTimeout(() => { if (pinning) { pinning = false; updateStickToBottom(); } }, 1500);
  }

  function cancelPin() {
    pinning = false;
  }

  function updateStickToBottom() {
    if (!messagesEl || pinning) return;
    const near = distanceFromBottom() <= NEAR_BOTTOM_PX;
    stickToBottom = near;
    if (near) belowCount = 0;
  }

  function noteMessagesBelow(count = 1) {
    if (stickToBottom || count < 1) return;
    belowCount += count;
  }

  function jumpToLatest() {
    belowCount = 0;
    scrollToBottom(true);
  }

  function followIncoming(mine: boolean) {
    if (mine || stickToBottom) scrollToBottom(mine);
    else noteMessagesBelow();
  }

  function supportsAudioOutputSelection(): boolean {
    if (typeof HTMLMediaElement === 'undefined') return false;
    return 'setSinkId' in HTMLMediaElement.prototype;
  }

  function preventMediaContextMenu(event: MouseEvent) {
    event.preventDefault();
  }

  function mediaElementHasLiveStream(node: HTMLMediaElement): boolean {
    const stream = node.srcObject instanceof MediaStream ? node.srcObject : null;
    return Boolean(stream?.getTracks().some((track) => track.readyState === 'live'));
  }

  function ensureMediaElementPlaying(node: HTMLMediaElement) {
    if (!mediaElementHasLiveStream(node) || !node.paused) return;
    void node.play().catch(() => {});
  }

  function keepCallMediaPlaying(event?: Event) {
    const node = event?.currentTarget as HTMLMediaElement | undefined;
    if (node && callActive) {
      requestAnimationFrame(() => ensureMediaElementPlaying(node));
      return;
    }
    resumeVisibleCallMedia();
  }

  function resumeVisibleCallMedia() {
    if (typeof document === 'undefined') return;
    const mediaNodes = document.querySelectorAll<HTMLMediaElement>('.call__video, .chat-call-fullscreen__video, .call__tile audio');
    mediaNodes.forEach((node) => ensureMediaElementPlaying(node));
  }

  const callMediaSessionActions = ['play', 'pause', 'stop', 'seekbackward', 'seekforward', 'seekto', 'previoustrack', 'nexttrack'] as const;

  let callWakeLock: WakeLockSentinel | null = null;

  async function holdCallWakeLock(enabled: boolean) {
    if (!enabled) {
      const lock = callWakeLock;
      callWakeLock = null;
      await lock?.release().catch(() => {});
      return;
    }
    try {
      if (localStorage.getItem('encrypt-app-keep-awake') === '0') return;
    } catch {}
    if (callWakeLock || document.visibilityState !== 'visible') return;
    try {
      callWakeLock = (await navigator.wakeLock?.request('screen')) ?? null;
      callWakeLock?.addEventListener('release', () => { callWakeLock = null; });
    } catch {}
  }

  function setCallMediaSessionHandlers(enabled: boolean) {
    void holdCallWakeLock(enabled);
    const mediaSession = typeof navigator !== 'undefined' ? (navigator as Navigator & { mediaSession?: MediaSession }).mediaSession : undefined;
    if (!mediaSession?.setActionHandler) return;

    for (const action of callMediaSessionActions) {
      try {
        mediaSession.setActionHandler(action, enabled ? () => keepCallMediaPlaying() : null);
      } catch {}
    }

    try {
      mediaSession.playbackState = enabled ? 'playing' : 'none';
    } catch {}
  }

  function closeCallSettingsOnOutside(event: PointerEvent) {
    if (!callSettingsOpen) return;
    const target = event.target as Element | null;
    if (target?.closest('#chat-call-settings, [data-call-settings-trigger]')) return;
    callSettingsOpen = false;
  }

  function closeCallSettingsOnEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !callSettingsOpen) return;
    callSettingsOpen = false;
    document.querySelector<HTMLElement>('[data-call-settings-trigger]')?.focus();
  }

  function syncCallPeers() {
    // The call view redraws a tile only for a new object, and the peers in the map change in place.
    callPeers = Array.from(callPeerMap.values(), (peer) => ({ ...peer }));
  }

  function getAudioContextConstructor(): typeof AudioContext | null {
    if (typeof window === 'undefined') return null;
    return window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext || null;
  }

  function getStreamAudioTrack(stream: MediaStream | null | undefined): MediaStreamTrack | null {
    return stream?.getAudioTracks().find((track) => track.readyState === 'live') ?? null;
  }

  function stopAudioLevelMonitor(monitor: AudioLevelMonitor | null | undefined) {
    if (!monitor) return;
    cancelAnimationFrame(monitor.frame);
    try { monitor.source.disconnect(); } catch {}
    void monitor.context.close().catch(() => {});
  }

  function stopLocalAudioMonitor() {
    stopAudioLevelMonitor(localAudioMonitor);
    localAudioMonitor = null;
    localAudioLevel = 0;
    localSpeaking = false;
  }

  function stopPeerAudioMonitor(peerId: string) {
    stopAudioLevelMonitor(peerAudioMonitors.get(peerId));
    peerAudioMonitors.delete(peerId);
    const peer = callPeerMap.get(peerId);
    if (peer) {
      peer.audioLevel = 0;
      peer.speaking = false;
      syncCallPeers();
    }
  }

  function stopAllAudioMonitors() {
    stopLocalAudioMonitor();
    for (const peerId of Array.from(peerAudioMonitors.keys())) stopPeerAudioMonitor(peerId);
  }

  function calculateAudioLevel(data: Uint8Array): number {
    let sum = 0;
    for (const sample of data) {
      const centered = (sample - 128) / 128;
      sum += centered * centered;
    }
    return Math.min(1, Math.sqrt(sum / data.length) * 3.4);
  }

  function createAudioLevelMonitor(stream: MediaStream, target: AudioLevelTarget, peerId?: string): AudioLevelMonitor | null {
    const track = getStreamAudioTrack(stream);
    const AudioContextCtor = getAudioContextConstructor();
    if (!track || !AudioContextCtor) return null;

    try {
      const context = new AudioContextCtor();
      const source = context.createMediaStreamSource(new MediaStream([track]));
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      const monitor: AudioLevelMonitor = {
        context,
        analyser,
        source,
        data,
        frame: 0,
        trackId: track.id,
        target,
        peerId,
        speaking: false,
        lastUiAt: 0,
        level: 0,
        heardAt: 0,
      };
      monitor.frame = requestAnimationFrame(() => tickAudioLevel(monitor));
      return monitor;
    } catch {
      return null;
    }
  }

  const VOICE_ON = 0.12;
  const VOICE_OFF = 0.06;
  const VOICE_HOLD_MS = 450;

  function tickAudioLevel(monitor: AudioLevelMonitor) {
    monitor.analyser.getByteTimeDomainData(monitor.data);
    const raw = calculateAudioLevel(monitor.data);
    const eased = monitor.level + (raw - monitor.level) * (raw > monitor.level ? 0.5 : 0.08);
    const level = eased < 0.004 ? 0 : eased;
    const now = performance.now();
    if (level > VOICE_ON) monitor.heardAt = now;
    const speaking = monitor.speaking ? level > VOICE_OFF || now - monitor.heardAt < VOICE_HOLD_MS : level > VOICE_ON;
    const shouldUpdate = now - monitor.lastUiAt > 66 || speaking !== monitor.speaking || (level === 0 && monitor.level !== 0);
    monitor.level = level;
    monitor.speaking = speaking;

    if (shouldUpdate) {
      monitor.lastUiAt = now;
      if (monitor.target === 'local') {
        localAudioLevel = level;
        localSpeaking = speaking;
      } else if (monitor.peerId) {
        const peer = callPeerMap.get(monitor.peerId);
        if (peer) {
          peer.audioLevel = level;
          peer.speaking = speaking;
          syncCallPeers();
        }
      }
    }

    monitor.frame = requestAnimationFrame(() => tickAudioLevel(monitor));
  }

  function startLocalAudioMonitor() {
    if (!localStream) return;
    const track = getStreamAudioTrack(localStream);
    if (!track) {
      stopLocalAudioMonitor();
      return;
    }
    if (localAudioMonitor?.trackId === track.id) return;
    stopLocalAudioMonitor();
    localAudioMonitor = createAudioLevelMonitor(localStream, 'local');
  }

  function startPeerAudioMonitor(peer: CallPeer) {
    const track = getStreamAudioTrack(peer.stream);
    if (!peer.stream || !track) {
      stopPeerAudioMonitor(peer.id);
      return;
    }
    const current = peerAudioMonitors.get(peer.id);
    if (current?.trackId === track.id) return;
    stopPeerAudioMonitor(peer.id);
    const monitor = createAudioLevelMonitor(peer.stream, 'peer', peer.id);
    if (monitor) peerAudioMonitors.set(peer.id, monitor);
  }

  function hasTurnCredentials(servers: RTCIceServer[]): boolean {
    return servers.some((server) => {
      const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
      return Boolean(server.username && server.credential && urls.some((url) => /^turns?:/i.test(String(url))));
    });
  }

  function getTurnUrls(servers: RTCIceServer[]): string[] {
    return servers.flatMap((server) => Array.isArray(server.urls) ? server.urls : [server.urls])
      .map((url) => String(url || ''))
      .filter((url) => /^turns?:/i.test(url));
  }

  function getTurnHost(url: string): string {
    const withoutScheme = url.replace(/^(turns?|stuns?):/i, '').split('?')[0];
    const withoutUser = withoutScheme.split('@').pop() || withoutScheme;
    return withoutUser.replace(/^\[/, '').split(']')[0].split(':')[0] || withoutUser;
  }

  function getTurnTransport(url: string): string {
    const transport = url.match(/[?&]transport=([^&]+)/i)?.[1];
    if (transport) return transport.toUpperCase();
    return url.startsWith('turns:') ? 'TLS' : '';
  }

  function getRelayProvider(url: string): RelayProvider {
    const host = getTurnHost(url).toLowerCase();
    if (host.includes('cloudflare.com')) return 'cloudflare';
    const site = typeof location === 'undefined' ? '' : location.hostname.replace(/^www\./, '');
    if (site && (host === site || host.endsWith(`.${site}`))) return 'encrypt-1';
    if (host.includes('metered.ca') || host.includes('metered.live')) return 'metered';
    return host ? 'turn' : 'unknown';
  }

  function getCallDebugEnabledFromStorage(): boolean {
    if (typeof window === 'undefined') return false;
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('callDebug') === '1' || params.get('debug') === 'call') return true;
      return window.localStorage?.getItem(CALL_DEBUG_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  function shortPeerId(id: string): string {
    return id.slice(-8);
  }

  function callDebug(label: string, data: Record<string, unknown> = {}) {
    if (!callDebugEnabled) return;
    const event: CallDebugEvent = { time: Date.now(), label, data };
    callDebugEvents = [event, ...callDebugEvents].slice(0, 40);
    if (typeof window !== 'undefined') {
      (window as Window & { __encryptCallDebug?: CallDebugEvent[] }).__encryptCallDebug = callDebugEvents;
    }
    console.debug('[encrypt.call]', label, data);
  }

  function describeIceServersForDebug(servers: RTCIceServer[] | undefined): Record<string, unknown>[] {
    return (servers ?? []).map((server, index) => {
      const urls = (Array.isArray(server.urls) ? server.urls : [server.urls])
        .map((url) => String(url || ''))
        .filter(Boolean);
      const primaryUrl = urls.find((url) => /^turns?:/i.test(url)) || urls[0] || '';
      const transports = Array.from(new Set(urls.map((url) => getTurnTransport(url)).filter(Boolean)));
      return {
        index,
        provider: getRelayProvider(primaryUrl),
        host: primaryUrl ? getTurnHost(primaryUrl) : '',
        urlCount: urls.length,
        hasTurn: urls.some((url) => /^turns?:/i.test(url)),
        transports,
        hasAuth: Boolean(server.username && server.credential),
      };
    });
  }

  function describeCandidateForDebug(candidate: RTCIceCandidate): Record<string, unknown> {
    const candidateWithUrl = candidate as RTCIceCandidate & { url?: string; relayProtocol?: string };
    return {
      type: candidate.type || '',
      protocol: candidate.protocol || '',
      relayProtocol: candidateWithUrl.relayProtocol || '',
      host: candidateWithUrl.url ? getTurnHost(candidateWithUrl.url) : '',
    };
  }

  function getCloudflareRelayLocation(): string {
    if (cloudflareRelayColo) {
      return cloudflareRelayCountry ? `${cloudflareRelayColo}-${cloudflareRelayCountry}` : cloudflareRelayColo;
    }
    return t(dict, 'chat.callRelayNearestEdge');
  }

  function describeRelayRoute(servers: RTCIceServer[], activeUrl = '', activeProtocol = ''): RelayRoute {
    const turnUrls = getTurnUrls(servers);
    const selectedUrl = activeUrl || turnUrls[0] || '';
    const provider = getRelayProvider(selectedUrl);
    const host = selectedUrl ? getTurnHost(selectedUrl) : '';
    const protocol = activeProtocol || (selectedUrl ? getTurnTransport(selectedUrl) : '');

    if (provider === 'cloudflare') {
      return {
        provider,
        name: 'Cloudflare',
        host,
        location: getCloudflareRelayLocation(),
        protocol,
      };
    }
    if (provider === 'encrypt-1') {
      return {
        provider,
        name: 'encrypt-1',
        host,
        location: 'AMS-NL',
        protocol,
      };
    }
    if (provider === 'metered') {
      return {
        provider,
        name: 'Metered',
        host,
        location: '',
        protocol,
      };
    }

    return {
      provider,
      name: host || 'TURN',
      host,
      location: '',
      protocol,
    };
  }

  function updateRelayRoute(activeUrl = '', activeProtocol = '') {
    relayRoute = describeRelayRoute(iceServers, activeUrl, activeProtocol);
  }

  function updateRelayQuality() {
    if (!callActive) {
      relayQuality = 'offline';
      return;
    }
    if (!callPeers.length || relayRttMs === null) {
      relayQuality = 'unknown';
      return;
    }
    if (relayRttMs <= 120) {
      relayQuality = 'good';
    } else if (relayRttMs <= 300) {
      relayQuality = 'fair';
    } else {
      relayQuality = 'poor';
    }
  }

  function getRelayStatusLabel(): string {
    const location = relayRoute.location ? ` ${relayRoute.location}` : '';
    const rtt = relayRttMs !== null
      ? `${relayRttMs} ms`
      : (relayConnected ? t(dict, 'chat.callRelayConnected') : t(dict, 'chat.callRelayWaiting'));
    return `${relayRoute.name}${location} · ${rtt}`;
  }

  function getRelayTitle(): string {
    const parts = [
      `${t(dict, 'chat.callRelay')}: ${relayRoute.name}`,
      relayRoute.location ? `${t(dict, 'chat.callRelayLocation')}: ${relayRoute.location}` : '',
      relayRoute.host ? `${t(dict, 'chat.callRelayHost')}: ${relayRoute.host}` : '',
      relayRoute.protocol ? `${t(dict, 'chat.callRelayTransport')}: ${relayRoute.protocol}` : '',
      relayConnected && relayRttMs === null ? tApp(dict, 'chat.callRelayConnectedNoRtt', appMode) : '',
      relayRttMs !== null ? `${t(dict, 'chat.callRelayRtt')}: ${relayRttMs} ms` : '',
    ].filter(Boolean);
    return parts.join(' · ');
  }

  async function refreshCloudflareRelayTrace() {
    if (typeof window === 'undefined' || !iceServers.length) return;
    if (describeRelayRoute(iceServers).provider !== 'cloudflare') return;
    if (cloudflareRelayTraceFetchedAt && Date.now() - cloudflareRelayTraceFetchedAt < 5 * 60 * 1000) return;
    cloudflareRelayTraceFetchedAt = Date.now();

    try {
      const res = await fetch('/cdn-cgi/trace', { cache: 'no-store' });
      if (!res.ok) {
        callDebug('cloudflare trace failed', { status: res.status });
        return;
      }
      const values = new Map<string, string>();
      for (const line of (await res.text()).split('\n')) {
        const index = line.indexOf('=');
        if (index <= 0) continue;
        values.set(line.slice(0, index), line.slice(index + 1).trim());
      }
      cloudflareRelayColo = values.get('colo') || cloudflareRelayColo;
      cloudflareRelayCountry = values.get('loc') || cloudflareRelayCountry;
      callDebug('cloudflare trace', {
        colo: cloudflareRelayColo,
        country: cloudflareRelayCountry,
        note: 'HTTP edge approximation, not guaranteed TURN edge',
      });
      updateRelayRoute();
    } catch (error) {
      callDebug('cloudflare trace error', { error: error instanceof Error ? error.message : 'unknown' });
    }
  }

  function getStatsRecord(stats: RTCStatsReport, id: unknown): (RTCStats & Record<string, unknown>) | null {
    return typeof id === 'string' ? (stats.get(id) as (RTCStats & Record<string, unknown>) | undefined) ?? null : null;
  }

  function findSelectedCandidatePair(stats: RTCStatsReport): (RTCStats & Record<string, unknown>) | null {
    for (const report of stats.values()) {
      const item = report as RTCStats & Record<string, unknown>;
      if (item.type !== 'transport') continue;
      const pair = getStatsRecord(stats, item.selectedCandidatePairId);
      if (pair) return pair;
    }

    let fallback: (RTCStats & Record<string, unknown>) | null = null;
    for (const report of stats.values()) {
      const item = report as RTCStats & Record<string, unknown>;
      if (item.type !== 'candidate-pair') continue;
      if (item.selected === true) return item;
      if (item.state === 'succeeded' && item.nominated === true) fallback = item;
    }
    return fallback;
  }

  async function readPeerRelayStats(peer: CallPeer): Promise<RelayStatsSnapshot | null> {
    if (peer.pc.connectionState === 'closed' || peer.pc.connectionState === 'failed') return null;

    const stats = await peer.pc.getStats();
    const pair = findSelectedCandidatePair(stats);
    if (!pair) return null;

    const local = getStatsRecord(stats, pair.localCandidateId);
    const remote = getStatsRecord(stats, pair.remoteCandidateId);
    const url = String(local?.url || remote?.url || '');
    const protocol = String(local?.relayProtocol || local?.protocol || remote?.relayProtocol || remote?.protocol || '');
    const pairState = String(pair.state || '');
    const nominated = pair.nominated === true;
    const connected = pair.state === 'succeeded'
      || pair.nominated === true
      || peer.pc.connectionState === 'connected'
      || peer.pc.iceConnectionState === 'connected'
      || peer.pc.iceConnectionState === 'completed';
    const rttSeconds = typeof pair.currentRoundTripTime === 'number'
      ? pair.currentRoundTripTime
      : (typeof pair.totalRoundTripTime === 'number' && typeof pair.responsesReceived === 'number' && pair.responsesReceived > 0
        ? pair.totalRoundTripTime / pair.responsesReceived
        : null);

    return {
      rttMs: rttSeconds !== null && Number.isFinite(rttSeconds) ? Math.max(0, Math.round(rttSeconds * 1000)) : null,
      url,
      protocol: protocol ? protocol.toUpperCase() : '',
      connected,
      pairState,
      nominated,
      localCandidateType: String(local?.candidateType || ''),
      remoteCandidateType: String(remote?.candidateType || ''),
    };
  }

  async function refreshRelayStats() {
    if (!callActive) return;
    const snapshots = await Promise.all(Array.from(callPeerMap.values()).map((peer) => readPeerRelayStats(peer).catch(() => null)));
    const valid = snapshots.filter((item): item is RelayStatsSnapshot => Boolean(item));
    const rtts = valid.map((item) => item.rttMs).filter((value): value is number => typeof value === 'number');
    relayRttMs = rtts.length ? Math.round(rtts.reduce((sum, value) => sum + value, 0) / rtts.length) : null;
    relayConnected = valid.some((item) => item.connected);
    const routeSnapshot = valid.find((item) => item.url);
    updateRelayRoute(routeSnapshot?.url || '', routeSnapshot?.protocol || '');
    updateRelayQuality();
    const debugKey = JSON.stringify({
      peers: callPeerMap.size,
      valid: valid.length,
      connected: relayConnected,
      rttMs: relayRttMs,
      provider: relayRoute.provider,
      host: relayRoute.host,
      protocol: relayRoute.protocol,
      states: valid.map((item) => `${item.pairState}:${item.nominated}:${item.localCandidateType}:${item.remoteCandidateType}`),
    });
    if (debugKey !== lastRelayDebugKey) {
      lastRelayDebugKey = debugKey;
      callDebug('relay stats', {
        peers: callPeerMap.size,
        selectedPairs: valid.length,
        connected: relayConnected,
        rttMs: relayRttMs,
        route: relayRoute,
        snapshots: valid.map((item) => ({
          rttMs: item.rttMs,
          connected: item.connected,
          pairState: item.pairState,
          nominated: item.nominated,
          localCandidateType: item.localCandidateType,
          remoteCandidateType: item.remoteCandidateType,
          host: item.url ? getTurnHost(item.url) : '',
          protocol: item.protocol,
        })),
      });
    }
  }

  function startRelayStatsMonitor() {
    if (relayStatsInterval) clearInterval(relayStatsInterval);
    relayStatsInterval = setInterval(() => {
      if (callActive && Date.now() >= iceServersExpiresAt) void rotateCallCredentials();
      if (typeof document !== 'undefined' && document.hidden) return;
      void refreshRelayStats();
    }, 2500);
    void refreshRelayStats();
  }

  function stopRelayStatsMonitor() {
    if (relayStatsInterval) clearInterval(relayStatsInterval);
    relayStatsInterval = undefined;
    relayRttMs = null;
    relayConnected = false;
    relayQuality = 'unknown';
    lastRelayDebugKey = '';
  }

  function isSupportedSdpType(type: unknown): type is RTCSdpType {
    return type === 'offer' || type === 'answer' || type === 'pranswer' || type === 'rollback';
  }

  function isRelayCandidateString(candidate: unknown): candidate is string {
    return typeof candidate === 'string'
      && candidate.length > 0
      && candidate.length <= MAX_ICE_CANDIDATE_CHARS
      && / typ relay(?: |$)/.test(candidate);
  }

  function sanitizeRelayDescription(description: RTCSessionDescription | RTCSessionDescriptionInit | null | undefined): RTCSessionDescriptionInit | undefined {
    if (!description?.type) return undefined;
    if (!isSupportedSdpType(description.type)) return undefined;
    if (!description.sdp) return description.type === 'rollback' ? { type: description.type } : undefined;
    if (description.sdp.length > MAX_SDP_CHARS) return undefined;
    const lines = description.sdp.split(/\r?\n/).filter((line) => {
      if (!line.startsWith('a=candidate:')) return true;
      return isRelayCandidateString(line);
    }).map((line) => line.startsWith('a=candidate:') ? withoutRelatedAddress(line) : line);
    return { type: description.type, sdp: lines.join('\r\n') };
  }

  // A relay candidate may still name the host address it was allocated from; the peer only needs the relay address.
  function withoutRelatedAddress(candidate: string): string {
    return candidate.replace(/ raddr \S+ rport \d+/, ' raddr 0.0.0.0 rport 0');
  }

  function isRelayCandidate(candidate: RTCIceCandidate): boolean {
    return isRelayCandidateString(candidate.candidate);
  }

  function isRelayCandidateInit(candidate: RTCIceCandidateInit | undefined): candidate is RTCIceCandidateInit {
    return Boolean(candidate && isRelayCandidateString(candidate.candidate));
  }

  async function loadIceServers(force = false): Promise<RTCIceServer[]> {
    if (!force && iceServers.length && Date.now() < iceServersExpiresAt) return iceServers;
    if (iceServersLoading) return iceServersLoading;
    iceServersLoading = fetchIceServers().finally(() => { iceServersLoading = null; });
    return iceServersLoading;
  }

  async function fetchIceServers(): Promise<RTCIceServer[]> {
    try {
      const grant = await new Promise<string>((resolve, reject) => {
        if (!ws || ws.readyState !== 1) { reject(new Error('Not connected')); return; }
        const socket = ws;
        const timer = setTimeout(() => { socket.removeEventListener('message', listener); reject(new Error('TURN authorization unavailable')); }, 4000);
        const listener = (event: MessageEvent) => {
          try { const data = JSON.parse(event.data); if (data.type !== 'turn-grant' || typeof data.token !== 'string') return;
            clearTimeout(timer); socket.removeEventListener('message', listener); resolve(data.token);
          } catch {}
        };
        socket.addEventListener('message', listener);
        socket.send(JSON.stringify({ type: 'turn-grant' }));
      });
      const res = await fetch('/api/turn', { cache: 'no-store', headers: { Authorization: `Bearer ${grant}` } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as TurnConfig;
      if (!data.turnReady || !Array.isArray(data.iceServers) || !hasTurnCredentials(data.iceServers)) {
        throw new Error(tApp(dict, 'chat.callTurnRequired', appMode));
      }
      iceServers = data.iceServers;
      iceServersFetchedAt = Date.now();
      iceServersExpiresAt = iceServersFetchedAt + Math.max(30, (data.ttl ?? 300) - TURN_ROTATE_MARGIN_S) * 1000;
      callDebug('turn config loaded', {
        turnReady: data.turnReady,
        ttl: data.ttl ?? null,
        expiresAt: data.expiresAt ?? null,
        servers: describeIceServersForDebug(data.iceServers),
      });
      updateRelayRoute();
      void refreshCloudflareRelayTrace();
    } catch (error) {
      callDebug('turn config error', { error: error instanceof Error ? error.message : 'unknown' });
      iceServers = [];
      iceServersFetchedAt = Date.now();
      iceServersExpiresAt = Date.now() + 30_000;
      updateRelayRoute();
      throw new Error(tApp(dict, 'chat.callTurnRequired', appMode));
    }

    return iceServers;
  }

  const relayBudget = new RelayBudget();
  type Answer = { payload: () => Record<string, unknown> | null; run?: number };
  const answers = new AnswerQueue<Answer>();
  const ANSWER_CHARS = 16_000;
  const answering = new Set<AnswerLane>();
  let callRun = 0;

  // Whatever handles a message or a call signal answers through here and goes on at once. Waiting for the relay budget
  // there would let anyone who asks for enough answers hold up messages, departures and the key change after a leave.
  function queueAnswer(kind: string, to: string, answer: Answer, lane: AnswerLane = 'answer') {
    if (!cryptoKey || !connTag || ws?.readyState !== 1) return;
    answers.put(kind, to, answer, lane);
    void sendAnswers(lane);
  }

  async function sendAnswers(lane: AnswerLane) {
    if (answering.has(lane)) return;
    answering.add(lane);
    try {
      while (answers.waiting(lane)) {
        const wait = relayBudget.wait(ANSWER_CHARS, lane);
        if (wait > 0) {
          await new Promise((resolve) => setTimeout(resolve, Math.min(wait, 500)));
          continue;
        }
        const { payload, run } = answers.take(lane)!;
        const frame = payload();
        if (!frame) continue;
        if (lane === 'keys') relayBudget.noteKeys();
        if (lane === 'presence') relayBudget.notePresence();
        await sendEncryptedControl(frame, true, () => run !== undefined && run !== callRun).catch(() => {});
      }
    } finally {
      answering.delete(lane);
    }
  }

  async function sendEncryptedControl(payload: Record<string, unknown>, urgent = false, stale = () => false): Promise<number> {
    if (!cryptoKey || !ws || ws.readyState !== 1 || !connTag) return 0;
    const conn = connTag;
    const encrypted = await encryptMessage(cryptoKey, JSON.stringify({ ...payload, conn }));
    if (connTag !== conn || stale()) return 0;
    const frame = JSON.stringify({ type: 'message', payload: encrypted, id: genId() });
    for (let wait = 0; !urgent && (wait = relayBudget.wait(frame.length, 'own')) > 0;) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      if (connTag !== conn) return 0;
    }
    relayBudget.note(frame.length);
    ws.send(frame);
    return frame.length;
  }

  async function sendCallSignal(partial: Partial<CallSignal>, rotated = false) {
    if (!clientId || (!callActive && partial.action !== 'leave')) return;
    const signal: CallSignal = {
      type: 'call-signal',
      action: partial.action ?? 'media',
      callId: CALL_ID,
      from: clientId,
      fromAlias: aliasWire(alias),
      fromNick: nickname || undefined,
      mode: 'audio',
      audio: !micMuted,
      video: screenSharing || !cameraOff,
      screen: screenSharing,
      ...(callKeyPair ? { pub: callKeyPair.publicKey } : {}),
      ...(callKem && !partial.candidate ? { kem: callKem.publicKey } : {}),
      ...partial,
    };
    callDebug('call signal out', {
      action: signal.action,
      to: signal.to ? shortPeerId(signal.to) : '',
      hasSdp: Boolean(signal.sdp),
      hasCandidate: Boolean(signal.candidate),
      audio: signal.audio,
      video: signal.video,
      screen: signal.screen,
    });
    const payload = signal as unknown as Record<string, unknown>;
    if (signal.action === 'leave') {
      await sendEncryptedControl(payload, true);
      return;
    }
    const to = signal.to ?? '';
    // A new description already names the candidates found before it.
    if (signal.sdp) answers.drop(to, 'call ice');
    // A rotated media key is not in use yet, and the one before it still is. Their ids count up, so each takes the place of
    // the one before those two.
    const which = signal.action === 'media-key' ? ` ${signal.keyId! & 1}` : signal.candidate ? ` ${signal.candidate.sdpMid} ${signal.candidate.candidate}` : '';
    const kind = `call ${signal.action}${which}`;
    queueAnswer(kind, to, { payload: () => payload, run: callRun }, rotated || (!to && signal.action !== 'presence') ? 'first' : 'answer');
  }

  // Media keys travel inside the room channel and are sealed again for one recipient, so room members outside the call,
  // or who have left it, cannot unwrap them.
  function notePeerMediaKeys(peer: CallPeer, signal: CallSignal): boolean {
    const { pub, kem } = signal;
    if (!pub || !validKemKey(kem) || (peer.mediaPub === pub && peer.mediaKem === kem)) return false;
    if (peer.mediaPub) frameCrypto?.dropPeer(peer.id);
    peer.mediaPub = pub;
    peer.mediaKem = kem;
    peer.sharedKeyId = undefined;
    return true;
  }

  async function shareMediaKey(peerId: string, rotated = false) {
    const peer = callPeerMap.get(peerId);
    const key = peer ? mediaKeys?.keyFor(peer.keyTicket) : null;
    if (!callActive || !callKeyPair || !peer?.mediaPub || !peer.mediaKem || !key) return;
    const raw = key.raw.slice();
    let seal: KemSeal | null = null;
    try {
      seal = kemSeal(peer.mediaKem);
      const wrapped = await wrapMediaKey(await deriveWrapKey(callKeyPair, peer.mediaPub, seal.secret), raw, mediaKeyContext(CALL_ID, clientId, peerId, key.id));
      if (callPeerMap.get(peerId) !== peer) return;
      peer.sharedKeyId = key.id;
      if (mediaKeys?.latest === key) mediaKeys.markShared();
      await sendCallSignal({ action: 'media-key', to: peerId, keyId: key.id, wrapped, e: seal.ciphertext }, rotated);
      callDebug('media key out', { peer: shortPeerId(peerId), keyId: key.id });
    } catch {
    } finally {
      raw.fill(0);
      seal?.secret.fill(0);
    }
  }

  async function acceptMediaKey(signal: CallSignal) {
    const target = frameCrypto;
    if (!target || !callKeyPair || !callKem || !isMediaKeyId(signal.keyId) || !isCallPublicKey(signal.pub) || !validKemCiphertext(signal.e)) return;
    if (!callPeerMap.has(signal.from)) return;
    if (!mediaKeySenders.has(signal.from) && mediaKeySenders.size >= MAX_CALL_PEERS) return;
    let secret: Uint8Array | null = null;
    try {
      secret = kemOpen(callKem.secretKey, signal.e);
      const raw = await unwrapMediaKey(await deriveWrapKey(callKeyPair, signal.pub, secret), signal.wrapped, mediaKeyContext(CALL_ID, signal.from, clientId, signal.keyId));
      if (!raw) return;
      if (frameCrypto !== target || !callPeerMap.has(signal.from)) {
        raw.fill(0);
        return;
      }
      mediaKeySenders.add(signal.from);
      target.setReceiveKey(signal.from, signal.keyId, raw);
      callDebug('media key in', { peer: shortPeerId(signal.from), keyId: signal.keyId });
    } catch {
    } finally {
      secret?.fill(0);
    }
  }

  function requestMediaKey(peerId: string) {
    if (!callActive || !callPeerMap.has(peerId)) return;
    const now = Date.now();
    if (now - (mediaKeyRequestedAt.get(peerId) ?? 0) < MEDIA_KEY_REQUEST_MS) return;
    mediaKeyRequestedAt.set(peerId, now);
    void sendCallSignal({ action: 'media-key-request', to: peerId });
  }

  // Whoever stays after someone leaves moves to a fresh key, so the one who left cannot read what follows, and a newcomer
  // gets only a key made after it joined, so it cannot read what came before.
  function scheduleMediaKeyRotation() {
    if (callActive) mediaKeys?.requestRotation();
  }

  function mediaKeyRotated(key: MediaKey) {
    if (callPeerMap.size) mediaKeys?.markShared();
    callDebug('media key rotated', { keyId: key.id, peers: callPeerMap.size });
    for (const peer of callPeerMap.values()) void shareMediaKey(peer.id, true);
  }

  function failCallEncryption() {
    if (!callActive) return;
    void endCall(true).then(() => { callError = t(dict, 'chat.callE2eeFailed'); });
  }

  function updateServerQuality() {
    if (!connected) {
      serverQuality = 'offline';
      return;
    }
    if (serverLatencyMs === null || !lastServerPongAt) {
      serverQuality = 'unknown';
      return;
    }
    if (Date.now() - lastServerPongAt > 45000) {
      serverQuality = 'poor';
      return;
    }
    if (serverLatencyMs <= 150) {
      serverQuality = 'good';
    } else if (serverLatencyMs <= 350) {
      serverQuality = 'fair';
    } else {
      serverQuality = 'poor';
    }
  }

  function recordServerLatencySample(startedAt: number) {
    if (!startedAt) return;
    serverLatencyMs = Math.max(0, Date.now() - startedAt);
    lastServerPongAt = Date.now();
    updateServerQuality();
  }

  function sendServerPing() {
    if (!ws || ws.readyState !== 1) {
      updateServerQuality();
      return;
    }
    try {
      serverPingSentAt = Date.now();
      ws.send('{"type":"ping"}');
    } catch {
      serverQuality = 'poor';
    }
    updateServerQuality();
  }

  function getRoomTtlSeconds(): number {
    return chatModeTtlSeconds(roomConfig.mode);
  }

  function shouldKeepParticipantHistory(): boolean {
    return chatModeKeepsHistory(roomConfig.mode);
  }

  function genId(): string {
    const arr = crypto.getRandomValues(new Uint8Array(8));
    return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
  }

  function genMessageId(): string {
    return ownedId(mySignerId, genId());
  }

  function genAutoPassword(): string {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    for (;;) {
      const chars = Array.from({ length: 20 }, () => alphabet[randomIndex(alphabet.length)]);
      const password = [0, 5, 10, 15].map(i => chars.slice(i, i + 5).join('')).join('-');
      if (roomPasswordOk(password, '')) return password;
    }
  }

  function genWhiteboardRoomId(): string {
    return `chat-${genId()}${genId()}`;
  }

  function getLocalePrefix(): string {
    return '';
  }

  function normalizeRoomConfig(input: unknown): RoomConfig | null {
    if (!input || typeof input !== 'object') return null;
    const value = input as Partial<RoomConfig>;
    const createdAt = typeof value.createdAt === 'number' ? value.createdAt : Date.now();
    if (value.authMode !== 'password' || value.v !== 3) return null;
    return { mode: normalizeChatMode(value.mode), authMode: 'password', createdAt, v: 3 };
  }

  // Once the key is derived the settings it was made for are final; later server reports can only match them.
  function applyRoomConfig(input: unknown): RoomConfig | null {
    const normalized = normalizeRoomConfig(input);
    if (keyConfig) {
      if (normalized && !sameConfig(normalized, keyConfig)) handleConfigMismatch();
      return keyConfig;
    }
    if (normalized) roomConfig = normalized;
    return normalized;
  }

  function getRoomModeLabel(): string {
    const ttl = getRoomTtlSeconds();
    if (ttl) return t(dict, 'chat.chip.modeDisappearing').replace('{time}', formatDuration(ttl, locale, 'short'));
    return t(dict, 'chat.modeLabelLive');
  }

  function bytesToB64url(bytes: Uint8Array): string {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  async function sha256B64url(input: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
    return bytesToB64url(new Uint8Array(digest));
  }

  const isBurnRecord = (item: { id: string }) => item.id.startsWith(BURN_RECORD_PREFIX);

  function trimLocalHistory(items: LocalHistoryEnvelope[]): LocalHistoryEnvelope[] {
    return [
      ...burnedIds.trim(items.filter(isBurnRecord), (item) => item.id.slice(BURN_RECORD_PREFIX.length), LIVE_SYNC_BURNS),
      ...items.filter((item) => !isBurnRecord(item)).slice(-LOCAL_HISTORY_LIMIT),
    ];
  }

  function readLocalHistory(): LocalHistoryEnvelope[] {
    if (heldHistory) return [...heldHistory];
    if (!localHistoryKey || typeof localStorage === 'undefined') return [];
    try {
      const raw = localStorage.getItem(localHistoryKey);
      const parsed = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) return [];
      return trimLocalHistory(parsed.filter((item): item is LocalHistoryEnvelope =>
        item?.type === 'message' && typeof item.id === 'string' && item.v === 3 && typeof item.sealed === 'string'
      ));
    } catch {
      return [];
    }
  }

  function writeLocalHistory(items: LocalHistoryEnvelope[]) {
    if (heldHistory) {
      heldHistory = trimLocalHistory(items);
      return;
    }
    if (!localHistoryKey || typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(localHistoryKey, JSON.stringify(trimLocalHistory(items)));
    } catch {}
  }

  async function storeLocalSigned(id: string, signed: string, createdAt: number) {
    if (!shouldKeepParticipantHistory() || !localHistoryKey || !localKey || !id || !signed || burnedIds.has(id)) return;
    const epoch = getWipeEpoch();
    const historyKey = localHistoryKey;
    const sealed = await sealLocal(localKey, id, signed);
    // Sealing takes a moment, in which the message can be burned or the app wiped.
    if (burnedIds.has(id) || takenBack.has(id) || historyKey !== localHistoryKey || wipedSince(epoch)) return;
    const items = readLocalHistory();
    if (items.some((item) => item.id === id)) return;
    items.push({ type: 'message', id, v: 3, sealed, createdAt });
    writeLocalHistory(items);
  }

  async function restoreLocalHistory() {
    if (localHistoryLoaded || !cryptoKey || !localKey || !shouldKeepParticipantHistory()) return;
    localHistoryLoaded = true;
    const items = readLocalHistory();
    if (!items.length) return;
    for (const item of [...items].sort((a, b) => Number(isBurnRecord(b)) - Number(isBurnRecord(a)) || (a.createdAt || 0) - (b.createdAt || 0))) {
      const text = await openLocal(localKey, item.id, item.sealed);
      if (!text) continue;
      try {
        await processSigned(JSON.parse(text), { fromHistory: true, origin: 'local', signed: text, createdAt: item.createdAt });
      } catch {}
    }
    previewNewest();
    scrollToBottom(true);
  }

  function getWhiteboardUrl(invite: WhiteboardInvite): string {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://encrypt.click';
    return `${origin}${getLocalePrefix()}/whiteboard/${encodeURIComponent(invite.roomId)}`;
  }

  // Every invite names a new board. Any other name could be one the reader already keeps under a password of its own.
  const INVITED_BOARD_RE = /^chat-[0-9a-f]{32}$/;

  function normalizeWhiteboardInvite(parsed: any): WhiteboardInvite | null {
    if (!parsed || typeof parsed.roomId !== 'string' || typeof parsed.password !== 'string') return null;
    if (!INVITED_BOARD_RE.test(parsed.roomId) || !parsed.password.trim()) return null;
    const who = senderInfo(parsed);
    return {
      roomId: parsed.roomId,
      password: parsed.password,
      sender: who.name,
      color: who.color,
      alias: who.alias,
      createdAt: messageTime(parsed.createdAt),
    };
  }

  function addWhiteboardInviteMessage(invite: WhiteboardInvite, id: string, mine: boolean, author: { pk: string; keyWarning: boolean }) {
    const ttl = roomConfig.mode === 'live' ? 0 : Math.max(getRoomTtlSeconds() || 300, 300);
    messages = keepRows([...messages, {
      id,
      text: '',
      sender: invite.sender,
      initials: getInitials(invite.sender),
      alias: invite.alias,
      color: invite.color,
      mine,
      time: Date.now(),
      ttl,
      remaining: ttl,
      whiteboard: invite,
      revealed: true,
      ...author,
    }]);
    followIncoming(mine);
  }

  async function createWhiteboardInvite() {
    if (!cryptoKey || !ws || !connected || !verified) return;
    composerMenuOpen = false;
    const child = appMode ? null : window.open('about:blank', '_blank');

    const invite: WhiteboardInvite = {
      roomId: genWhiteboardRoomId(),
      password: genAutoPassword(),
      sender: identity.name,
      color: identity.color,
      alias,
      createdAt: Date.now(),
    };
    const msgId = genMessageId();
    const payload: ChatPayload = {
      type: 'whiteboard-invite',
      id: msgId,
      roomId: invite.roomId,
      password: invite.password,
      alias: aliasWire(alias), nick: nickname || undefined,
      createdAt: invite.createdAt,
    };
    await sendContent(payload, invite.createdAt);
    seenMessageIds.add(seenKey(mySignerId, msgId));
    addWhiteboardInviteMessage(invite, msgId, true, { pk: mySignerId, keyWarning: false });
    openWhiteboardNewTab(invite, child);
  }

  async function sendContent(payload: ChatPayload, createdAt: number): Promise<{ signed: string }> {
    const { signed, wire } = await buildContent(payload);
    transmit(wire, payload.id!, createdAt);
    return { signed };
  }

  async function buildContent(payload: ChatPayload): Promise<{ signed: string; wire: string }> {
    if (fsSession) {
      const signed = await signForRoom(payload, false);
      return { signed, wire: await encryptMessage(cryptoKey!, JSON.stringify(await fsSession.seal(signed))) };
    }
    const signed = await signForRoom(payload, true);
    return { signed, wire: await sealMessage(cryptoKey!, signed) };
  }

  function transmit(wire: string, id: string, createdAt: number): boolean {
    if (netOffline || !ws || ws.readyState !== 1 || !joinedRoom) return false;
    try {
      const frame = JSON.stringify({ type: 'message', payload: wire, id: idNonce(id), createdAt });
      relayBudget.note(frame.length);
      ws.send(frame);
      return true;
    } catch {
      return false;
    }
  }

  let outbox: ChatPayload[] = [];
  let outboxFlush = false;
  let flushAgain = false;

  const SLOW_SEND_MS = 1500;
  const ACK_TIMEOUT_MS = 12000;
  const ACK_MAX_TRIES = 3;
  let relayAcks = false;
  type Inflight = { payload: ChatPayload; signed: string; createdAt: number; at: number; keep: boolean };
  const inflight = new Map<string, Inflight>();
  const sendTries = new Map<string, number>();
  const failedPayloads = new Map<string, ChatPayload>();
  let ackWatch: ReturnType<typeof setInterval> | undefined;

  function patchMessage(id: string, patch: Partial<Message>) {
    if (messages.some((m) => m.id === id)) messages = messages.map((m) => (m.id === id ? { ...m, ...patch } : m));
  }

  const slowTimers = new Set<ReturnType<typeof setTimeout>>();

  function markSlowLater(id: string) {
    const timer = setTimeout(() => {
      slowTimers.delete(timer);
      const m = messages.find((x) => x.id === id);
      if (m && (m.pending || m.unacked) && !m.slow) patchMessage(id, { slow: true });
    }, SLOW_SEND_MS);
    slowTimers.add(timer);
  }

  function awaitAck(payload: ChatPayload, signed: string, createdAt: number, keep: boolean) {
    inflight.set(payload.id!, { payload, signed, createdAt, at: Date.now(), keep });
    markSlowLater(payload.id!);
    if (ackWatch) return;
    ackWatch = setInterval(() => {
      if (!inflight.size) { clearInterval(ackWatch); ackWatch = undefined; return; }
      const now = Date.now();
      if (![...inflight.values()].some((x) => now - x.at > ACK_TIMEOUT_MS)) return;
      requeueInflight(true);
      if (ws && ws.readyState === 1) ws.reconnect();
    }, 1000);
  }

  function onRelayAck(id: string, ok: boolean) {
    const item = inflight.get(id);
    if (!item) return;
    inflight.delete(id);
    sendTries.delete(id);
    if (cancelled(id)) return;
    if (!ok) {
      sendFailed(item.payload);
      return;
    }
    if (item.payload.type === 'message-burn') {
      burnDelivered(item.payload.target!);
      return;
    }
    if (item.keep) void storeLocalSigned(id, item.signed, item.createdAt).catch(() => {});
    patchMessage(id, { pending: false, unacked: false, slow: false, failed: false, signed: item.signed });
  }

  function sendFailed(payload: ChatPayload) {
    if (payload.type === 'message-burn') {
      if (ownsId(mySignerId, payload.target)) noteBurnWaiting();
      return;
    }
    failedPayloads.set(payload.id!, payload);
    patchMessage(payload.id!, { pending: false, unacked: false, slow: false, failed: true });
  }

  function requeueInflight(countTry = false) {
    if (!inflight.size) return;
    const items = [...inflight.values()].sort((a, b) => a.createdAt - b.createdAt);
    inflight.clear();
    const back: ChatPayload[] = [];
    for (const item of items) {
      const id = item.payload.id!;
      const tries = (sendTries.get(id) ?? 0) + (countTry ? 1 : 0);
      sendTries.set(id, tries);
      if (tries >= ACK_MAX_TRIES) {
        sendTries.delete(id);
        sendFailed(item.payload);
        continue;
      }
      back.push(item.payload);
      patchMessage(id, { pending: true, unacked: false });
    }
    const queued = new Set(outbox.map((p) => p.id));
    outbox = [...back.filter((p) => !queued.has(p.id)), ...outbox];
  }

  async function flushOutbox() {
    if (outboxFlush) { flushAgain = true; return; }
    if (!outbox.length && !fileOutbox.length) return;
    if (!cryptoKey || !ws || ws.readyState !== 1 || !joinedRoom) return;
    if (roomConfig.mode === 'live' && !fsSession) return;
    outboxFlush = true;
    try {
      const pendingItems = outbox;
      outbox = [];
      const requeue: ChatPayload[] = [];
      for (const payload of pendingItems) {
        const msgId = payload.id!;
        if (cancelled(msgId)) continue;
        const createdAt = typeof payload.createdAt === 'number' ? payload.createdAt : Date.now();
        try {
          const { signed, wire } = await buildContent(payload);
          if (cancelled(msgId)) continue;
          if (!transmit(wire, msgId, createdAt)) { requeue.push(payload); continue; }
          const burning = payload.type === 'message-burn';
          const keepIt = !burning && !payload.once && !payload.ttl;
          if (relayAcks) {
            awaitAck(payload, signed, createdAt, keepIt);
            patchMessage(msgId, { pending: false, unacked: true, failed: false });
            continue;
          }
          if (burning) burnDelivered(payload.target!);
          if (keepIt) void storeLocalSigned(msgId, signed, createdAt).catch(() => {});
          messages = messages.map((m) => (m.id === msgId ? { ...m, pending: false, failed: false, signed } : m));
        } catch {
          requeue.push(payload);
        }
      }
      if (requeue.length) outbox = [...requeue.filter((payload) => !cancelled(payload.id!)), ...outbox];

      const files = fileOutbox;
      fileOutbox = [];
      for (const item of files) {
        if (cancelled(item.msgId)) continue;
        if (netOffline || uploading || !ws || ws.readyState !== 1 || !joinedRoom) { fileOutbox = [item, ...fileOutbox]; continue; }
        try {
          await sendFile(item.file, { voiceSeconds: item.voiceSeconds, queued: item });
        } catch {
          if (!cancelled(item.msgId)) fileOutbox = [...fileOutbox, item];
        }
      }
    } finally {
      outboxFlush = false;
      if (flushAgain) {
        flushAgain = false;
        void flushOutbox();
      }
    }
  }

  type FileOutboxItem = { msgId: string; file: File; voiceSeconds?: number; once: boolean; ttl?: number };
  let fileOutbox: FileOutboxItem[] = [];

  // A lifetime asked for with !N replaces the room's.
  function messageLifetime(once: boolean, asked?: number): number {
    const ttl = asked ?? (roomConfig.mode === 'live' ? 0 : getRoomTtlSeconds());
    if (!once) return ttl;
    return ttl > 0 ? Math.min(ttl, ONCE_TTL_SECONDS) : ONCE_TTL_SECONDS;
  }

  function queueFileMessage(file: File, voiceSeconds?: number, ttl?: number) {
    const msgId = genMessageId();
    const createdAt = Date.now();
    const once = onceEnabled;
    fileOutbox = [...fileOutbox, { msgId, file, voiceSeconds, once, ttl }];
    seenMessageIds.add(seenKey(mySignerId, msgId));
    const fileTtl = messageLifetime(once, ttl);
    const voiceMeta = voiceSeconds === undefined ? {} : { voice: true as const, duration: voiceSeconds };
    messages = [...messages, {
      id: msgId, text: '', sender: identity.name, initials: myInitials, alias, nick: nickname || undefined,
      color: identity.color, mine: true, time: createdAt,
      ttl: fileTtl, remaining: fileTtl,
      file: { name: file.name, size: file.size, urls: [], key: '', ...voiceMeta },
      once, revealed: true, pk: mySignerId, pending: true,
    }];
    onceEnabled = false;
    scrollToBottom(true);
    if (netOffline) onNotice?.(t(dict, 'chat.offlineSend'));
  }

  function retryQueued(msg: Message) {
    if (!msg.failed) return;
    const payload = failedPayloads.get(msg.id);
    if (payload) {
      failedPayloads.delete(msg.id);
      if (!outbox.some((p) => p.id === msg.id)) outbox = [...outbox, payload];
    }
    messages = messages.map((m) => (m.id === msg.id ? { ...m, failed: false, pending: true, slow: false } : m));
    markSlowLater(msg.id);
    void flushOutbox();
  }

  function presenceFields(): Record<string, unknown> {
    return {
      alias: aliasWire(alias), nick: nickname || undefined, clientId,
      ...(fsSession ? { fs: fsSession.publicKey, kem: fsSession.kemPublicKey } : {}),
    };
  }

  function sendPresence(want = false) {
    queueAnswer(want ? 'want' : 'presence', '', {
      payload: () => {
        const wanted = want ? (fsSession?.wanted() ?? []).slice(0, 64) : [];
        return want && !wanted.length ? null : { type: 'presence', ...presenceFields(), ...(want ? { want: wanted } : {}) };
      },
    }, want ? 'keys' : 'presence');
  }

  // The session keeps the grants, one frame for each chain, since a grant of a newer chain opens nothing sent under an older one.
  function sendGrants() {
    queueAnswer('fs-key', '', {
      payload: () => {
        const grants = fsSession?.takeGrants() ?? null;
        if (fsSession?.grantsWaiting) sendGrants();
        return grants;
      },
    }, 'keys');
  }

  function scheduleWant() {
    if (wantTimer) return;
    wantTimer = setTimeout(() => {
      wantTimer = undefined;
      if (fsSession?.wanted().length) sendPresence(true);
    }, 1500);
  }

  async function onMemberLeft(gone?: string) {
    const signer = gone ? [...liveClients].find(([, ids]) => ids.has(gone))?.[0] : undefined;
    if (gone && signer) {
      liveSync.left(signer, gone);
      clientDeparted(gone, signer);
    }
    if (fsSession) await fsSession.memberLeft(gone);
    if (fsSession) sendPresence();
  }

  // Runs for every departure the relay reports, whether or not this member's own password has been confirmed yet.
  function revokeCallMember(gone: string) {
    // Another connection of this member can use this tab's id, and closing it must not take this tab out of the call.
    if (gone === clientId) return;
    pendingIce.delete(gone);
    mediaKeySenders.delete(gone);
    frameCrypto?.dropPeer(gone);
    clearDeferredSignal(gone);
    if (callActive) {
      if (callPeerMap.has(gone)) removeCallPeer(gone);
      else scheduleMediaKeyRotation();
    }
    dropCallParticipant(gone);
    if (activeCallNotice?.from === gone) activeCallNotice = null;
  }

  // Without a connection nobody can be told apart from someone who left, so presence is learnt again after rejoining.
  function resetPresence() {
    connectionClients.clear();
    const present = [...liveClients].flatMap(([pk, ids]) => (ids.size && pk !== mySignerId ? [pk] : []));
    liveClients.clear();
    for (const pk of present) {
      absences.lost(pk);
      awaitReturn(pk, MEMBER_LEAVE_GRACE_MS);
    }
    onlineUsers = [];
    typers = [];
    liveSync.rejoined();
    refreshOnline();
  }

  function fsMember(parsed: any, signer: string): FsMember | null {
    return validEphemeralKey(parsed.fs) && validKemKey(parsed.kem) && typeof parsed.clientId === 'string' ? { clientId: parsed.clientId, pk: signer, pub: parsed.fs, kem: parsed.kem } : null;
  }

  // Messages kept here are signed plaintext, and a newcomer gets them sealed for it alone under a fresh pairwise key:
  // the signatures still verify, but nothing that crossed the relay earlier becomes readable with that newcomer's keys.
  const liveSync = new LiveSyncScheduler(sendLiveHistorySync);
  const syncInbox = new LiveSyncInbox();

  async function sendLiveHistorySync(member: FsMember) {
    const session = fsSession;
    const socket = ws;
    if (roomConfig.mode !== 'live' || !session) return;
    const shared = messages
      .filter((msg) => !msg.whiteboard && !msg.ttl && msg.pk && msg.signed && (msg.text || msg.file) && !burnedIds.has(msg.id))
      .slice(-LIVE_SYNC_MESSAGES);
    const ids = new Set(shared.map((msg) => msg.id));
    const items = [...reactionLog.filter((entry) => ids.has(entry.target)).map((entry) => entry.signed), ...shared.map((msg) => msg.signed!)];
    const stillThere = () => fsSession === session && ws === socket && socket?.readyState === 1 && Boolean(liveClients.get(member.pk)?.has(member.clientId));
    for (const batch of [...planSyncBatches(burnLog.map((entry) => entry.signed)), ...planSyncBatches(items)]) {
      if (!stillThere()) return;
      const sent = await sendEncryptedControl(await session.sealSync(member, batch));
      await new Promise((resolve) => setTimeout(resolve, syncPauseMs(sent)));
    }
  }

  async function receiveLiveHistorySync(signer: string, payload: any) {
    if (roomConfig.mode !== 'live' || !fsSession || typeof payload.c !== 'string' || !syncInbox.admit(signer, payload.c.length)) return;
    const items = await fsSession.openSync(signer, payload);
    if (!items) return;
    if (!syncInbox.take(signer, items.length)) return;
    if (await applyLiveHistorySync(items, signerTag(signer))) announceReturn();
    else syncInbox.reject(signer);
  }

  async function applyLiveHistorySync(items: string[], via: string): Promise<boolean> {
    const screened = await screenSyncItems(items, channelId, (value) => seenMessageIds.has(seenKey(String(value._pk), String(value.id))));
    if (!screened) return false;
    const before = messages.length;
    screened.sort((a, b) => Number(b.value.type === 'message-burn') - Number(a.value.type === 'message-burn'));
    for (const { value, signer, signed } of screened) {
      try {
        await processSigned(value, { fromHistory: true, origin: 'sync', signed, signer, via });
      } catch {}
    }
    if (messages.length !== before) {
      messages = [...messages].sort((a, b) => a.time - b.time);
      previewNewest();
      scrollToBottom();
    }
    return true;
  }

  async function openWhiteboardNewTab(invite: WhiteboardInvite, opened?: Window | null) {
    composerMenuOpen = false;
    if (appMode && onOpenBoardApp) {
      onOpenBoardApp(invite.roomId, invite.password);
      return;
    }
    const url = getWhiteboardUrl(invite);
    // Awaited before the tab moves on, because its storage cannot be reached from here afterwards.
    const leaveInvite = async (storage: Storage) => {
      await notePasswordFromLink('whiteboard', invite.roomId, invite.password, storage);
      storage.setItem(`wb-pw:${invite.roomId}`, invite.password);
    };
    const child = opened !== undefined ? opened : typeof window !== 'undefined' ? window.open('about:blank', '_blank') : null;
    if (child) {
      try {
        await leaveInvite(child.sessionStorage);
        child.location.href = url;
        return;
      } catch {
        child.close();
      }
    }
    if (typeof window !== 'undefined') {
      await leaveInvite(sessionStorage);
      window.location.href = url;
    }
  }

  function chooseFileUpload() {
    composerMenuOpen = false;
    fileInputEl?.click();
  }

  async function initChat() {
    if (typeof window === 'undefined') return;
    checkingRoom = true;
    if (appShotsEnabled()) {
      roomConfig = { mode: 'live', authMode: 'password', createdAt: Date.now(), v: 3 };
      needsPassword = false;
      checkingRoom = false;
      verifying = false;
      everVerified = true;
      verified = true;
      connected = true;
      historyReady = true;
      mySignerId = SHOT_SIGNER;
      identity = { name: t(dict, 'chat.you'), color: aliasColor({ a: 3, n: 7, h: 142 }) };
      const materialThread = roomId === SHOT_CHAT_ROOM_MATERIAL;
      messages = (materialThread ? shotMaterialChatMessages(dict) : shotChatMessages(dict)) as Message[];
      for (const member of shotMembers(dict)) {
        noteMember(member.pk, member);
      }
      for (const event of (materialThread ? shotMaterialReactions(dict) : shotReactions(dict))) reactionBook.apply(event);
      reactionTick += 1;
      appCallState = { ready: true, joining: false, active: false };
      reportConn();
      return;
    }
    const linked = takeRoomKeyFromHash();
    if (!linked) await dropForgottenPassword('chat', roomId);
    if (destroyed) return;
    // The app lock covers the app screens only, so the standalone page must not let a kept password in behind it.
    const kept = !appMode && isAppLocked() ? null : sessionStorage.getItem(`chat-pw:${roomId}`);
    const storedConfig = sessionStorage.getItem('chat-room-config');
    if (storedConfig) {
      sessionStorage.removeItem('chat-room-config');
      try {
        const stored = JSON.parse(storedConfig);
        // One left by a room that never opened, or older than the link used now, says nothing about this room.
        if (stored?.room === roomId && !linked) {
          weakOk = stored.weakOk === true;
          pendingRoomConfig = normalizeRoomConfig(stored);
          if (pendingRoomConfig) roomConfig = pendingRoomConfig;
          if (stored.created === true && kept) sharePassword = kept;
        }
      } catch {}
    }
    if (linked) void notePasswordFromLink('chat', roomId, linked);
    const remembered = linked || kept;
    if (remembered) {
      passwordInput = remembered;
      await enterWithPassword(remembered);
    } else if (!(savedPasswordReady && await usePasskeyPassword(false))) {
      checkingRoom = false; needsPassword = true;
    }
  }

  $: invitePassword = sharePassword || passwordInput.trim();
  $: shareUrl = typeof window === 'undefined' ? '' : appMode
    ? `${location.origin}${getLocalePrefix()}/app?room=${encodeURIComponent(roomId)}`
    : `${location.origin}${location.pathname}`;

  $: inviteKind = callActive || activeCallNotice ? ('call' as const) : ('chat' as const);
  $: inviteMessage = shareUrl ? inviteText(dict, inviteKind, invitePassword ? withRoomKey(shareUrl, invitePassword) : shareUrl, !invitePassword) : '';

  async function copyShareLink() {
    if (roomLocked) { openInvite(); return; }
    try {
      await navigator.clipboard.writeText(inviteMessage);
      shareCopiedLink = true;
      setTimeout(() => { shareCopiedLink = false; }, 1500);
    } catch {}
  }

  async function usePasskeyPassword(showFailure: boolean): Promise<boolean> {
    if (!appMode || !onSavedPassword) return false;
    const saved = await onSavedPassword().catch(() => null);
    if (!saved) {
      if (showFailure) passwordError = t(dict, 'rooms.unlockFailed');
      return false;
    }
    passwordInput = saved;
    vouchForPassword('chat', roomId);
    await enterWithPassword(saved);
    return true;
  }

  async function submitPassword() {
    passwordError = '';
    if (!passwordInput.trim()) { passwordError = t(dict, 'chat.errorEnterPassword'); return; }
    vouchForPassword('chat', roomId);
    await enterWithPassword(passwordInput.trim());
  }

  function retryPasswordEntry() {
    clearVerificationTimeout();
    needsPassword = false;
    checkingRoom = true;
    passwordInput = '';
    sharePassword = '';
    try { sessionStorage.removeItem(`chat-pw:${roomId}`); } catch {}
    pendingSecret = null;
    cryptoKey = null;
    dropForwardSecrecy();
    keyConfig = null;
    roomMissing = false;
    verified = false;
    verifying = false;
    joinedRoom = false;
    ws?.close();
    ws = null;
    everVerified = false;
    checkingRoom = false; needsPassword = true;
  }

  function clearVerificationTimeout() {
    if (!verificationTimeout) return;
    clearTimeout(verificationTimeout);
    verificationTimeout = undefined;
  }

  function markVerified() {
    clearVerificationTimeout();
    verified = true;
    everVerified = true;
    verifying = false;
    offerPendingSafetyCompares();
  }

  function startPasswordVerification(activePeerCount: number) {
    clearVerificationTimeout();
    verifying = true;
    verified = false;

    if (activePeerCount <= 0) {
      markVerified();
      return;
    }

    verificationTimeout = setTimeout(() => {
      if (verifying && !verified) markVerified();
    }, 4000);
  }

  async function announceJoined(activePeerCount?: number) {
    if (!cryptoKey || !ws || ws.readyState !== 1) return;
    // A background iOS tab must not complete join; PartySocket may open while still hidden.
    if (isIosDevice() && !callActive && (socketPaused || (typeof document !== 'undefined' && document.hidden))) {
      try { ws.close(1000, 'hidden'); } catch {}
      return;
    }

    if (disconnectedAt && Date.now() - disconnectedAt >= MEMBER_LEAVE_GRACE_MS) {
      joinAnnounced = false;
      joinAfterAbsence = true;
      try { localStorage.removeItem('encrypt:joined:' + roomId); } catch {}
    }
    disconnectedAt = 0;

    joinedRoom = true;
    absences.joined();
    for (const pk of new Set([...absences.missing(), ...heldNotices.keys()])) awaitReturn(pk, PRESENCE_ROUND_MS);
    ws.send(JSON.stringify({ type: 'join', token: accessToken, pass: roomPass(), config: pendingRoomConfig || roomConfig }));
    sendPushMute();
    void syncPush();
    queueOwedBurns();
    void flushOutbox();

    historyReady = serverPresence <= 1;
    if (!historyReady) setTimeout(() => { historyReady = true; }, 1500);

    if (typeof activePeerCount === 'number') {
      startPasswordVerification(activePeerCount);
    } else {
      verifying = true;
      verified = false;
    }

    const challenge = joinChallenge.issue();
    await sendEncryptedControl({ type: 'verify', challenge, ...presenceFields() }, true);
  }

  let acceptedPassword = '';
  let reportedPassword = '';
  let passwordConfirmed = false;
  $: if (acceptedPassword && !passwordConfirmed && (sharePassword || messages.some((m) => !m.mine && !!m.pk && m.pk !== mySignerId))) passwordConfirmed = true;
  $: if (verified && passwordConfirmed && acceptedPassword && acceptedPassword !== reportedPassword) {
    reportedPassword = acceptedPassword;
    onPasswordAccepted?.(acceptedPassword);
  }

  // Another password leads to another room, which must hear nothing about who was missed in this one.
  function forgetChannel() {
    heldPass = undefined;
    for (const timer of leaveTimers.values()) clearTimeout(timer);
    leaveTimers.clear();
    heldNotices.clear();
    absences.clear();
  }

  async function enterWithPassword(pwd: string) {
    try {
      const epoch = getWipeEpoch();
      const secret = await roomSecret(pwd, roomId, 'chat');
      // Left, wiped or locked while the key was derived: nothing may be stored for this room any more.
      if (destroyed || wipedSince(epoch)) return;
      if (!appMode && isAppLocked()) {
        checkingRoom = false;
        needsPassword = true;
        return;
      }
      if (channelId && channelId !== secret.channel) forgetChannel();
      accessToken = secret.token; channelId = secret.channel;
      if (!(await setupIdentity(`chat:${channelId}`, pwd))) return;
      if (destroyed || wipedSince(epoch)) return;
      pendingSecret = secret;
      acceptedPassword = pwd;
      needsPassword = false;
      try { if (keepsRecords) sessionStorage.setItem(`chat-pw:${roomId}`, pwd); } catch {}
      void noteKeptPassword('chat', roomId);
      checkingRoom = true;
      // The mode this device last saw for the room keys its local history, so it outranks a saved entry that says otherwise.
      const remembered = rememberedMode()?.split(':')[1];
      if (pendingRoomConfig && remembered && normalizeChatMode(remembered) !== pendingRoomConfig.mode) {
        pendingRoomConfig = { ...pendingRoomConfig, mode: normalizeChatMode(remembered) };
      }
      // A saved entry may create the room, so a password too weak for a new one has to be checked against the server.
      if (pendingRoomConfig && !weakOk && !roomPasswordOk(pwd, roomId)) pendingRoomConfig = null;
      weakOk = false;
      if (pendingRoomConfig) {
        roomConfig = pendingRoomConfig;
        await unlockRoom(pendingRoomConfig);
        return;
      }
      ws?.close();
      ws = null;
      connectWs();
    } catch {
      passwordError = t(dict, 'chat.errorDeriveKey');
      checkingRoom = false;
      needsPassword = true;
    }
  }

  function sameConfig(a: RoomConfig, b: RoomConfig): boolean {
    return a.mode === b.mode && a.v === b.v;
  }

  function rememberedMode(): string | null {
    try { return localStorage.getItem(`${MODE_PREFIX}${channelId}`); } catch { return null; }
  }

  async function openWithConfig(config: RoomConfig | null) {
    if (!pendingSecret || cryptoKey) return;
    const next = roomLookup(config, rememberedMode());
    if (next === 'missing' && appMode && (roomPasswordOk(acceptedPassword, roomId) || rememberedMode())) {
      const remembered = rememberedMode()?.split(':')[1];
      const created: RoomConfig = { mode: normalizeChatMode(remembered ?? roomConfig.mode), authMode: 'password', createdAt: Date.now(), v: 3 };
      pendingRoomConfig = created;
      await unlockRoom(created);
    } else if (next === 'missing') {
      pendingSecret = null;
      roomMissing = true;
      checkingRoom = false;
      ws?.close();
      ws = null;
    } else if (next === 'mismatch') {
      handleConfigMismatch();
    } else if (config) {
      await unlockRoom(config);
    }
  }

  async function unlockRoom(config: RoomConfig) {
    const secret = pendingSecret;
    if (!secret) return;
    pendingSecret = null;
    keyConfig = config;
    roomConfig = config;
    cryptoKey = await roomMessageKey(secret.base, config.mode);
    const fsSecret = await roomForwardSecret(secret.base, config.mode);
    localKey = await forwardLocalKey(fsSecret);
    fsSession?.destroy();
    fsSession = await ForwardSecrecySession.create({
      channel: channelId,
      self: { pk: roomIdentity!.publicKey, clientId },
      secret: fsSecret,
      send: async (payload) => { await sendEncryptedControl(payload, true); },
      grantsReady: () => sendGrants(),
      present: (signer) => connectionClients.present(signerTag(signer)),
      firstHeard: (signer) => connectionClients.firstHeard(signerTag(signer)),
      stayed: (signer) => connectionClients.stayed(signerTag(signer)),
    });
    fsSecret.fill(0);
    if (destroyed) { cryptoKey = null; dropForwardSecrecy(); return; }
    try { if (mayStore()) localStorage.setItem(`${MODE_PREFIX}${channelId}`, configStamp(config)); } catch {}
    onRoomMode?.(config.mode);
    localHistoryKey = `${LOCAL_HISTORY_PREFIX}${roomId}:${channelId}`;
    localHistoryLoaded = false;
    needsPassword = false;
    checkingRoom = false;
    await restoreLocalHistory();
    if (destroyed) return;
    void restoreScheduledDrafts();
    await restoreOutbox();
    if (ws && ws.readyState === 1) {
      await announceJoined(serverPresence);
    } else if (!ws) {
      connectWs();
    }
  }

  function dropForwardSecrecy() {
    fsSession?.destroy();
    fsSession = null;
    localKey = null;
    clearTimeout(wantTimer);
    wantTimer = undefined;
  }

  // A server that reports different settings than the key was made for is either lying or serving another room.
  function handleConfigMismatch() {
    configChanged = true;
    pendingSecret = null;
    checkingRoom = false;
    verifying = false;
    dropForwardSecrecy();
    cleanupCall();
    ws?.close();
    ws = null;
  }

  function storeTrust(table: TrustTable) {
    if (mayStore()) saveTrustTable(trustRoom, table);
  }

  async function setupIdentity(room: string, pwd: string): Promise<boolean> {
    const epoch = getWipeEpoch();
    try {
      roomIdentity = await loadRoomIdentity(room);
    } catch {
      checkingRoom = false;
      unsupportedBrowser = true;
      return false;
    }
    if (destroyed || wipedSince(epoch)) return false;
    const chosen = takeChosenLabel(roomId);
    ({ alias, nick: nickname } = loadLabel(room, pwd === sharePassword ? chosen : null));
    identity = { name: nickname || aliasName(dict, alias), color: aliasColor(alias) };
    mySignerId = roomIdentity.publicKey;
    clientId = ownedId(mySignerId, genId());
    trustRoom = room;
    trustTable = loadTrustTable(trustRoom);
    verifiedPks = loadVerified(trustRoom);
    loadBurned(trustRoom);
    const mine = myLabelKey();
    if (!trustTable[mine]?.includes(mySignerId)) {
      bindLabel(trustTable, mine, mySignerId);
      storeTrust(trustTable);
    }
    myKeyCode = await keyCode(mySignerId);
    return true;
  }

  function askForPassword() {
    if (cryptoKey) return;
    checkingRoom = false;
    verifying = false;
    needsPassword = true;
  }

  let serverPresence = 0;
  let joinedRoom = false;
  // What the relay calls this connection. Known from its first message on, and nothing may be announced before that.
  let connTag = '';
  let onConnTag: () => void = () => {};

  function readConnTag(event: MessageEvent) {
    try {
      const data = JSON.parse(event.data);
      if (data?.type !== 'init' || typeof data.tag !== 'string') return;
      connTag = data.tag;
      onConnTag();
    } catch {}
  }

  let heartbeatInterval: ReturnType<typeof setInterval> | undefined;
  let verificationTimeout: ReturnType<typeof setTimeout> | undefined;

  function connectWs() {
    // Nothing would ever close a socket opened after the component is gone.
    if (destroyed) return;
    verifying = true;
    serverConnectStartedAt = Date.now();
    ws = new PartySocket({
      host: partyHost || window.location.host,
      party: 'main',
      room: channelId,
      minReconnectionDelay: 500,
      maxReconnectionDelay: 8000,
      reconnectionDelayGrowFactor: 1.4,
      connectionTimeout: 8000,
      maxRetries: Infinity,
    });
    let opened = false;
    ws.addEventListener('open', async () => {
      connected = true;
      connTag = '';
      relayBudget.clear();
      answers.drop();
      const tagged = new Promise<void>((resolve) => { onConnTag = resolve; });
      recordServerLatencySample(serverConnectStartedAt);
      if (opened) {
        await fsSession?.reconnected();
        // Whoever left while this connection was down was never reported.
        scheduleMediaKeyRotation();
      }
      opened = true;
      if (cryptoKey) {
        await tagged;
        await announceJoined();
      }
      sendServerPing();
      restartDisconnectedPeers();
      if (callActive) {
        for (const peer of callPeerMap.values()) {
          if (peer.needsRenegotiation || !peerMediaConnected(peer.pc)) {
            void createAndSendOffer(peer, true, !peerMediaConnected(peer.pc));
          }
        }
        void sendCallSignal({ action: 'presence' }).catch(() => {});
      }
      void flushOutbox();
    });
    ws.addEventListener('close', (event) => {
      if (event.code === 4008 && event.reason === 'ROOM_FULL') {
        roomFull = true;
        checkingRoom = false;
        verifying = false;
        try { ws?.close(); } catch {}
      }
      if (event.code === 4001) shutOut();
      connected = false;
      joinedRoom = false;
      connTag = '';
      requeueInflight();
      noteSocketGone();
      inbound = inbound.then(resetPresence).catch(() => {});
      serverLatencyMs = null;
      serverConnectStartedAt = 0;
      updateServerQuality();
    });
    ws.addEventListener('error', () => {
      // A socket error is a network problem, not a wrong password; the handshake timeout decides that.
    });
    // Messages are handled one at a time in arrival order: a chain key has to be in place before the messages sealed with it.
    ws.addEventListener('message', (event) => {
      if (!connTag) readConnTag(event);
      inbound = inbound.then(() => handleServerMessage(event)).catch(() => {});
    });

    if (heartbeatInterval) clearInterval(heartbeatInterval);
    heartbeatInterval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      sendServerPing();
    }, 10000);
  }

  function shutOut() {
    dropRoomPass();
    roomLocked = false;
    lockedOut = true;
    checkingRoom = false;
    verifying = false;
    try { ws?.close(); } catch {}
  }

  function setRoomLocked(locked: boolean, pass?: unknown) {
    if (locked) keepRoomPass(pass);
    else dropRoomPass();
    if (roomLocked === locked) return;
    roomLocked = locked;
    addSystemMessage(t(dict, locked ? 'common.roomLock.on' : 'common.roomLock.off'), 0);
    haptic(locked ? 'medium' : 'light');
    if (locked) pulse(messagesEl?.closest('.chat-container'));
  }

  function toggleRoomLock() {
    if (ws?.readyState === 1) ws.send(JSON.stringify({ type: roomLocked ? 'unlock' : 'lock' }));
  }

  function retryRoom() {
    roomFull = false;
    lockedOut = false;
    checkingRoom = !cryptoKey;
    if (cryptoKey && !verified) verifying = true;
    try { ws?.reconnect(); } catch {}
  }

  async function handleServerMessage(event: MessageEvent) {
    let data: any;
    try { data = JSON.parse(event.data); } catch { return; }

    if (data.type === 'ack' || data.type === 'nack') {
      if (typeof data.id === 'string') onRelayAck(ownedId(mySignerId, data.id), data.type === 'ack');
      return;
    }
    if (data.type === 'locked' || data.type === 'unlocked') {
      setRoomLocked(data.type === 'locked', data.pass);
      return;
    }
    if (data.type === 'init') {
      if (data.locked === true && !roomPass()) {
        shutOut();
        return;
      }
      lockedOut = false;
      if (roomLocked && data.locked !== true) setRoomLocked(false);
      roomLocked = data.locked === true;
      relayAcks = data.acks === true;
      pushKey = typeof data.push === 'string' ? data.push : '';
      serverPresence = typeof data.presence === 'number' ? data.presence : 0;
      lastPresenceCount = serverPresence;
      presenceState.last = serverPresence;
      const config = applyRoomConfig(data.config);
      if (!cryptoKey && pendingSecret) {
        await openWithConfig(config);
        return;
      }
      if (!cryptoKey) {
        askForPassword();
        return;
      }
      if (verifying) {
        startPasswordVerification(serverPresence);
      }
      return;
    }
    if (data.type === 'room-config') {
      const config = applyRoomConfig(data.config);
      if (!cryptoKey && pendingSecret && config) await openWithConfig(config);
      else if (!cryptoKey && config) askForPassword();
      return;
    }
    if (data.type === 'push-unsubscribed') {
      confirmPushMute(data);
      return;
    }
    if (data.type === 'pong') {
      const sentAt = typeof data.t === 'number' ? data.t : serverPingSentAt;
      if (sentAt) {
        serverLatencyMs = Math.max(0, Date.now() - sentAt);
        lastServerPongAt = Date.now();
      }
      updateServerQuality();
      return;
    }
    if (data.type === 'presence') {
      serverPresence = typeof data.count === 'number' ? data.count : 0;
      const leftTag = typeof data.left === 'string' ? data.left : undefined;
      const left = presenceDeparture(presenceState, serverPresence, leftTag);
      lastPresenceCount = serverPresence;
      const gone = leftTag === undefined ? undefined : connectionClients.depart(leftTag);
      if (cryptoKey && joinedRoom && verifying && !verified && serverPresence <= 1) {
        markVerified();
      }
      if (gone) {
        answers.drop(gone);
        revokeCallMember(gone);
        // A signal still waiting in the queue could bring the departed member back.
        callSignals = callSignals.then(() => revokeCallMember(gone)).catch(() => {});
      }
      if (left) await onMemberLeft(gone);
      return;
    }
    if (data.type !== 'message') return;
    await processServerEnvelope(data as ServerEnvelope);
  }

  async function processServerEnvelope(data: ServerEnvelope, fromHistory = false, origin: Origin = null): Promise<boolean> {
    if (!cryptoKey) return false;
    let plaintext: string;
    let parsed: any;
    try {
      plaintext = await decryptMessage(cryptoKey, data.payload);
      parsed = JSON.parse(plaintext);
    } catch {
      return false;
    }
    try {
      const conn = !fromHistory && typeof data.from === 'string' ? data.from : undefined;
      return await processSigned(parsed, { fromHistory, origin, createdAt: data.createdAt, wire: data.payload, signed: plaintext, conn });
    } catch {
      return false;
    }
  }

  async function authenticate(parsed: any): Promise<Signer | null> {
    const ed = await verifyPayload(parsed);
    return ed ? { id: ed, ed } : null;
  }

  // The inner payload must be signed by the same member whose chain sealed it.
  async function openForwardSecret(sender: string, outer: unknown): Promise<boolean> {
    if (!fsSession) return true;
    const inner = await fsSession.open(sender, outer);
    if (inner === PENDING) scheduleWant();
    if (typeof inner !== 'string') return true;
    try {
      return await processSigned(JSON.parse(inner), { fromHistory: false, origin: null, signed: inner, fsSender: sender });
    } catch {
      return false;
    }
  }

  async function processSigned(parsed: any, ctx: ProcessContext): Promise<boolean> {
    const { fromHistory, origin } = ctx;
    if (!validPayload(parsed, channelId, fromHistory)) return false;
    const auth = ctx.signer ? { id: ctx.signer, ed: ctx.signer } : await authenticate(parsed);
    if (!auth) return false;
    const signer = auth.id;
    if (ctx.fsSender !== undefined && signer !== ctx.fsSender) return false;
    if (ctx.signed && !signedTextOk(parsed, ctx.signed)) return false;
    if (ctx.conn && !connectionClients.hears(ctx.conn, signerTag(signer))) return false;
    const via = origin === 'local' ? 'local' : ctx.via ?? signerTag(signer);
    const claim = speaksForClient(parsed) ? claimedClient(parsed) : undefined;
    if (speaksForClient(parsed)) {
      if (!ownsId(signer, claim) || !ctx.conn || parsed.conn !== ctx.conn || !connectionClients.allows(ctx.conn, claim)) return false;
    }
    const content = isContent(parsed);
    if (content && !ownsId(signer, parsed.id)) return false;
    if (ctx.fsSender !== undefined && !content) return false;
    if (origin === null && !relayedContentOk(parsed, Boolean(fsSession), ctx.fsSender !== undefined)) return false;
    // Frames that expire are forgotten once they do, so a flood of them cannot push older messages out of the replay memory.
    const expiry = liveExpiry(parsed);
    const fresh = (value: string) => (expiry === null ? replay.accept(value) : replay.acceptControl(value, expiry));
    if (!fresh(seenKey(signer, parsed._id))) return true;
    if (ctx.wire && !fresh(await sha256B64url(ctx.wire))) return true;
    if (ctx.conn) connectionClients.heard(ctx.conn, signerTag(signer));
    if (ctx.conn && typeof claim === 'string') connectionClients.bind(ctx.conn, claim);
    if (content) {
      const key = seenKey(signer, parsed.id);
      if (seenMessageIds.has(key) || messages.some((msg) => msg.id === parsed.id)) return true;
      seenMessageIds.add(key);
    }

    if (parsed.type === 'fs') {
      if (fromHistory) return true;
      return openForwardSecret(signer, parsed);
    }

    if (parsed.type === 'fs-key') {
      if (fromHistory || !fsSession) return true;
      const released = await fsSession.acceptGrant(signer, parsed);
      const member = fsMember(parsed, signer);
      if (member) await fsSession.memberSeen(member);
      for (const item of released) await openForwardSecret(item.sender, item.outer);
      return true;
    }

    if (parsed.type === 'presence') {
      if (fromHistory) return true;
      const who = senderInfo(parsed);
      addOnlineUser(who);
      noteMember(signer, who);
      clientArrived(signer, parsed.clientId);
      const member = fsMember(parsed, signer);
      if (fsSession && member) {
        if (Array.isArray(parsed.want) && parsed.want.includes(roomIdentity?.publicKey)) await fsSession.memberWants(member);
        else await fsSession.memberSeen(member);
      }
      return true;
    }

    if (parsed.type === 'typing') {
      if (fromHistory) return true;
      if (signer === mySignerId) return true;
      if (parsed.stop === true) { dropTyper(signer); return true; }
      const who = senderInfo(parsed);
      noteMember(signer, who);
      const next: Typer = { id: signer, sender: who.name, color: who.color, alias: who.alias, until: Date.now() + TYPING_HOLD_MS };
      typers = typers.some((x) => x.id === signer) ? typers.map((x) => (x.id === signer ? next : x)) : [...typers, next];
      sweepTypers();
      return true;
    }

    if (parsed.type === 'verify') {
      if (fromHistory) return true;
      const answer = !greetingRate.take(signer);
      if (answer && typeof parsed.challenge === 'string') queueAnswer('verify-ack', parsed.clientId, { payload: () => ({ type: 'verify-ack', challenge: parsed.challenge, ...presenceFields() }) });
      passwordConfirmed = true;
      if (answer && callActive) void sendCallSignal({ action: 'presence' });
      const joiner = senderInfo(parsed);
      addOnlineUser(joiner);
      noteMember(signer, joiner);
      clientArrived(signer, parsed.clientId);
      syncInbox.expect(signer);
      const member = fsMember(parsed, signer);
      if (answer && fsSession && member) {
        await fsSession.memberJoined(member);
        liveSync.request(member);
      }
      return true;
    }

    if (parsed.type === 'rename') {
      const who = senderInfo(parsed);
      const claimedPrev = typeof parsed.prev === 'string' ? parsed.prev : '';
      const prev = trustTable[claimedPrev]?.includes(signer) ? claimedPrev : '';
      const noted = noteMember(signer, who);
      const trusted = signer === mySignerId || noted;
      if (!fromHistory && trusted) onlineUsers = [...onlineUsers.filter((u) => u.key !== prev && u.key !== who.key), who];
      if (!fromHistory) {
        // Changed in place, because a new object would have its text parsed again on every rename.
        for (const m of messages) {
          if (m.pk !== signer || m.mine || !m.sender) continue;
          Object.assign(m, { sender: who.name, initials: who.initials, color: who.color, alias: who.alias, nick: who.nick, keyWarning: !trusted });
          if (m.whiteboard) m.whiteboard = { ...m.whiteboard, sender: who.name, color: who.color, alias: who.alias };
        }
        messages = messages;
      }
      return true;
    }

    if (parsed.type === 'verify-ack') {
      if (fromHistory) return true;
      const acker = senderInfo(parsed);
      const member = fsMember(parsed, signer);
      if (fsSession && member) await fsSession.memberSeen(member);
      if (!joinChallenge.matches(parsed.challenge)) return true;
      passwordConfirmed = true;
      if (verifying) markVerified();
      addOnlineUser(acker);
      noteMember(signer, acker);
      clientArrived(signer, parsed.clientId);
      syncInbox.expect(signer);
      if (fsSession && member) liveSync.request(member);
      return true;
    }

    if (parsed.type === 'chat-sync') {
      if (fromHistory) return true;
      await receiveLiveHistorySync(signer, parsed);
      return true;
    }

    if (parsed.type === 'whiteboard-invite') {
      if (fromHistory) return true;
      const id = parsed.id;
      const invite = normalizeWhiteboardInvite(parsed);
      if (!invite || wasBurned(id, false)) return true;
      const trusted = signer === mySignerId || noteMember(signer, senderInfo(parsed));
      addWhiteboardInviteMessage(invite, id, false, { pk: signer, keyWarning: !trusted });
      return true;
    }

    if (parsed.type === 'call-signal') {
      if (fromHistory) return true;
      if (!noteMember(signer, senderInfo(parsed))) return true;
      // A leave takes effect at once, and again in its turn, as a signal still waiting could bring the member back.
      if (parsed.action === 'leave') void handleCallSignal(parsed as CallSignal, signer).catch(() => {});
      callSignals = callSignals.then(() => handleCallSignal(parsed as CallSignal, signer)).catch(() => {});
      return true;
    }

    if (!content) return true;

    const id = parsed.id;
    const ttl = messageTtl(parsed.ttl, getRoomTtlSeconds());
    const who = senderInfo(parsed);
    const mine = Boolean(roomIdentity && auth.ed === roomIdentity.publicKey);
    const trusted = mine || noteMember(signer, who);
    const keep = !fromHistory || origin === 'sync';
    const sentAt = typeof ctx.createdAt === 'number' ? ctx.createdAt : parsed._sentAt;
    if (parsed.type === 'reaction') {
      applyReaction(id, parsed, signer, who.name, ctx.signed);
      if (!ttl && ctx.signed && origin !== 'local' && keep) {
        void storeLocalSigned(`reaction:${signer}:${id}`, ctx.signed, sentAt).catch(() => {});
      }
      return true;
    }
    if (parsed.type === 'member-event') {
      if (!applyMemberEvent(id, parsed, signer, ctx.signed, fromHistory, via)) return true;
      if (!ttl && ctx.signed && origin !== 'local' && keep) {
        void storeLocalSigned(`member-event:${id}`, ctx.signed, sentAt).catch(() => {});
      }
      if (!fromHistory) followIncoming(false);
      return true;
    }
    if (parsed.type === 'message-burn') {
      applyBurn(parsed.target, signer, ctx.signed, sentAt, via);
      return true;
    }
    const once = parsed.once === true;
    if (wasBurned(id, once)) {
      noteBurned(id, signerTag(signer));
      forgetLocalMessage(id);
      return true;
    }
    // Expiry counts from the signed send time, so a message delivered again later does not start its timer over.
    const time = messageTime(parsed.createdAt ?? parsed._sentAt);
    const remaining = ttl ? ttl - (Date.now() - time) / 1000 : 0;
    if (ttl && remaining <= 0) return true;
    const msg: Message = {
      id,
      text: parsed.text || '',
      sender: who.name,
      initials: who.initials,
      alias: who.alias,
      nick: who.nick,
      color: who.color,
      mine,
      time,
      ttl,
      remaining: Math.min(ttl, remaining),
      file: parsed.file ? {
        name: parsed.file.name, size: parsed.file.size, urls: parsed.file.urls, key: parsed.file.key,
        ...(parsed.file.voice === true && validVoiceDuration(parsed.file.duration) ? { voice: true as const, duration: parsed.file.duration, peaks: parsed.file.peaks } : {}),
      } : undefined,
      once,
      revealed: mine || !once,
      pk: signer,
      via,
      keyWarning: !trusted,
      ...(ctx.signed ? { signed: ctx.signed } : {}),
      ...(validMessageRef(parsed.replyTo) ? { replyTo: parsed.replyTo } : {}),
    };
    const preview = origin === null && msg.revealed === true && takePreview(msg);
    if (preview) msg.previewState = 'loading';
    messages = keepRows([...messages, msg]);
    dropTyper(signer);
    if (!ttl && ctx.signed && origin !== 'local' && keep) {
      void storeLocalSigned(id, ctx.signed, typeof ctx.createdAt === 'number' ? ctx.createdAt : msg.time).catch(() => {});
    }

    // Dropped at once for want of room, so nothing may count it.
    if (!messages.includes(msg)) return true;
    if (!fromHistory) followIncoming(mine);

    if (preview) void autoPreview(msg);

    if (!fromHistory && !mine) noteUnread();
    return true;
  }

  function noteUnread() {
    if (!document.hidden && document.hasFocus()) return;
    unread++;
    document.title = titleWithUnread(baseTitle, unread);
    navigator.setAppBadge?.(unread).catch(() => {});
    if (notifyOn && document.hidden) notifyBurst.note();
  }

  function clearUnread() {
    notifyBurst.cancel();
    shownNotification?.close();
    shownNotification = null;
    if (!unread) return;
    unread = 0;
    document.title = baseTitle;
    navigator.clearAppBadge?.().catch(() => {});
  }

  function showNotification() {
    if (!notifyOn || !document.hidden || !unread || Notification.permission !== 'granted') return;
    try {
      shownNotification?.close();
      const notification = new Notification(t(dict, 'chat.notifyTitle'), { body: t(dict, 'chat.notifyBody'), tag: 'encrypt.click-chat' });
      notification.onclick = () => {
        window.focus();
        notification.close();
      };
      shownNotification = notification;
    } catch {}
  }

  let pushKey = '';
  let pushSyncing: Promise<void> = Promise.resolve();
  let notifyIntentBusy = false;

  function syncPush(): Promise<void> {
    pushSyncing = pushSyncing.then(subscribePush).catch(() => {});
    return pushSyncing;
  }

  $: if (notifyIntent !== null && joinedRoom && !notifyIntentBusy) void applyNotifyIntent(notifyIntent);

  async function applyNotifyIntent(want: boolean) {
    notifyIntentBusy = true;
    try {
      await pushSyncing;
      if (want !== notifyOn) await toggleNotifications();
      onNotifyIntent(notifyOn);
    } finally {
      notifyIntentBusy = false;
    }
  }

  const PUSH_MUTE_PREFIX = 'encrypt.click:chat-push-mute:';
  // The relay drops a subscribe that carries an older number than the last mute on the same connection.
  let pushEpoch = 0;

  // A mute stays recorded until the relay confirms it, so one made offline or cut off by a reload is sent again.
  function pendingPushMute(): { endpoint?: string; tag: string } | null {
    try {
      const value = JSON.parse(localStorage.getItem(`${PUSH_MUTE_PREFIX}${roomId}`) ?? 'null');
      return typeof value?.tag === 'string' ? value : null;
    } catch {
      return null;
    }
  }

  function setPushMute(mute: { endpoint?: string; tag: string } | null) {
    try {
      if (!mute) localStorage.removeItem(`${PUSH_MUTE_PREFIX}${roomId}`);
      else if (!isWipeInProgress()) localStorage.setItem(`${PUSH_MUTE_PREFIX}${roomId}`, JSON.stringify(mute));
    } catch {}
  }

  function sendPushMute(mute = pendingPushMute()) {
    if (!mute || notifyOn || !joinedRoom || ws?.readyState !== 1) return;
    ws.send(JSON.stringify({ type: 'push-unsubscribe', endpoint: mute.endpoint, tag: mute.tag, epoch: ++pushEpoch }));
  }

  // An answer to an earlier mute says nothing about one made since, nor about a registration that followed it.
  function confirmPushMute(data: { tag?: unknown; epoch?: unknown }) {
    const mute = pendingPushMute();
    if (!mute || data.tag !== mute.tag || data.epoch !== pushEpoch || loadNotifyPref(localStorage, roomId)) return;
    setPushMute(null);
    dropWithdrawal(roomId, mute);
  }

  async function subscribePush() {
    const saved = () => loadNotifyPref(localStorage, roomId);
    // Muted or forgotten in another tab.
    if (notifyOn && keepsRecords && !saved()) {
      notifyOn = false;
      sendPushMute();
    }
    if (!notifyOn || !keepsRecords || !pushKey || !ws || ws.readyState !== 1) return;
    const epoch = ++pushEpoch;
    const wanted = () => notifyOn && keepsRecords && saved();
    const current = () => wanted() && epoch === pushEpoch && ws?.readyState === 1;
    const sub = await subscribeForPush(pushKey, t(dict, 'chat.notifyTitle'), t(dict, 'chat.notifyBody'));
    if (!sub || !keepsRecords || (notifyOn && !saved())) return;
    const tag = pushTagFor(roomId);
    storePushRevocationInfo(roomId, { endpoint: sub.endpoint, tag });
    if (!current()) return;
    // The new record can withdraw whatever the relay still holds for this endpoint. Until it is stored, only the old mute can.
    const mute = pendingPushMute();
    if (mute && (!mute.endpoint || mute.endpoint === sub.endpoint) && loadPushRevocationInfo(roomId)?.endpoint === sub.endpoint) setPushMute(null);
    if (sub.keys) await rememberPushRoom(tag, { roomId, label: roomLabel || roomId, kind: 'chat' }).catch(() => {});
    if (!current()) {
      if (!wanted()) await forgetPushRoom(tag).catch(() => {});
      return;
    }
    ws!.send(JSON.stringify({ type: 'push-subscribe', endpoint: sub.endpoint, epoch, ...(sub.keys ? { tag, keys: sub.keys } : {}) }));
  }

  async function toggleNotifications() {
    if (notifyOn) {
      notifyOn = false;
      notifyBurst.reset();
      pushEpoch++;
      if (!keepsRecords) return;
      saveNotifyPref(localStorage, roomId, false);
      // Without a record of its own registration, a mute that is still pending holds the only copy of what the relay has to drop.
      const pending = pendingPushMute();
      const mute = loadPushRevocationInfo(roomId) ?? (pending?.endpoint ? pending : { tag: pushTagFor(roomId) });
      setPushMute(mute);
      sendPushMute(mute);
      void forgetPushRoom(mute.tag).catch(() => {});
      return;
    }
    if (!notifySupported) return;
    let permission = Notification.permission;
    if (permission === 'default') permission = await Notification.requestPermission().catch(() => 'denied' as NotificationPermission);
    if (permission !== 'granted') {
      fileError = tApp(dict, 'chat.notifyDenied', appMode);
      return;
    }
    notifyOn = true;
    // In a forgotten room they last as long as this page is open.
    if (!keepsRecords) return;
    saveNotifyPref(localStorage, roomId, true);
    void syncPush();
  }

  async function sendChatMessage(text: string, opts: { once?: boolean; replyTo?: string } = {}): Promise<boolean> {
    const trimmed = text.trim();
    if (!trimmed || !cryptoKey || !ws) return false;

    const burn = parseBurnSuffix(trimmed);
    const once = opts.once === true;
    const finalTtl = messageLifetime(once, burn?.ttl);
    const body = burn ? burn.text : trimmed;
    const msgId = genMessageId();
    const createdAt = Date.now();
    const replyTo = opts.replyTo;
    const keep = !once && !finalTtl;

    const payload: ChatPayload = {
      type: 'chat-message',
      id: msgId,
      text: body,
      alias: aliasWire(alias), nick: nickname || undefined,
      ttl: finalTtl,
      createdAt,
      ...(once ? { once: true as const } : {}),
      ...(replyTo ? { replyTo } : {}),
    };

    let built: { signed: string; wire: string };
    try {
      built = await buildContent(payload);
    } catch {
      fileError = t(dict, 'chat.sendFailed');
      return false;
    }
    const delivered = transmit(built.wire, msgId, createdAt);
    const acked = delivered && !relayAcks;
    seenMessageIds.add(seenKey(mySignerId, msgId));
    if (!delivered) {
      outbox = [...outbox, payload];
      markSlowLater(msgId);
    } else if (relayAcks) {
      awaitAck(payload, built.signed, createdAt, keep);
    } else if (keep) {
      void storeLocalSigned(msgId, built.signed, createdAt).catch(() => {});
    }

    messages = [...messages, {
      id: msgId, text: body, sender: identity.name, initials: myInitials, alias, nick: nickname || undefined,
      color: identity.color, mine: true, time: createdAt,
      ttl: finalTtl, remaining: finalTtl,
      once, revealed: true, pk: mySignerId, signed: acked ? built.signed : undefined,
      pending: !delivered,
      unacked: delivered && relayAcks,
      ...(replyTo ? { replyTo } : {}),
    }];
    return true;
  }

  let sendInFlight = false;
  async function sendMessage() {
    const text = inputText.trim();
    if (!text || sendInFlight) return;
    sendInFlight = true;
    try {
      const once = onceEnabled;
      const replyTo = replyTarget?.id;
      if (!(await sendChatMessage(text, { once, replyTo }))) return;
      typingSent = 0;
      inputText = '';
      replyTarget = null;
      onceEnabled = false;
      scrollToBottom(true);
    } finally {
      sendInFlight = false;
    }
  }

  function clearOnceTimer(id: string) {
    const timer = onceClearTimers.get(id);
    if (!timer) return;
    clearTimeout(timer);
    onceClearTimers.delete(id);
  }

  function forgetLocalMessage(id: string) {
    if (!localHistoryKey) return;
    const items = readLocalHistory().filter((item) => item.id !== id);
    writeLocalHistory(items);
  }

  const seenKey = (signer: string, id: string) => `${signer}\n${id}`;
  const cancelled = (id: string) => burnedIds.has(id);

  function noteBurned(id: string, source = signerTag(mySignerId)) {
    if (!burnedIds.has(id)) burnedIds.add(id, source, true);
  }

  // Outlives a reload, since a relay may repeat a message and history sync offers old ones again. Entries are the id, the
  // time it may be forgotten (0 for never), whether the relay has yet to confirm this member's own burn, who it was heard from
  // and whether the message was ever here.
  const BURNED_PREFIX = 'encrypt.click:chat-burned:';
  const MAX_STORED_BURNS = 2000;
  type StoredBurn = [id: string, until: number, owed: 0 | 1, sources: string[], held: 0 | 1];

  function readBurned(room: string): StoredBurn[] {
    try {
      const parsed = heldBurns ?? JSON.parse(localStorage.getItem(`${BURNED_PREFIX}${room}`) || '[]');
      const now = Date.now();
      return Array.isArray(parsed)
        ? parsed.filter((entry): entry is StoredBurn => Array.isArray(entry) && validMessageRef(entry[0]) && (entry[1] === 0 || entry[1] > now) &&
          Array.isArray(entry[3]) && entry[3].length > 0 && entry[3].every((source: unknown) => typeof source === 'string'))
        : [];
    } catch {
      return [];
    }
  }

  function writeBurned(room: string, entries: StoredBurn[]) {
    if (heldBurns) heldBurns = entries;
    else try { localStorage.setItem(`${BURNED_PREFIX}${room}`, JSON.stringify(entries)); } catch {}
  }

  function loadBurned(room: string) {
    for (const [id, , , sources, held] of readBurned(room)) for (const source of sources) burnedIds.add(id, source, held === 1);
  }

  /** Without `lasting`, a burn that is already remembered keeps its time. */
  function rememberBurned(id: string, lasting?: boolean, owed?: boolean) {
    if (!trustRoom || isWipeInProgress()) return;
    const entries = readBurned(trustRoom);
    const known = entries.find((entry) => entry[0] === id);
    const until = known && (lasting === undefined || known[1] === 0) ? known[1]
      : lasting ?? burnLasts() ? 0 : Date.now() + MESSAGE_MAX_AGE_MS + CLOCK_SKEW_MS;
    const sources = burnedIds.sourcesOf(id);
    const next: StoredBurn = [id, until, (owed ?? known?.[2] === 1) ? 1 : 0, sources.length ? sources : [signerTag(mySignerId)], burnedIds.wasHeld(id) ? 1 : 0];
    writeBurned(trustRoom, burnedIds.trim([...entries.filter((entry) => entry !== known), next], ([target]) => target, MAX_STORED_BURNS, (entry) => entry[3]));
  }

  // Only a message without a timer can come back through history sync at any age.
  function burnLasts(msg?: Message): boolean {
    return shouldKeepParticipantHistory() && !msg?.once && !msg?.ttl;
  }

  function wasBurned(id: string, once: boolean): boolean {
    return burnedIds.has(id) || (once && pendingBurns.has(id));
  }

  // An id names its author, so an author's burn counts even before the message arrives. A view-once message may be consumed by whoever opens it.
  function applyBurn(target: string, signer: string, signed?: string, createdAt = Date.now(), via = signerTag(signer)) {
    const hit = messages.find((msg) => msg.id === target);
    const byAuthor = ownsId(signer, target);
    if (!byAuthor && !hit?.once) {
      if (hit) return;
      pendingBurns.add(target);
      if (pendingBurns.size > MAX_PENDING_BURNS) pendingBurns.delete(pendingBurns.values().next().value!);
      return;
    }
    const known = burnedIds.has(target);
    const stored = via === 'local';
    const learnt = !(stored && known) && burnedIds.add(target, via, Boolean(hit));
    if (byAuthor && signed && burnLasts(hit)) keepBurn(target, signed, createdAt, stored);
    if (hit || !known) removeBurnedMessage(target);
    else if (learnt) rememberBurned(target);
  }

  // Kept signed, so members who were away for the burn, and members who join later, get it with the history.
  function keepBurn(target: string, signed: string, createdAt: number, stored = false) {
    if (burnLog.some((entry) => entry.target === target)) return;
    burnLog = burnedIds.trim([...burnLog, { target, signed }], (entry) => entry.target, LIVE_SYNC_BURNS);
    if (!stored) void storeLocalSigned(`${BURN_RECORD_PREFIX}${target}`, signed, createdAt).catch(() => {});
  }

  // A message burned before it left must never leave.
  function cancelOutgoing(id: string) {
    noteBurned(id);
    outbox = outbox.filter((payload) => payload.id !== id);
    fileOutbox = fileOutbox.filter((item) => item.msgId !== id);
    failedPayloads.delete(id);
    inflight.delete(id);
    sendTries.delete(id);
    persistOutboxNow();
  }

  function removeBurnedMessage(id: string) {
    clearOnceTimer(id);
    const target = messages.find((msg) => msg.id === id);
    noteBurned(id);
    forgetLocalMessage(id);
    rememberBurned(id, burnLasts(target));
    previewAborts.get(id)?.abort();
    if (burnConfirmMsg?.id === id) burnConfirmMsg = null;
    if (!target) return;
    reactionBook.forget(id);
    const drop = () => {
      releasePreview(id);
      messages = messages.filter((msg) => msg.id !== id);
    };
    const row = document.getElementById(`chat-msg-${id}`);
    if (!row || prefersReducedMotion() || typeof row.animate !== 'function') { drop(); return; }
    if (row.dataset.burning) return;
    row.dataset.burning = '1';
    const height = row.offsetHeight;
    const style = getComputedStyle(row);
    row.style.overflow = 'hidden';
    row.style.transformOrigin = target.mine ? 'right center' : 'left center';
    const burn = row.animate([
      { opacity: 1, transform: 'scale(1)', height: `${height}px`, marginTop: style.marginTop, marginBottom: style.marginBottom, easing: 'ease-in' },
      { opacity: 0, transform: 'scale(0.96)', height: `${height}px`, marginTop: style.marginTop, marginBottom: style.marginBottom, offset: 0.5, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
      { opacity: 0, transform: 'scale(0.96)', height: '0px', marginTop: '0px', marginBottom: '0px' },
    ], { duration: 320, fill: 'forwards' });
    Promise.race([burn.finished, new Promise((resolve) => setTimeout(resolve, 380))]).catch(() => {}).then(drop);
  }

  function burnPayload(target: string): ChatPayload {
    const id = genMessageId();
    seenMessageIds.add(seenKey(mySignerId, id));
    return { type: 'message-burn', id, target, alias: aliasWire(alias), nick: nickname || undefined, createdAt: Date.now() };
  }

  /** False when the burn could not leave now and waits in the outbox. */
  async function sendMessageBurn(target: string): Promise<boolean> {
    const payload = burnPayload(target);
    const createdAt = payload.createdAt!;
    const keep = ownsId(mySignerId, target) && burnLasts(messages.find((msg) => msg.id === target));
    const built = await buildContent(payload).catch(() => null);
    if (built && keep) keepBurn(target, built.signed, createdAt);
    if (!built || !transmit(built.wire, payload.id!, createdAt)) {
      outbox = [...outbox, payload];
      return false;
    }
    if (relayAcks) awaitAck(payload, built.signed, createdAt, false);
    else burnDelivered(target);
    return true;
  }

  function burnDelivered(target: string) {
    if (ownsId(mySignerId, target)) rememberBurned(target, false, false);
  }

  function noteBurnWaiting() {
    const text = t(dict, 'chat.burnWaiting');
    if (onNotice) onNotice(text);
    else fileError = text;
  }

  function queueOwedBurns() {
    const waiting = new Set([...outbox, ...[...inflight.values()].map((item) => item.payload)].map((payload) => payload.target));
    for (const [id, , owed] of readBurned(trustRoom)) {
      if (owed && !waiting.has(id) && ownsId(mySignerId, id)) outbox = [...outbox, burnPayload(id)];
    }
  }

  async function revealOnce(msg: Message) {
    if (!msg.once || msg.mine || msg.revealed) return;
    msg.revealed = true;
    if (autoPreviews(msg)) msg.previewState = 'loading';
    messages = messages;
    if (autoPreviews(msg)) void autoPreview(msg);
    rememberBurned(msg.id, false);
    await sendMessageBurn(msg.id);
    clearOnceTimer(msg.id);
    onceClearTimers.set(msg.id, setTimeout(() => {
      onceClearTimers.delete(msg.id);
      removeBurnedMessage(msg.id);
    }, ONCE_CLEAR_MS));
  }

  function burnOwnMessage(msg: Message) {
    if (!msg.mine || msg.whiteboard || !cryptoKey) return;
    actionMenuFor = null;
    if (!appMode) document.querySelector<HTMLElement>(`#chat-msg-${msg.id} .msg-actions__trigger`)?.focus();
    burnConfirmMsg = msg;
  }

  async function confirmBurnOwnMessage() {
    const msg = burnConfirmMsg;
    burnConfirmMsg = null;
    if (!msg || !msg.mine || msg.whiteboard || !cryptoKey) return;
    cancelOutgoing(msg.id);
    rememberBurned(msg.id, burnLasts(msg), true);
    const sent = await sendMessageBurn(msg.id);
    removeBurnedMessage(msg.id);
    if (!sent) noteBurnWaiting();
    if (!appMode) inputEl?.focus();
  }

  function burnDialogClass(): string {
    return document.documentElement.dataset.appPlatform === 'ios' ? 'app-dialog--stack' : '';
  }

  function clearScheduleTimer(id: string) {
    const timer = scheduleTimers.get(id);
    if (!timer) return;
    clearTimeout(timer);
    scheduleTimers.delete(id);
  }

  async function persistScheduledDrafts() {
    if (typeof sessionStorage === 'undefined' || !channelId || !cryptoKey || !mayStore()) return;
    const key = cryptoKey;
    await writeSealedDrafts(sessionStorage, roomId, channelId, scheduledDrafts, (text) => sealMessage(key, text), getWipeEpoch());
  }

  function unsentEntries(): OutboxEntry[] {
    const byId = new Map<string, ChatPayload>();
    for (const payload of outbox) if (payload.id) byId.set(payload.id, payload);
    for (const item of inflight.values()) if (item.payload.id) byId.set(item.payload.id, item.payload);
    for (const [id, payload] of failedPayloads) byId.set(id, payload);
    const out: OutboxEntry[] = [];
    for (const payload of byId.values()) {
      if (payload.type !== 'chat-message' || typeof payload.text !== 'string' || !payload.text.trim() || cancelled(payload.id!)) continue;
      out.push({
        id: payload.id!,
        text: payload.text,
        createdAt: typeof payload.createdAt === 'number' ? payload.createdAt : Date.now(),
        ttl: typeof payload.ttl === 'number' ? payload.ttl : 0,
        ...(payload.once ? { once: true } : {}),
        ...(typeof payload.replyTo === 'string' ? { replyTo: payload.replyTo } : {}),
      });
    }
    return out;
  }

  let outboxWrite: Promise<void> = Promise.resolve();

  // Writes run one after another, each with what is unsent by then, so an older one cannot bring a burned message back.
  function writeOutbox(channel: string, key: CryptoKey, epoch: number) {
    if (!keepsRecords) return;
    const write = () => writeSealedOutbox(sessionStorage, roomId, channel, unsentEntries(), (text) => sealMessage(key, text), epoch);
    if (!unsentEntries().length) void write();
    outboxWrite = outboxWrite.then(write);
  }

  function persistOutboxNow() {
    if (typeof sessionStorage === 'undefined' || !channelId || !cryptoKey || outboxRestoredFor !== channelId) return;
    clearTimeout(outboxPersistTimer);
    outboxPersistTimer = undefined;
    writeOutbox(channelId, cryptoKey, getWipeEpoch());
  }

  function persistOutboxSoon() {
    if (typeof sessionStorage === 'undefined' || !channelId || !cryptoKey || outboxRestoredFor !== channelId) return;
    if (outboxPersistTimer) return;
    const key = cryptoKey;
    const channel = channelId;
    outboxPersistEpoch = getWipeEpoch();
    outboxPersistTimer = setTimeout(() => {
      outboxPersistTimer = undefined;
      if (channelId !== channel || cryptoKey !== key) { persistOutboxSoon(); return; }
      writeOutbox(channel, key, outboxPersistEpoch);
    }, 250);
  }
  $: if (messages) persistOutboxSoon();

  async function restoreOutbox() {
    if (typeof sessionStorage === 'undefined' || !channelId || !cryptoKey) return;
    if (outboxRestoredFor === channelId) return;
    const key = cryptoKey;
    const entries = (await readSealedOutbox(sessionStorage, roomId, channelId, (data) => decryptMessage(key, data).catch(() => null)))
      .map((entry) => (ownsId(mySignerId, entry.id) ? entry : { ...entry, id: genMessageId() }));
    outboxRestoredFor = channelId;
    const fresh = entries.filter((entry) => !cancelled(entry.id) && !messages.some((m) => m.mine && m.id === entry.id));
    if (!fresh.length) { persistOutboxSoon(); return; }
    const queued = new Set(outbox.map((p) => p.id));
    for (const entry of fresh) {
      seenMessageIds.add(seenKey(mySignerId, entry.id));
      if (queued.has(entry.id)) continue;
      outbox = [...outbox, {
        type: 'chat-message',
        id: entry.id,
        text: entry.text,
        alias: aliasWire(alias), nick: nickname || undefined,
        ttl: entry.ttl,
        createdAt: entry.createdAt,
        ...(entry.once ? { once: true as const } : {}),
        ...(entry.replyTo ? { replyTo: entry.replyTo } : {}),
      }];
    }
    const now = Date.now();
    messages = [...messages, ...fresh.map((entry): Message => {
      const remaining = entry.ttl ? Math.max(1, Math.round(entry.ttl - (now - entry.createdAt) / 1000)) : 0;
      return {
        id: entry.id, text: entry.text, sender: identity.name, initials: myInitials, alias, nick: nickname || undefined,
        color: identity.color, mine: true, time: entry.createdAt,
        ttl: entry.ttl, remaining,
        once: Boolean(entry.once), revealed: true, pk: mySignerId,
        pending: true, slow: true,
        ...(entry.replyTo ? { replyTo: entry.replyTo } : {}),
      };
    })].sort((a, b) => a.time - b.time);
    scrollToBottom(true);
    void flushOutbox();
  }

  async function restoreScheduledDrafts() {
    if (typeof sessionStorage === 'undefined' || !channelId || !cryptoKey) return;
    if (scheduledRestoredFor === channelId) return;
    scheduledRestoredFor = channelId;
    const key = cryptoKey;
    const drafts = await readSealedDrafts(sessionStorage, roomId, channelId, (data) => decryptMessage(key, data).catch(() => null));
    for (const timer of scheduleTimers.values()) clearTimeout(timer);
    scheduleTimers.clear();
    scheduledDrafts = drafts;
    for (const draft of drafts) armScheduled(draft);
    void persistScheduledDrafts();
  }

  function cancelScheduled(id: string) {
    clearScheduleTimer(id);
    scheduledDrafts = scheduledDrafts.filter((draft) => draft.id !== id);
    void persistScheduledDrafts();
  }

  function armScheduled(draft: ScheduledDraft) {
    clearScheduleTimer(draft.id);
    const delay = Math.max(0, draft.sendAt - Date.now());
    scheduleTimers.set(draft.id, setTimeout(() => { void flushScheduled(draft.id); }, delay));
  }

  async function flushScheduled(id: string) {
    const draft = scheduledDrafts.find((item) => item.id === id);
    clearScheduleTimer(id);
    if (!draft) return;
    if (Date.now() - draft.sendAt > SCHEDULE_EXPIRED_MS) {
      scheduledDrafts = scheduledDrafts.filter((item) => item.id !== id);
      void persistScheduledDrafts();
      fileError = t(dict, 'chat.scheduleFailed');
      return;
    }
    if (connected && cryptoKey && ws) {
      scheduledDrafts = scheduledDrafts.filter((item) => item.id !== id);
      if (await sendChatMessage(draft.text, { once: draft.once, replyTo: draft.replyTo })) {
        void persistScheduledDrafts();
        return;
      }
      scheduledDrafts = [...scheduledDrafts, draft];
    }
    scheduleTimers.set(id, setTimeout(() => { void flushScheduled(id); }, SCHEDULE_RETRY_MS));
    void persistScheduledDrafts();
  }

  function queueScheduled(offsetMs: number) {
    const text = inputText.trim();
    if (!text || !connected) return;
    const sendAt = scheduleAt(offsetMs);
    if (!validSendAt(sendAt)) return;
    const draft: ScheduledDraft = {
      id: genId(),
      text,
      sendAt,
      once: onceEnabled,
      ...(replyTarget ? { replyTo: replyTarget.id } : {}),
    };
    scheduledDrafts = [...scheduledDrafts, draft].sort((a, b) => a.sendAt - b.sendAt);
    armScheduled(draft);
    void persistScheduledDrafts();
    inputText = '';
    onceEnabled = false;
    replyTarget = null;
    scheduleMenuOpen = false;
  }

  function applyReaction(id: string, parsed: any, reactor: string, name: string, signed?: string) {
    const changed = reactionBook.apply({ id, target: parsed.target, emoji: parsed.emoji, remove: parsed.remove === true, reactor, name, at: parsed._sentAt });
    if (signed && !parsed.ttl) {
      reactionLog.push({ target: parsed.target, signed });
      if (reactionLog.length > REACTION_LOG_LIMIT) reactionLog.shift();
    }
    if (changed) reactionTick++;
  }

  function myReactions(target: string, _tick: number): ReactionEmoji[] {
    return reactionBook.mine(target, mySignerId);
  }

  const reactionQueue = new ToggleQueue();

  function toggleReaction(target: Message, emoji: ReactionEmoji): Promise<void> {
    if (!cryptoKey || !ws || !connected) return Promise.resolve();
    return reactionQueue.toggle(
      `${target.id}\u0000${emoji}`,
      () => reactionBook.has(target.id, emoji, mySignerId),
      (on) => sendReaction(target, emoji, !on),
    );
  }

  async function sendReaction(target: Message, emoji: ReactionEmoji, remove: boolean): Promise<boolean> {
    if (!cryptoKey || !ws || !connected) return false;
    const ttl = roomConfig.mode === 'live' ? 0 : getRoomTtlSeconds();
    const id = genMessageId();
    const createdAt = Date.now();
    const payload: ChatPayload = {
      type: 'reaction', id, target: target.id, emoji, ...(remove ? { remove: true as const } : {}),
      alias: aliasWire(alias), nick: nickname || undefined, ttl, createdAt,
    };
    let signed: string;
    try {
      ({ signed } = await sendContent(payload, createdAt));
    } catch {
      fileError = t(dict, 'chat.sendFailed');
      return false;
    }
    seenMessageIds.add(seenKey(mySignerId, id));
    if (!ttl) void storeLocalSigned(`reaction:${mySignerId}:${id}`, signed, createdAt).catch(() => {});
    applyReaction(id, JSON.parse(signed), mySignerId, identity.name, signed);
    return true;
  }

  const sealedOnce = (msg: Message) => Boolean(msg.once && !msg.mine && !msg.revealed);

  async function copyMessageText(msg: Message) {
    actionMenuFor = null;
    if (sealedOnce(msg)) return;
    try {
      await navigator.clipboard.writeText(msg.text);
      onNotice?.(t(dict, 'common.copied'));
    } catch {}
  }

  function startReply(msg: Message) {
    replyTarget = msg;
    actionMenuFor = null;
    void settled().then(() => inputEl?.focus());
  }

  function quoteOf(id: string | undefined, index: Map<string, Message>): { name: string; color: string; text: string } {
    const target = id ? index.get(id) : undefined;
    if (!target) return { name: '', color: '', text: t(dict, 'chat.replyUnavailable') };
    const text = sealedOnce(target) ? t(dict, 'chat.onceBadge')
      : target.text ? messageSnippet(target)
      : target.file?.voice ? `${t(dict, 'chat.voiceMessage')} · ${formatClock(target.file.duration ?? 0)}`
      : target.file ? target.file.name
      : target.whiteboard ? t(dict, 'chat.whiteboardTitle')
      : '';
    return { name: target.sender, color: target.mine ? 'var(--accent)' : safeColor(target.color), text };
  }

  function jumpTo(id: string | undefined) {
    if (!id || !messageIndex.has(id)) return;
    const el = document.getElementById(`chat-msg-${id}`);
    if (!el) return;
    pinning = false;
    stickToBottom = false;
    el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    highlightedId = id;
    setTimeout(() => { if (highlightedId === id) highlightedId = ''; }, 1600);
  }

  async function handleSend() {
    if (!cryptoKey || !ws) return;
    const text = inputText.trim();
    if (!text) return;

    const timed = parseBurnSuffix(text);
    const body = timed?.text ?? text;
    if (body.length > TEXT_AS_FILE_LIMIT) {
      const blob = new Blob([body], { type: 'text/plain' });
      const file = new File([blob], 'message.txt', { type: 'text/plain' });
      await sendFile(file, { ttl: timed?.ttl });
      inputText = '';
      return;
    }

    await sendMessage();
  }

  function handleFileSelect(e: Event) {
    const target = e.target as HTMLInputElement;
    const file = target.files?.[0];
    target.value = '';
    if (!file) return;
    void queueFile(file);
  }

  function pastedFileName(file: File): string {
    if (file.name && file.name !== 'image.png') return file.name;
    const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
    const stamp = new Date().toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-');
    return `${stamp}.${ext}`;
  }

  function handlePaste(e: ClipboardEvent) {
    if (!cryptoKey || !connected || uploading) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('input, textarea, [contenteditable]') && !(target.classList.contains('chat-input-field') || target.id === 'chat-messagebar-input')) return;
    const file = Array.from(e.clipboardData?.files ?? [])[0];
    if (!file) return;
    e.preventDefault();
    void queueFile(new File([file], pastedFileName(file), { type: file.type }));
  }

  let dragDepth = 0;

  function draggingFiles(e: DragEvent): boolean {
    return Boolean(cryptoKey && connected && !uploading && e.dataTransfer?.types.includes('Files'));
  }

  function handleDragEnter(e: DragEvent) {
    if (!draggingFiles(e)) return;
    e.preventDefault();
    dragDepth++;
  }

  function handleDragOver(e: DragEvent) {
    if (!draggingFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  }

  function handleDragLeave() {
    dragDepth = Math.max(0, dragDepth - 1);
  }

  async function handleDrop(e: DragEvent) {
    dragDepth = 0;
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (!files.length || !draggingFiles(e)) return;
    e.preventDefault();
    for (const file of files) await queueFile(file);
  }

  async function queueFile(file: File) {
    if (file.size > MAX_FILE) {
      fileError = t(dict, 'chat.fileTooLarge').replace('{max}', String(MAX_FILE / (1024 * 1024)));
      return;
    }
    await sendFile(file);
  }

  async function sendVoice(recording: VoiceRecording) {
    const file = new File([recording.blob], voiceFileName(recording.type, new Date()), { type: recording.type });
    if (file.size > MAX_FILE) {
      fileError = t(dict, 'chat.fileTooLarge').replace('{max}', String(MAX_FILE / (1024 * 1024)));
      return;
    }
    await sendFile(file, { voiceSeconds: recording.seconds });
  }

  async function sendFile(file: File, { voiceSeconds, ttl, queued }: { voiceSeconds?: number; ttl?: number; queued?: FileOutboxItem } = {}) {
    if (!cryptoKey || uploading) return;
    if (!queued && (netOffline || !ws || ws.readyState !== 1)) {
      queueFileMessage(file, voiceSeconds, ttl);
      return;
    }
    if (!ws) return;
    const queueId = queued?.msgId;
    const once = queued ? queued.once : onceEnabled;
    let sent = false;
    if (!queued) onceEnabled = false;
    uploading = true;
    fileError = '';
    uploadMeter.reset();
    uploadSnap = null;

    try {
      const buffer = new Uint8Array(await file.arrayBuffer());
      const peaksReady = voiceSeconds === undefined ? null : voicePeaks(file, voiceSeconds);
      const fileKeyBytes = crypto.getRandomValues(new Uint8Array(32));
      const fileKey = arrayToB64url(fileKeyBytes);
      const encrypted = await encryptDataWithKey(buffer, fileKeyBytes, file.name);

      const uploadUrls: string[] = [];
      if (once) await membersKnown();
      const burn = once && soleRecipient();
      const onProgress = (loaded: number, total: number) => {
        uploadSnap = uploadMeter.report(loaded, total);
      };

      async function tryHost(svc: string, body: Uint8Array, headers: Record<string, string> = {}): Promise<string | null> {
        try {
          uploadMeter.reset();
          if (svc === 'eclk') {
            const uploaded = await uploadFirstParty(body, dict, { onProgress, burn });
            return uploaded?.url ?? null;
          }

          const res = await sendWithUploadPass('/api/send/upload', { method: 'POST', body, headers }, dict, onProgress);
          if (!res.ok) return null;
          const data = await res.json();
          return data?.results?.[0]?.url || null;
        } catch { return null; }
      }

      const firstPartyUrl = encrypted.length <= FIRST_PARTY_ENVELOPE_LIMIT ? await tryHost('eclk', encrypted) : null;
      if (firstPartyUrl) uploadUrls.push(firstPartyUrl);

      if (uploadUrls.length === 0 && encrypted.length <= SEND_ENVELOPE_LIMIT) try {
        const prepared = await prepareSendUpload(encrypted, 'share.bin', 'application/octet-stream');
        const sendUrl = await tryHost('send', prepared.encryptedBytes, {
          'X-Send-Metadata': prepared.metadataB64,
          'X-Send-Auth': prepared.authHeader,
          'X-Send-Region': 'eu',
        });
        if (sendUrl) uploadUrls.push(`${sendUrl}#${prepared.secretB64}`);
      } catch {}

      if (queueId && cancelled(queueId)) return;

      if (uploadUrls.length === 0) {
        if (queued) {
          fileOutbox = [...fileOutbox, queued];
          messages = messages.map((m) => (m.id === queueId ? { ...m, pending: false, failed: true } : m));
        } else {
          fileError = t(dict, 'chat.fileUploadFailed');
        }
        return;
      }

      const fileTtl = messageLifetime(once, queued ? queued.ttl : ttl);
      const keep = !once && !fileTtl;
      const peaks = await peaksReady;
      const voiceMeta = voiceSeconds === undefined ? {} : { voice: true as const, duration: voiceSeconds, ...(peaks ? { peaks } : {}) };
      const msgId = queueId ?? genMessageId();
      const createdAt = Date.now();
      const payload: ChatPayload = {
        type: 'chat-message',
        id: msgId,
        text: '',
        alias: aliasWire(alias), nick: nickname || undefined,
        ttl: fileTtl,
        createdAt,
        ...(once ? { once: true as const } : {}),
        file: { name: file.name, size: file.size, urls: uploadUrls, key: fileKey, ...voiceMeta },
      };

      let signed: string;
      try {
        const built = await buildContent(payload);
        signed = built.signed;
        if (cancelled(msgId)) return;
        if (!transmit(built.wire, msgId, createdAt)) throw new Error('send');
      } catch {
        if (queued) {
          fileOutbox = [...fileOutbox, queued];
          messages = messages.map((m) => (m.id === queueId ? { ...m, pending: false, failed: true } : m));
        } else {
          fileError = t(dict, 'chat.sendFailed');
        }
        return;
      }
      sent = true;
      if (keep) void storeLocalSigned(msgId, signed, createdAt).catch(() => {});
      seenMessageIds.add(seenKey(mySignerId, msgId));

      const ownMsg: Message = {
        id: msgId, text: '', sender: identity.name, initials: myInitials, alias, nick: nickname || undefined,
        color: identity.color, mine: true, time: createdAt,
        ttl: fileTtl, remaining: fileTtl,
        file: { name: file.name, size: file.size, urls: uploadUrls, key: fileKey, ...voiceMeta },
        once, revealed: true, pk: mySignerId, signed,
        // The sender's own download would use up the only one.
        ...(once ? { fileData: { data: buffer, name: file.name } } : {}),
      };
      if (isPreviewable(ownMsg)) ownMsg.previewState = 'loading';
      if (queueId) {
        messages = messages.map((m) => (m.id === queueId ? ownMsg : m));
        void autoPreview(ownMsg, file);
      } else {
        messages = [...messages, ownMsg];
        scrollToBottom(true);
        void autoPreview(ownMsg, file);
      }
    } finally {
      if (once && !queued && !sent) onceEnabled = true;
      uploading = false;
      uploadSnap = null;
      uploadMeter.reset();
      if (!queued && fileOutbox.length) void flushOutbox();
    }
  }

  // Right after joining, the others have not announced themselves yet.
  async function membersKnown() {
    for (let i = 0; i < 20; i++) {
      const known = [...liveClients.values()].reduce((sum, ids) => sum + ids.size, 0);
      if (verified && known >= serverPresence - 1) return;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  // Only one other person can see a view-once file, so its upload is deleted on the first download.
  function soleRecipient(): boolean {
    let clients = 0;
    for (const [pk, ids] of liveClients) {
      if (ids.size === 0) continue;
      if (pk === mySignerId) return false;
      clients += ids.size;
    }
    return clients === 1;
  }

  // A view-once file may be deleted from the server once fetched, so its opened bytes stay with the message.
  // A source that downloads completely but does not decrypt is not retried elsewhere: the sender listed it.
  async function openChatFile(msg: Message, preview?: AbortSignal): Promise<{ data: Uint8Array; name: string } | null> {
    if (!msg.file) return null;
    if (msg.fileData) return msg.fileData;
    const stop = () => { if (preview?.aborted) throw new Error('Preview cancelled'); };
    try {
      const source = await downloadFirstSource(
        downloadSources(msg.file.urls),
        preview ? { onSource: stop, onProgress: stop } : {},
        preview ? { budget: previewTransferBytes(msg.file.size), timeoutMs: PREVIEW_TIMEOUT_MS } : {},
      );
      if (!source) return null;
      stop();
      const bytes = isSendUrl(source.url) ? await decryptSendBlob(source.bytes, source.url) : source.bytes;
      // Attachments are always sealed with the key in the message. Any other envelope would have its sender choose a costly password derivation.
      if (!isKeyEnvelope(bytes)) return null;
      const opened = await decryptData(bytes, msg.file.key);
      if (msg.once) msg.fileData = opened;
      return opened;
    } catch {
      return null;
    }
  }

  async function fetchChatFile(msg: Message): Promise<Uint8Array | null> {
    if (!msg.file || fileGone(msg)) return null;
    return (await openChatFile(msg))?.data ?? null;
  }

  async function loadVoice(msg: Message): Promise<Blob | null> {
    const data = await fetchChatFile(msg);
    if (!data || !msg.file) return null;
    return new Blob([data as BlobPart], { type: voiceTypeOf(msg.file.name) });
  }

  async function downloadChatFile(msg: Message) {
    if (!msg.file) return;
    if (fileGone(msg)) {
      msg.fileError = true;
      messages = messages;
      return;
    }
    const opened = await openChatFile(msg);
    if (opened) {
      const url = URL.createObjectURL(new Blob([opened.data as BlobPart], { type: 'application/octet-stream' }));
      const a = document.createElement('a');
      a.href = url; a.download = msg.file.name || opened.name;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      return;
    }
    msg.fileError = true;
    messages = messages;
  }

  let typingSent = 0;
  async function sendTypingState(stop: boolean) {
    if (!ws || !connected || !cryptoKey || ws.readyState !== 1) return;
    const payload = await encryptMessage(cryptoKey, JSON.stringify({ type: 'typing', alias: aliasWire(alias), nick: nickname || undefined, ...(stop ? { stop: true } : {}) }));
    const frame = JSON.stringify({ type: 'message', payload, id: genId() });
    relayBudget.note(frame.length);
    ws?.send(frame);
  }
  async function handleTyping() {
    if (!ws || !connected || !cryptoKey) return;
    if (serverPresence <= 1) return;
    if (!inputText.trim()) { stopTyping(); return; }
    const now = Date.now();
    if (now - typingSent < TYPING_PING_MS) return;
    typingSent = now;
    await sendTypingState(false).catch(() => {});
  }
  function stopTyping() {
    if (!typingSent) return;
    typingSent = 0;
    void sendTypingState(true).catch(() => {});
  }
  $: if (!inputText && typingSent) stopTyping();

  function getCallVideoStream(track: MediaStreamTrack | null): MediaStream | null {
    if (!track) return null;
    if (localStream?.getVideoTracks().some((localTrack) => localTrack.id === track.id)) return localStream;
    return new MediaStream([track]);
  }

  function addCallTransceiver(pc: RTCPeerConnection, kind: 'audio' | 'video', track: MediaStreamTrack | null, stream: MediaStream | null): RTCRtpTransceiver | null {
    if (!pc.addTransceiver) return null;
    const init: RTCRtpTransceiverInit = {
      direction: track ? 'sendrecv' : 'recvonly',
    };
    if (track && stream) init.streams = [stream];

    try {
      return pc.addTransceiver(track ?? kind, init);
    } catch {
      return null;
    }
  }

  function setCallTransceiverDirection(transceiver: RTCRtpTransceiver | null, sending: boolean): boolean {
    if (!transceiver || transceiver.stopped) return false;
    const nextDirection: RTCRtpTransceiverDirection = sending ? 'sendrecv' : 'recvonly';
    if (transceiver.direction === nextDirection) return false;
    try {
      transceiver.direction = nextDirection;
      return true;
    } catch {
      return false;
    }
  }

  function ensureCallPeer(peerId: string, name: string, color: string, peerAlias?: Alias): CallPeer {
    let peer = callPeerMap.get(peerId);
    if (peer) {
      peer.name = name || peer.name;
      peer.color = color || peer.color;
      peer.alias = peerAlias ?? peer.alias;
      peer.initials = getInitials(peer.name);
      syncCallPeers();
      return peer;
    }

    const pc = new RTCPeerConnection({
      iceServers,
      iceTransportPolicy: 'relay',
      bundlePolicy: 'max-bundle',
      ...frameCrypto?.peerConfig(),
    });

    const audioTrack = getCurrentOutgoingAudioTrack();
    const videoTrack = getCurrentOutgoingVideoTrack();
    const addedAudio = addCallTransceiver(pc, 'audio', audioTrack, audioTrack ? localStream : null);
    const addedVideo = addCallTransceiver(pc, 'video', videoTrack, getCallVideoStream(videoTrack));
    frameCrypto?.secure(pc, peerId);
    const audioTransceiver = frameCrypto?.guard(addedAudio) ?? null;
    const videoTransceiver = frameCrypto?.guard(addedVideo) ?? null;

    peer = {
      id: peerId,
      name: name || t(dict, 'chat.guest'),
      initials: getInitials(name || t(dict, 'chat.guest')),
      alias: peerAlias,
      color: color || 'var(--accent)',
      pc,
      audioTransceiver,
      videoTransceiver,
      audioSender: audioTransceiver?.sender ?? null,
      videoSender: videoTransceiver?.sender ?? null,
      stream: null,
      state: pc.connectionState,
      iceState: pc.iceConnectionState,
      muted: false,
      cameraOff: false,
      screenSharing: false,
      makingOffer: false,
      needsRenegotiation: false,
      restartAttempts: 0,
      lastRestartAt: 0,
      volume: 1,
      audioMuted: false,
      audioLevel: 0,
      speaking: false,
      keyTicket: 0,
    };
    const admission = mediaKeys?.admit();
    if (admission) peer.keyTicket = admission.ticket;
    callPeerMap.set(peerId, peer);
    if (admission?.rotate) scheduleMediaKeyRotation();
    callDebug('peer created', {
      peer: shortPeerId(peerId),
      connectionState: pc.connectionState,
      iceConnectionState: pc.iceConnectionState,
      iceServers: describeIceServersForDebug(iceServers),
    });

    pc.ontrack = (event) => {
      frameCrypto?.secure(pc, peerId);
      const current = callPeerMap.get(peerId);
      if (!current) return;
      const stream = current.stream ?? new MediaStream();
      const incomingTracks = event.streams[0]?.getTracks().length ? event.streams[0].getTracks() : [event.track];
      for (const track of incomingTracks) {
        if (!stream.getTracks().some((existing) => existing.id === track.id)) {
          stream.addTrack(track);
          if (track.kind === 'audio') {
            track.addEventListener('ended', () => {
              const latest = callPeerMap.get(peerId);
              if (!latest?.stream) return;
              latest.stream.removeTrack(track);
              startPeerAudioMonitor(latest);
              syncCallPeers();
            }, { once: true });
          }
        }
      }
      current.stream = stream;
      callDebug('peer track', {
        peer: shortPeerId(peerId),
        kind: event.track.kind,
        readyState: event.track.readyState,
        streamTracks: stream.getTracks().map((track) => track.kind),
      });
      startPeerAudioMonitor(current);
      syncCallPeers();
    };

    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      if (!isRelayCandidate(event.candidate)) return;
      callDebug('relay candidate out', {
        peer: shortPeerId(peerId),
        candidate: describeCandidateForDebug(event.candidate),
      });
      const candidate = event.candidate.toJSON();
      void sendCallSignal({
        action: 'ice',
        to: peerId,
        candidate: { ...candidate, candidate: withoutRelatedAddress(candidate.candidate ?? '') },
      });
    };

    pc.onconnectionstatechange = () => {
      const current = callPeerMap.get(peerId);
      if (!current) return;
      current.state = pc.connectionState;
      if (pc.connectionState === 'connected') void tunePeerSenders(current);
      callDebug('peer connection state', {
        peer: shortPeerId(peerId),
        connectionState: pc.connectionState,
        iceConnectionState: pc.iceConnectionState,
        signalingState: pc.signalingState,
      });
      syncCallPeers();
      void refreshRelayStats();
    };

    pc.oniceconnectionstatechange = () => {
      const current = callPeerMap.get(peerId);
      if (!current) return;
      current.iceState = pc.iceConnectionState;
      callDebug('peer ice state', {
        peer: shortPeerId(peerId),
        connectionState: pc.connectionState,
        iceConnectionState: pc.iceConnectionState,
        signalingState: pc.signalingState,
      });
      if (peerMediaConnected(pc)) {
        clearPeerRestart(current);
        current.restartAttempts = 0;
      } else if (pc.iceConnectionState === 'failed') {
        clearPeerRestart(current);
        schedulePeerRestart(peerId, 0);
      } else if (pc.iceConnectionState === 'disconnected') {
        schedulePeerRestart(peerId, isCallOfferer(peerId) ? ICE_DISCONNECT_GRACE_MS : ICE_DISCONNECT_GRACE_MS * 2);
      }
      syncCallPeers();
      void refreshRelayStats();
    };

    syncCallPeers();
    void refreshRelayStats();
    return peer;
  }

  function removeCallPeer(peerId: string) {
    answers.drop(peerId, 'call ');
    clearDeferredSignal(peerId);
    frameCrypto?.dropPeer(peerId);
    mediaKeySenders.delete(peerId);
    mediaKeyRequestedAt.delete(peerId);
    const peer = callPeerMap.get(peerId);
    if (!peer) return;
    clearPeerRestart(peer);
    peer.pc.close();
    callPeerMap.delete(peerId);
    pendingIce.delete(peerId);
    stopPeerAudioMonitor(peerId);
    scheduleMediaKeyRotation();
    syncCallPeers();
    void refreshRelayStats();
  }

  async function flushPendingIce(peerId: string) {
    const peer = callPeerMap.get(peerId);
    const queue = pendingIce.get(peerId);
    if (!peer || !queue?.length || !peer.pc.remoteDescription) return;
    pendingIce.delete(peerId);
    callDebug('relay candidate queue flush', {
      peer: shortPeerId(peerId),
      count: queue.length,
    });
    for (const candidate of queue) {
      try { await peer.pc.addIceCandidate(candidate); } catch {}
    }
  }

  function waitForStableSignaling(pc: RTCPeerConnection, timeoutMs = 5000): Promise<boolean> {
    if (pc.signalingState === 'stable') return Promise.resolve(true);

    return new Promise((resolve) => {
      const timeout = window.setTimeout(() => {
        pc.removeEventListener('signalingstatechange', handleState);
        resolve(false);
      }, timeoutMs);

      function handleState() {
        if (pc.signalingState !== 'stable') return;
        window.clearTimeout(timeout);
        pc.removeEventListener('signalingstatechange', handleState);
        resolve(true);
      }

      pc.addEventListener('signalingstatechange', handleState);
    });
  }

  function isCallOfferer(peerId: string): boolean {
    return clientId < peerId;
  }

  function peerMediaConnected(pc: RTCPeerConnection): boolean {
    return pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed';
  }

  function clearPeerRestart(peer: CallPeer) {
    if (peer.restartTimer) clearTimeout(peer.restartTimer);
    peer.restartTimer = undefined;
  }

  function schedulePeerRestart(peerId: string, delayMs: number) {
    const peer = callPeerMap.get(peerId);
    if (!peer || peer.restartTimer) return;
    peer.restartTimer = setTimeout(() => {
      const current = callPeerMap.get(peerId);
      if (!current) return;
      current.restartTimer = undefined;
      if (!callActive || current.pc.connectionState === 'closed' || peerMediaConnected(current.pc)) return;
      void restartPeerIce(current);
    }, delayMs);
  }

  // TURN refuses to refresh an allocation once its credential has expired, so a running call moves every peer to
  // fresh credentials ahead of time; an ICE restart keeps media on the old path until the new one is ready.
  let rotatingCredentials = false;
  async function rotateCallCredentials() {
    if (rotatingCredentials) return;
    rotatingCredentials = true;
    try {
      const servers = await loadIceServers();
      if (!callActive || !servers.length) return;
      for (const peer of callPeerMap.values()) {
        peer.pc.setConfiguration({ ...peer.pc.getConfiguration(), iceServers: servers, ...frameCrypto?.peerConfig() });
        if (isCallOfferer(peer.id)) await createAndSendOffer(peer, false, true);
        else await sendCallSignal({ action: 'restart', to: peer.id });
      }
      callDebug('turn credentials rotated', { peers: callPeerMap.size });
    } catch {
    } finally {
      rotatingCredentials = false;
    }
  }

  async function applyFreshIceServers(peer: CallPeer) {
    try {
      const servers = await loadIceServers();
      if (callPeerMap.get(peer.id) !== peer || !servers.length) return;
      peer.pc.setConfiguration({ ...peer.pc.getConfiguration(), iceServers: servers, ...frameCrypto?.peerConfig() });
    } catch {}
  }

  async function restartPeerIce(peer: CallPeer) {
    // A path that stays broken is left alone until something changes, such as this connection coming back.
    if (peer.restartAttempts >= MAX_ICE_RESTARTS) return;
    const attempt = peer.restartAttempts++;
    callDebug('ice restart', {
      peer: shortPeerId(peer.id),
      attempt,
      offerer: isCallOfferer(peer.id),
      iceConnectionState: peer.pc.iceConnectionState,
      signalingState: peer.pc.signalingState,
    });
    schedulePeerRestart(peer.id, ICE_RESTART_RETRY_MS[Math.min(attempt, ICE_RESTART_RETRY_MS.length - 1)]);
    await applyFreshIceServers(peer);
    if (callPeerMap.get(peer.id) !== peer || !ws || ws.readyState !== 1) return;
    if (isCallOfferer(peer.id)) {
      await createAndSendOffer(peer, false, true);
    } else {
      await sendCallSignal({ action: 'restart', to: peer.id });
    }
  }

  function restartDisconnectedPeers() {
    if (!callActive) return;
    for (const peer of callPeerMap.values()) {
      if (peerMediaConnected(peer.pc) || peer.pc.iceConnectionState === 'new') continue;
      clearPeerRestart(peer);
      peer.restartAttempts = 0;
      schedulePeerRestart(peer.id, 500);
    }
  }

  async function createAndSendOffer(peer: CallPeer, waitForStable = false, iceRestart = false) {
    if (peer.makingOffer) {
      peer.needsRenegotiation = true;
      return;
    }
    if (peer.pc.signalingState !== 'stable') {
      if (iceRestart && peer.pc.signalingState === 'have-local-offer') {
        await peer.pc.setLocalDescription({ type: 'rollback' } as RTCSessionDescriptionInit).catch(() => {});
      } else if (!waitForStable || !(await waitForStableSignaling(peer.pc))) {
        peer.needsRenegotiation = true;
        return;
      }
    }
    if (iceRestart) peer.lastRestartAt = Date.now();
    peer.makingOffer = true;
    peer.needsRenegotiation = false;
    try {
      frameCrypto?.secure(peer.pc, peer.id);
      const offer = await peer.pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
      await peer.pc.setLocalDescription(offer);
      const sdp = sanitizeRelayDescription(peer.pc.localDescription);
      if (!sdp) throw new Error(t(dict, 'chat.callConnectionFailed'));
      await sendCallSignal({
        action: 'offer',
        to: peer.id,
        sdp,
      });
    } catch (e: any) {
      peer.needsRenegotiation = true;
      if (!iceRestart) callError = e?.message || t(dict, 'chat.callConnectionFailed');
    } finally {
      const retry = peer.needsRenegotiation;
      peer.makingOffer = false;
      syncCallPeers();
      if (retry && callActive) {
        setTimeout(() => {
          if (!callActive || peer.makingOffer || !callPeerMap.has(peer.id)) return;
          peer.needsRenegotiation = false;
          void createAndSendOffer(peer, true);
        }, 250);
      }
    }
  }

  async function answerOffer(signal: CallSignal) {
    if (!signal.sdp) return;
    const remoteSdp = sanitizeRelayDescription(signal.sdp);
    if (!remoteSdp) return;
    const peer = ensureCallPeer(signal.from, senderInfo(signal).name, senderInfo(signal).color, senderInfo(signal).alias);
    notePeerMediaKeys(peer, signal);
    try {
      if (peer.pc.signalingState !== 'stable') {
        await peer.pc.setLocalDescription({ type: 'rollback' } as RTCSessionDescriptionInit).catch(() => {});
      }
      await peer.pc.setRemoteDescription(hideVoiceActivity(remoteSdp));
      frameCrypto?.secure(peer.pc, peer.id);
      await flushPendingIce(signal.from);
      await applyPeerOutgoingTracks(peer);
      if (peer.sharedKeyId !== mediaKeys?.latest?.id) await shareMediaKey(peer.id);
      const answer = await peer.pc.createAnswer();
      await peer.pc.setLocalDescription(answer);
      const sdp = sanitizeRelayDescription(peer.pc.localDescription);
      if (!sdp) throw new Error(t(dict, 'chat.callConnectionFailed'));
      await sendCallSignal({
        action: 'answer',
        to: signal.from,
        sdp,
      });
    } catch (e: any) {
      callError = e?.message || t(dict, 'chat.callConnectionFailed');
    }
  }

  async function handleAnswer(signal: CallSignal) {
    if (!signal.sdp) return;
    const remoteSdp = sanitizeRelayDescription(signal.sdp);
    if (!remoteSdp) return;
    const peer = callPeerMap.get(signal.from);
    if (!peer || peer.pc.signalingState !== 'have-local-offer') return;
    try {
      await peer.pc.setRemoteDescription(hideVoiceActivity(remoteSdp));
      frameCrypto?.secure(peer.pc, peer.id);
      await flushPendingIce(signal.from);
    } catch (e: any) {
      callError = e?.message || t(dict, 'chat.callConnectionFailed');
    }
  }

  async function handleIce(signal: CallSignal) {
    if (!isRelayCandidateInit(signal.candidate)) return;
    const peer = callPeerMap.get(signal.from);
    if (!peer || !peer.pc.remoteDescription) {
      if (!pendingIce.has(signal.from) && pendingIce.size >= MAX_CALL_PEERS) return;
      const queue = pendingIce.get(signal.from) ?? [];
      if (queue.length >= MAX_PENDING_ICE_PER_PEER) return;
      queue.push(signal.candidate);
      pendingIce.set(signal.from, queue);
      callDebug('relay candidate queued', {
        peer: shortPeerId(signal.from),
        count: queue.length,
        sdpMid: signal.candidate.sdpMid || '',
        sdpMLineIndex: signal.candidate.sdpMLineIndex ?? null,
      });
      return;
    }
    try {
      await peer.pc.addIceCandidate(signal.candidate);
      callDebug('relay candidate added', {
        peer: shortPeerId(signal.from),
        sdpMid: signal.candidate.sdpMid || '',
        sdpMLineIndex: signal.candidate.sdpMLineIndex ?? null,
      });
    } catch (error) {
      callDebug('relay candidate add failed', {
        peer: shortPeerId(signal.from),
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
  }

  function clearDeferredSignal(peerId: string) {
    clearTimeout(deferredSignals.get(peerId)?.timer);
    deferredSignals.delete(peerId);
  }

  async function answerJoin(signal: CallSignal) {
    if (!callPeerMap.has(signal.from) && callPeerMap.size >= MAX_CALL_PEERS) return;
    const who = senderInfo(signal);
    const peer = ensureCallPeer(signal.from, who.name, who.color, who.alias);
    notePeerMediaKeys(peer, signal);
    peer.muted = signal.audio === false;
    peer.cameraOff = signal.video === false;
    peer.screenSharing = signal.screen === true;
    syncCallPeers();

    if (!signal.reply && clientId > signal.from) {
      await sendCallSignal({ action: 'join', to: signal.from, reply: true });
    }
    // The offer goes first: a media key is accepted only from a peer that already exists on the other side.
    if (clientId < signal.from) await createAndSendOffer(peer);
    await shareMediaKey(peer.id);
  }

  // Each offer costs a renegotiation and each join a new connection with several frames to send, so a signer gets only so
  // many in a while, whichever ids it uses. The newest one over the limit waits.
  async function takeSignal(signal: CallSignal) {
    const join = signal.action === 'join';
    const wait = (join ? joinRate : offerRate).take(idTag(signal.from));
    if (!wait) {
      clearDeferredSignal(signal.from);
      await (join ? answerJoin(signal) : answerOffer(signal));
      return;
    }
    const held = deferredSignals.get(signal.from);
    if (held) {
      held.signal = signal;
      return;
    }
    const timer = setTimeout(() => {
      const next = deferredSignals.get(signal.from)?.signal;
      deferredSignals.delete(signal.from);
      if (next) callSignals = callSignals.then(() => (callActive ? takeSignal(next) : undefined)).catch(() => {});
    }, wait);
    deferredSignals.set(signal.from, { signal, timer });
  }

  async function handleCallSignal(signal: CallSignal, signer: string) {
    if (!signal || signal.from === clientId || signal.callId !== CALL_ID) return;
    if (signal.to && signal.to !== clientId) return;
    if (!isCallPublicKey(signal.pub)) return;
    const held = [...callParticipants, ...callPeerMap.keys(), ...pendingIce.keys()].filter((id) => id !== clientId);
    if (signal.action !== 'leave' && !admitCallClient(signal.from, signerTag(signer), held, idTag)) return;
    callDebug('call signal in', {
      action: signal.action,
      from: shortPeerId(signal.from),
      toMe: signal.to === clientId,
      hasSdp: Boolean(signal.sdp),
      hasCandidate: Boolean(signal.candidate),
      audio: signal.audio,
      video: signal.video,
      screen: signal.screen,
    });

    const showActiveCallNotice = () => {
      if (callActive || callNoticeDismissed) return;
      activeCallNotice = {
        from: signal.from,
        name: senderInfo(signal).name,
        color: senderInfo(signal).color,
        alias: senderInfo(signal).alias,
      };
    };

    if (signal.action === 'presence') {
      noteCallParticipant(signal.from, senderInfo(signal).name, false);
      showActiveCallNotice();
      return;
    }

    if (signal.action === 'join') {
      noteCallParticipant(signal.from, senderInfo(signal).name, !signal.reply);
      if (!callActive) {
        showActiveCallNotice();
        return;
      }
      await takeSignal(signal);
      return;
    }

    if (signal.action === 'leave') {
      if (callActive) removeCallPeer(signal.from);
      dropCallParticipant(signal.from);
      if (activeCallNotice?.from === signal.from) activeCallNotice = null;
      return;
    }

    if (!callActive) {
      if (signal.action === 'offer') showActiveCallNotice();
      return;
    }

    if (!callPeerMap.has(signal.from) && callPeerMap.size >= MAX_CALL_PEERS) return;

    const known = callPeerMap.get(signal.from);
    if (known && signal.action !== 'offer' && notePeerMediaKeys(known, signal) && !keyRate.take(idTag(signal.from))) void shareMediaKey(known.id);

    if (signal.action === 'media-key') {
      await acceptMediaKey(signal);
      return;
    }

    if (signal.action === 'media-key-request') {
      if (known && !keyRate.take(idTag(signal.from))) await shareMediaKey(signal.from);
      return;
    }

    if (signal.action === 'offer') {
      await takeSignal(signal);
      return;
    }

    if (signal.action === 'answer') {
      await handleAnswer(signal);
      return;
    }

    if (signal.action === 'ice') {
      await handleIce(signal);
      return;
    }

    if (signal.action === 'restart') {
      const peer = callPeerMap.get(signal.from);
      if (!peer || !isCallOfferer(peer.id)) return;
      if (Date.now() - peer.lastRestartAt < ICE_RESTART_DEDUPE_MS) return;
      await applyFreshIceServers(peer);
      await createAndSendOffer(peer, false, true);
      return;
    }

    if (signal.action === 'media') {
      const peer = callPeerMap.get(signal.from);
      if (!peer) return;
      peer.muted = signal.audio === false;
      peer.cameraOff = signal.video === false;
      peer.screenSharing = signal.screen === true;
      syncCallPeers();
    }
  }

  function applyLocalMediaState() {
    if (!localStream) return;
    for (const track of localStream.getAudioTracks()) track.enabled = !micMuted;
    for (const track of localStream.getVideoTracks()) track.enabled = !cameraOff;
  }

  function getAudioConstraints(): MediaTrackConstraints {
    return {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      ...(selectedAudioInputId ? { deviceId: { exact: selectedAudioInputId } } : {}),
    };
  }

  function getVideoConstraints(): MediaTrackConstraints {
    return {
      width: { ideal: 1280 },
      height: { ideal: 720 },
      facingMode: 'user',
      ...(selectedVideoInputId ? { deviceId: { exact: selectedVideoInputId } } : {}),
    };
  }

  async function refreshDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      canSelectAudioOutput = supportsAudioOutputSelection();
      const devices = await navigator.mediaDevices.enumerateDevices();
      audioInputDevices = devices.filter((device) => device.kind === 'audioinput');
      videoInputDevices = devices.filter((device) => device.kind === 'videoinput');
      audioOutputDevices = canSelectAudioOutput ? devices.filter((device) => device.kind === 'audiooutput') : [];

      if (selectedAudioInputId && !audioInputDevices.some((device) => device.deviceId === selectedAudioInputId)) {
        selectedAudioInputId = '';
      }
      if (selectedVideoInputId && !videoInputDevices.some((device) => device.deviceId === selectedVideoInputId)) {
        selectedVideoInputId = '';
      }
      if (selectedAudioOutputId && !audioOutputDevices.some((device) => device.deviceId === selectedAudioOutputId)) {
        selectedAudioOutputId = '';
      }
    } catch {}
  }

  function ensureLocalStream(): MediaStream {
    if (!localStream) localStream = new MediaStream();
    return localStream;
  }

  function touchLocalStream() {
    localStream = localStream;
  }

  function processMicTrack(raw: MediaStreamTrack): MediaStreamTrack {
    const chain = buildMicChain(raw);
    if (!chain) return raw;
    micProcessing = { context: chain.context, raw };
    return chain.track;
  }

  function stopMicProcessing() {
    if (!micProcessing) return;
    micProcessing.raw.onended = null;
    if (micProcessing.raw.readyState !== 'ended') micProcessing.raw.stop();
    void micProcessing.context.close().catch(() => {});
    micProcessing = null;
  }

  function stopLocalTracks(kind: 'audio' | 'video') {
    if (!localStream) return;
    const tracks = kind === 'audio' ? localStream.getAudioTracks() : localStream.getVideoTracks();
    if (kind === 'audio') {
      stopLocalAudioMonitor();
      stopMicProcessing();
    }
    for (const track of tracks) {
      track.onended = null;
      localStream.removeTrack(track);
      if (track.readyState !== 'ended') track.stop();
    }
    touchLocalStream();
  }

  function getCurrentOutgoingAudioTrack(): MediaStreamTrack | null {
    if (micMuted) return null;
    return localStream?.getAudioTracks()[0] ?? null;
  }

  // A sender that cannot take the frame transform never gets a track, so no frame leaves unencrypted.
  function addSecuredTrack(peer: CallPeer, track: MediaStreamTrack, stream: MediaStream): RTCRtpSender | null {
    const sender = peer.pc.addTrack(track, stream);
    if (frameCrypto?.attachSender(sender, track.kind === 'video' ? 'video' : 'audio')) return sender;
    try { peer.pc.removeTrack(sender); } catch {}
    return null;
  }

  async function applyPeerOutgoingTracks(peer: CallPeer): Promise<boolean> {
    const audioTrack = getCurrentOutgoingAudioTrack();
    const videoTrack = getCurrentOutgoingVideoTrack();
    let needsOffer = false;

    needsOffer = setCallTransceiverDirection(peer.audioTransceiver, Boolean(audioTrack)) || needsOffer;
    if (peer.audioSender) {
      await peer.audioSender.replaceTrack(audioTrack);
    } else if (peer.audioTransceiver) {
      peer.audioSender = peer.audioTransceiver.sender;
      await peer.audioSender.replaceTrack(audioTrack);
    } else if (audioTrack && localStream) {
      peer.audioSender = addSecuredTrack(peer, audioTrack, localStream);
      needsOffer = Boolean(peer.audioSender) || needsOffer;
    }

    needsOffer = setCallTransceiverDirection(peer.videoTransceiver, Boolean(videoTrack)) || needsOffer;
    const videoStream = getCallVideoStream(videoTrack);
    if (peer.videoSender) {
      await peer.videoSender.replaceTrack(videoTrack);
    } else if (peer.videoTransceiver) {
      peer.videoSender = peer.videoTransceiver.sender;
      await peer.videoSender.replaceTrack(videoTrack);
    } else if (videoTrack && videoStream) {
      peer.videoSender = addSecuredTrack(peer, videoTrack, videoStream);
      needsOffer = Boolean(peer.videoSender) || needsOffer;
    }

    return needsOffer;
  }

  async function setOutgoingAudioTrack(track: MediaStreamTrack | null) {
    const renegotiations: Promise<void>[] = [];
    const stream = track ? ensureLocalStream() : localStream;

    for (const peer of callPeerMap.values()) {
      const needsOffer = setCallTransceiverDirection(peer.audioTransceiver, Boolean(track));

      if (peer.audioSender) {
        await peer.audioSender.replaceTrack(track);
      } else if (peer.audioTransceiver) {
        peer.audioSender = peer.audioTransceiver.sender;
        await peer.audioSender.replaceTrack(track);
      } else if (track && stream) {
        peer.audioSender = addSecuredTrack(peer, track, stream);
        if (peer.audioSender) renegotiations.push(createAndSendOffer(peer, true));
      }

      if (needsOffer) renegotiations.push(createAndSendOffer(peer, true));
    }

    await Promise.all(renegotiations);
    await Promise.all([...callPeerMap.values()].map(tunePeerSenders));
  }

  async function setOutgoingVideoTrack(track: MediaStreamTrack | null) {
    const renegotiations: Promise<void>[] = [];
    const stream = getCallVideoStream(track);

    for (const peer of callPeerMap.values()) {
      const needsOffer = setCallTransceiverDirection(peer.videoTransceiver, Boolean(track));

      if (peer.videoSender) {
        await peer.videoSender.replaceTrack(track);
      } else if (peer.videoTransceiver) {
        peer.videoSender = peer.videoTransceiver.sender;
        await peer.videoSender.replaceTrack(track);
      } else if (track && stream) {
        peer.videoSender = addSecuredTrack(peer, track, stream);
        if (peer.videoSender) renegotiations.push(createAndSendOffer(peer, true));
      }

      if (needsOffer) renegotiations.push(createAndSendOffer(peer, true));
    }

    await Promise.all(renegotiations);
    await Promise.all([...callPeerMap.values()].map(tunePeerSenders));
  }

  async function tuneSender(sender: RTCRtpSender | null, kind: 'audio' | 'video') {
    if (!sender?.track) return;
    try {
      const params = sender.getParameters();
      if (!params.encodings?.length) return;
      const screen = kind === 'video' && sender.track === screenTrack;
      for (const encoding of params.encodings) {
        encoding.priority = kind === 'audio' ? 'high' : 'low';
        encoding.networkPriority = kind === 'audio' ? 'high' : 'low';
        if (kind === 'video') {
          encoding.maxBitrate = screen ? SCREEN_MAX_BITRATE : CAMERA_MAX_BITRATE;
          if (screen) encoding.maxFramerate = 15;
        }
      }
      if (kind === 'video') {
        (params as RTCRtpSendParameters & { degradationPreference?: string }).degradationPreference = screen ? 'maintain-resolution' : 'balanced';
      }
      await sender.setParameters(params);
    } catch {}
  }

  async function tunePeerSenders(peer: CallPeer) {
    await tuneSender(peer.audioSender, 'audio');
    await tuneSender(peer.videoSender, 'video');
  }

  function getCurrentOutgoingVideoTrack(): MediaStreamTrack | null {
    if (screenTrack) return screenTrack;
    if (cameraOff) return null;
    return localStream?.getVideoTracks()[0] ?? null;
  }

  async function syncOutgoingVideoTrack() {
    await setOutgoingVideoTrack(getCurrentOutgoingVideoTrack());
  }

  async function startCall() {
    if (callActive || callJoining || !connected || !verified) return;
    if (typeof RTCPeerConnection === 'undefined') {
      callError = tApp(dict, 'chat.callUnsupported', appMode);
      return;
    }
    const transformMode = frameTransformMode();
    if (!transformMode) {
      callError = tApp(dict, 'chat.callE2eeUnsupported', appMode);
      return;
    }

    callJoining = true;
    callError = '';
    activeCallNotice = null;
    callNoticeDismissed = false;
    callSettingsOpen = false;
    callDebug('call start requested', {
      connected,
      verified,
      serverLatencyMs,
      serverQuality,
    });

    try {
      await loadIceServers(true);
      try {
        callKeyPair = await createCallKeyPair();
        callKem = createKemKeyPair();
        frameCrypto = new CallFrameEncryption(transformMode, { onMissingKey: requestMediaKey, onError: failCallEncryption });
      } catch {
        throw new Error(t(dict, 'chat.callE2eeFailed'));
      }
      mediaKeys = new MediaKeySchedule((key) => frameCrypto?.setSendKey(key), mediaKeyRotated);
      mediaKeys.start();
      localStream = new MediaStream();
      micMuted = true;
      cameraOff = true;
      callAudioMuted = false;
      callActive = true;
      updateRelayQuality();
      startRelayStatsMonitor();
      await refreshDevices();
      callDebug('call started', {
        frameTransform: transformMode,
        audioInputs: audioInputDevices.length,
        videoInputs: videoInputDevices.length,
        audioOutputs: audioOutputDevices.length,
      });
      await sendCallSignal({ action: 'join', reply: false });
      noteCallParticipant(clientId, identity.name, true);
    } catch (e: any) {
      callError = e?.message || t(dict, 'chat.callStartFailed');
      callDebug('call start failed', { error: callError });
      cleanupCall(false);
    } finally {
      callJoining = false;
    }
  }

  function dismissCallNotice() {
    activeCallNotice = null;
    callNoticeDismissed = true;
  }

  $: if (appMode && activeCallNotice && !callActive) {
    try { navigator.vibrate?.([280, 160, 280]); } catch {}
  }

  async function joinActiveCall() {
    activeCallNotice = null;
    callNoticeDismissed = false;
    await startCall();
  }

  function cleanupCall(clearError = true) {
    callDebug('call cleanup', {
      clearError,
      peers: callPeerMap.size,
      active: callActive,
      relayConnected,
      relayRttMs,
    });
    closeCallFullscreen(false);
    if (callParticipants.has(clientId)) {
      for (const id of [...callParticipants]) if (id !== clientId && !callPeerMap.has(id)) callParticipants.delete(id);
      dropCallParticipant(clientId);
    }
    for (const peer of callPeerMap.values()) {
      clearPeerRestart(peer);
      peer.pc.close();
    }
    callPeerMap.clear();
    pendingIce.clear();
    for (const peerId of [...deferredSignals.keys()]) clearDeferredSignal(peerId);
    callRun++;
    answers.drop(undefined, 'call ');
    for (const rate of [offerRate, joinRate, keyRate]) rate.clear();
    mediaKeys?.wipe();
    mediaKeys = null;
    frameCrypto?.close();
    frameCrypto = null;
    callKeyPair = null;
    callKem?.secretKey.fill(0);
    callKem = null;
    mediaKeySenders.clear();
    mediaKeyRequestedAt.clear();
    callPeers = [];
    stopAllAudioMonitors();
    stopRelayStatsMonitor();
    if (localStream) {
      for (const track of localStream.getTracks()) track.stop();
    }
    stopMicProcessing();
    if (screenTrack) {
      screenTrack.onended = null;
      screenTrack.stop();
    }
    localStream = null;
    screenTrack = null;
    callActive = false;
    callJoining = false;
    activeCallNotice = null;
    callNoticeDismissed = false;
    micMuted = true;
    cameraOff = true;
    screenSharing = false;
    callAudioMuted = false;
    callSettingsOpen = false;
    updateRelayQuality();
    if (clearError) callError = '';
  }

  async function endCall(notify = true) {
    const shouldNotify = notify && callActive;
    callDebug('call end requested', { notify, shouldNotify });
    const left = shouldNotify ? sendCallSignal({ action: 'leave' }) : undefined;
    cleanupCall();
    await left?.catch(() => {});
  }

  async function toggleMic() {
    await setMicMuted(!micMuted);
  }

  async function setMicMuted(nextMuted: boolean) {
    if (!callActive || callJoining) return;

    if (nextMuted) {
      micMuted = true;
      stopLocalTracks('audio');
      await setOutgoingAudioTrack(null);
      await sendCallSignal({ action: 'media' });
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      callError = tApp(dict, 'chat.callUnsupported', appMode);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: getAudioConstraints(), video: false });
      const raw = stream.getAudioTracks()[0];
      if (!raw) throw new Error(t(dict, 'chat.callMicrophoneStartFailed'));

      stopLocalTracks('audio');
      const track = processMicTrack(raw);
      ensureLocalStream().addTrack(track);
      touchLocalStream();
      micMuted = false;
      callError = '';

      const deviceId = raw.getSettings().deviceId;
      if (deviceId) selectedAudioInputId = deviceId;
      raw.onended = () => {
        micMuted = true;
        stopLocalTracks('audio');
        void setOutgoingAudioTrack(null).then(() => sendCallSignal({ action: 'media' }));
      };

      applyLocalMediaState();
      startLocalAudioMonitor();
      await refreshDevices();
      await setOutgoingAudioTrack(track);
      await sendCallSignal({ action: 'media' });
    } catch (e: any) {
      micMuted = true;
      callError = e?.name === 'NotAllowedError'
        ? t(dict, 'chat.callMicrophonePermissionDenied')
        : (e?.message || t(dict, 'chat.callMicrophoneStartFailed'));
    }
  }

  async function handleAudioInputChange() {
    if (!micMuted) await setMicMuted(false);
  }

  async function handleVideoInputChange() {
    if (!cameraOff) await setCameraOff(false);
  }

  async function toggleCamera() {
    await setCameraOff(!cameraOff);
  }

  async function setCameraOff(nextOff: boolean) {
    if (!callActive || callJoining) return;

    if (nextOff) {
      cameraOff = true;
      stopLocalTracks('video');
      if (!screenSharing) await syncOutgoingVideoTrack();
      await sendCallSignal({ action: 'media' });
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      callError = tApp(dict, 'chat.callUnsupported', appMode);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: getVideoConstraints() });
      const track = stream.getVideoTracks()[0];
      if (!track) throw new Error(t(dict, 'chat.callCameraStartFailed'));

      stopLocalTracks('video');
      ensureLocalStream().addTrack(track);
      touchLocalStream();
      cameraOff = false;
      callError = '';

      const deviceId = track.getSettings().deviceId;
      if (deviceId) selectedVideoInputId = deviceId;
      track.onended = () => {
        cameraOff = true;
        void syncOutgoingVideoTrack().then(() => sendCallSignal({ action: 'media' }));
      };

      applyLocalMediaState();
      await refreshDevices();
      if (!screenSharing) await syncOutgoingVideoTrack();
      await sendCallSignal({ action: 'media' });
    } catch (e: any) {
      cameraOff = true;
      callError = e?.name === 'NotAllowedError'
        ? t(dict, 'chat.callCameraPermissionDenied')
        : (e?.message || t(dict, 'chat.callCameraStartFailed'));
    }
  }

  async function setCallAudioMuted(nextMuted: boolean) {
    callAudioMuted = nextMuted;
  }

  function setBlurWhenAway(nextBlur: boolean) {
    blurWhenAway = nextBlur;
    try { localStorage.setItem(BLUR_WHEN_AWAY_STORAGE_KEY, nextBlur ? '1' : '0'); } catch {}
  }

  async function setCallVolume(value: number | string) {
    const next = Number(value);
    if (!Number.isFinite(next)) return;
    callVolume = Math.max(0, Math.min(1, next));
    if (callVolume > 0 && callAudioMuted) callAudioMuted = false;
  }

  function setPeerVolume(peerId: string, value: number | string) {
    const peer = callPeerMap.get(peerId);
    const next = Number(value);
    if (!peer || !Number.isFinite(next)) return;
    peer.volume = Math.max(0, Math.min(1, next));
    if (peer.volume > 0 && peer.audioMuted) peer.audioMuted = false;
    syncCallPeers();
  }

  function setPeerAudioMuted(peerId: string, nextMuted: boolean) {
    const peer = callPeerMap.get(peerId);
    if (!peer) return;
    peer.audioMuted = nextMuted;
    syncCallPeers();
  }

  function handleAudioOutputChange() {
    resumeVisibleCallMedia();
  }

  async function refreshCallDevices() {
    await refreshDevices();
  }

  async function startScreenShare() {
    if (!callActive || callJoining) return;
    if (!navigator.mediaDevices?.getDisplayMedia) {
      callError = tApp(dict, 'chat.callScreenUnsupported', appMode);
      return;
    }

    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 15, max: 30 } },
        audio: false,
      });
      const track = displayStream.getVideoTracks()[0];
      if (!track) throw new Error(t(dict, 'chat.callScreenStartFailed'));

      if (screenTrack) await stopScreenShare(false);

      if ('contentHint' in track) track.contentHint = 'detail';
      screenTrack = track;
      screenSharing = true;
      callError = '';

      track.onended = () => {
        void stopScreenShare();
      };

      await syncOutgoingVideoTrack();
      await sendCallSignal({ action: 'media' });
    } catch (e: any) {
      screenSharing = false;
      screenTrack = null;
      callError = e?.name === 'NotAllowedError'
        ? t(dict, 'chat.callScreenPermissionDenied')
        : (e?.message || t(dict, 'chat.callScreenStartFailed'));
    }
  }

  async function stopScreenShare(notify = true) {
    const track = screenTrack;
    if (!track && !screenSharing) return;

    screenSharing = false;
    screenTrack = null;

    if (track) {
      track.onended = null;
      if (track.readyState !== 'ended') track.stop();
    }

    await syncOutgoingVideoTrack();

    if (notify) await sendCallSignal({ action: 'media' });
  }

  function getCallFullscreenMedia(target: CallFullscreenTarget | null): CallFullscreenMedia | null {
    if (!target) return null;

    if (target.source === 'local') {
      if (!localDisplayStream || !localHasVisibleVideo) return null;
      return {
        name: screenSharing ? t(dict, 'chat.callScreenSharing') : t(dict, 'chat.callYou'),
        stream: localDisplayStream,
        isScreen: screenSharing,
      };
    }

    const peer = target.peerId ? callPeerMap.get(target.peerId) : null;
    if (!peer?.stream || !peer.stream.getVideoTracks().length || (!peer.screenSharing && peer.cameraOff)) return null;
    return {
      name: peer.name,
      stream: peer.stream,
      isScreen: peer.screenSharing,
    };
  }

  function getNativeFullscreenElement(): Element | null {
    if (typeof document === 'undefined') return null;
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
    };
    return document.fullscreenElement || doc.webkitFullscreenElement || null;
  }

  async function requestNativeFullscreen(node: HTMLElement) {
    const fullscreenNode = node as HTMLElement & {
      webkitRequestFullscreen?: () => void;
    };

    try {
      if (node.requestFullscreen) {
        await node.requestFullscreen({ navigationUI: 'hide' } as FullscreenOptions);
        callFullscreenNativeActive = true;
        return;
      }
      if (fullscreenNode.webkitRequestFullscreen) {
        fullscreenNode.webkitRequestFullscreen();
        callFullscreenNativeActive = true;
      }
    } catch {
      callFullscreenNativeActive = false;
    }
  }

  async function exitNativeFullscreen() {
    if (typeof document === 'undefined') return;
    const doc = document as Document & {
      webkitExitFullscreen?: () => void;
    };

    try {
      if (document.exitFullscreen && document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (doc.webkitExitFullscreen && doc.webkitFullscreenElement) {
        doc.webkitExitFullscreen();
      }
    } catch {}
  }

  function openCallFullscreen(target: CallFullscreenTarget) {
    callFullscreenOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    callFullscreenTarget = target;
    requestAnimationFrame(() => {
      callFullscreenOverlayEl?.focus();
      if (callFullscreenOverlayEl) void requestNativeFullscreen(callFullscreenOverlayEl);
    });
  }

  function closeCallFullscreen(exitNative = true) {
    const shouldExitNative = exitNative && callFullscreenNativeActive && Boolean(getNativeFullscreenElement());
    const opener = callFullscreenOpener;
    callFullscreenOpener = null;
    callFullscreenTarget = null;
    callFullscreenMedia = null;
    callFullscreenNativeActive = false;
    if (shouldExitNative) void exitNativeFullscreen();
    if (typeof window === 'undefined') return;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      if (opener && opener !== document.body && opener.isConnected) opener.focus();
      else document.querySelector<HTMLElement>('.call__expand, .call__corner')?.focus();
    }));
  }

  function handleCallFullscreenKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && composerMenuOpen) {
      composerMenuOpen = false;
      document.querySelector<HTMLElement>('.chat-attach-menu > button')?.focus();
      return;
    }
    if (event.key === 'Escape' && appMode && emojiTarget) { closeEmoji(); return; }
    if (event.key === 'Escape' && appMode && actionMenuFor) { actionMenuFor = null; return; }
    if (event.key === 'Escape' && appMode && membersOpen) { membersOpen = false; nameEditing = false; return; }
    if (event.key === 'Escape' && callFullscreenTarget) closeCallFullscreen();
  }

  function handleNativeFullscreenChange() {
    if (!callFullscreenNativeActive || getNativeFullscreenElement()) return;
    callFullscreenNativeActive = false;
    if (callFullscreenTarget) closeCallFullscreen(false);
  }

  function handleVisibility() {
    if (typeof document === 'undefined') return;
    if (isIosDevice()) {
      if (document.hidden) {
        if (!callActive) {
          socketPaused = true;
          noteSocketGone();
          try { ws?.close(1000, 'hidden'); } catch {}
        }
      } else {
        socketPaused = false;
        try { ws?.reconnect(); } catch {}
      }
    }
    blurred = document.hidden || !document.hasFocus();
    if (callActive && !document.hidden) void holdCallWakeLock(true);
    if (!blurred) {
      clearUnread();
      sendServerPing();
      scrollToBottom();
    }
  }

  const IMAGE_EXTS = new Set(['png','jpg','jpeg','gif','webp','bmp','ico']);
  const TEXT_EXTS = new Set(['txt','md','json','csv','log','xml','yaml','yml','toml','ini','env','cfg','conf','html','css','js','ts','py','sh','sql','go','rs','c','h','cpp','java','rb','php','swift','kt']);
  const PREVIEW_TEXT_LIMIT = 500;

  function getFileExt(name: string): string {
    return name.split('.').pop()?.toLowerCase() ?? '';
  }

  const IMAGE_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon' };
  const PREVIEW_CONCURRENCY = 3;
  const PREVIEW_TIMEOUT_MS = 30_000;
  const previewAborts = new Map<string, AbortController>();
  const previewBudget = new PreviewBudget();
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  type HeldPreview = { id: string; pk?: string; via?: string; mine: boolean; bytes: number; url?: string };
  const heldPreviews = new Map<string, HeldPreview>();
  let previewActive = 0;
  const previewWaiting: Array<() => void> = [];

  function isPreviewable(msg: Message): boolean {
    if (!msg.file || msg.file.voice) return false;
    const ext = getFileExt(msg.file.name);
    return IMAGE_EXTS.has(ext) || TEXT_EXTS.has(ext);
  }

  // Only small attachments are fetched without being asked for; the rest keep their download button.
  function autoPreviews(msg: Message): boolean {
    return isPreviewable(msg) && autoPreviewAllowed(msg.file?.size);
  }

  function takePreview(msg: Message): boolean {
    if (!msg.file || !autoPreviews(msg) || fileGone(msg)) return false;
    const requests = downloadSources(msg.file.urls).reduce((sum, url) => sum + (isSendUrl(url) ? SEND_PREVIEW_REQUESTS : 1), 0);
    if (!requests) return false;
    if (previewBudget.take(previewSource(msg), requests, previewTransferBytes(msg.file.size))) return true;
    previewTimer ??= setTimeout(() => {
      previewTimer = undefined;
      previewNewest();
    }, previewBudget.wait());
    return false;
  }

  function previewSource(msg: Message): string {
    const source = sourceOf(msg);
    return sourcePresent(source) ? source : '';
  }

  // History arrives oldest first, but the budget should go to what is at the end of the chat, and to each member in turn.
  function previewNewest() {
    const queues = new Map<string, Message[]>();
    for (const msg of [...messages].reverse()) {
      if (!autoPreviews(msg)) continue;
      const queue = queues.get(previewSource(msg)) ?? [];
      queues.set(previewSource(msg), queue);
      if (queue.length < PREVIEW_BACKLOG) queue.push(msg);
    }
    const order = [...queues].sort(([a], [b]) => previewBudget.lastServed(a) - previewBudget.lastServed(b)).map(([, queue]) => queue);
    for (let i = 0; i < PREVIEW_BACKLOG; i++) {
      for (const queue of order) {
        const msg = queue[i];
        if (!msg || msg.previewState || !msg.revealed || !takePreview(msg)) continue;
        msg.previewState = 'loading';
        void autoPreview(msg);
      }
    }
    messages = messages;
  }

  function releasePreview(id: string) {
    previewAborts.get(id)?.abort();
    const held = heldPreviews.get(id);
    heldPreviews.delete(id);
    if (!held?.url) return;
    if (lightbox?.url === held.url) closeLightbox();
    URL.revokeObjectURL(held.url);
  }

  function trimPreviews() {
    const others = [...heldPreviews.values()].filter((held) => !held.mine && (!held.url || held.url !== lightbox?.url));
    for (const { id } of overflow(others, (held) => sourceOf(held), (held) => held.bytes, PREVIEW_MEMORY, sourcePresent, (source) => connectionClients.firstHeard(source), (source) => connectionClients.stayed(source))) {
      releasePreview(id);
      const msg = messages.find((m) => m.id === id);
      if (msg) Object.assign(msg, { preview: undefined, previewState: 'failed' });
    }
  }

  async function withPreviewSlot<T>(run: () => Promise<T>): Promise<T> {
    if (previewActive >= PREVIEW_CONCURRENCY) await new Promise<void>((resolve) => previewWaiting.push(resolve));
    previewActive++;
    try {
      return await run();
    } finally {
      previewActive--;
      previewWaiting.shift()?.();
    }
  }

  async function decodeImage(url: string): Promise<{ width: number; height: number }> {
    const img = new Image();
    img.src = url;
    await img.decode();
    return { width: img.naturalWidth, height: img.naturalHeight };
  }

  async function autoPreview(msg: Message, local?: Blob) {
    if (!msg.file || !(local ? isPreviewable(msg) : autoPreviews(msg))) return;
    const { id } = msg;
    const ext = getFileExt(msg.file.name);
    const isImage = IMAGE_EXTS.has(ext);
    msg.previewState = 'loading';
    releasePreview(id);
    const abort = new AbortController();
    const { signal } = abort;
    previewAborts.set(id, abort);

    const run = async () => {
      if (signal.aborted) return;
      const data = local ? new Uint8Array(await local.arrayBuffer()) : (await openChatFile(msg, signal))?.data ?? null;
      if (signal.aborted) return;
      let preview: Message['preview'];
      if (data && isImage && (local || previewableImage(data))) {
        const url = URL.createObjectURL(new Blob([data as BlobPart], { type: IMAGE_MIME[ext] || 'image/png' }));
        const size = await decodeImage(url).catch(() => null);
        if (size && !signal.aborted) preview = { type: 'image', url, ...size };
        else URL.revokeObjectURL(url);
      } else if (data && !isImage) {
        preview = { type: 'text', text: new TextDecoder().decode(data), expanded: false };
      }
      if (signal.aborted) return;
      // The row may have been replaced by a changed copy in the meantime.
      const row = messages.find((m) => m.id === id) ?? msg;
      row.preview = preview;
      row.previewState = preview ? 'ready' : 'failed';
      if (preview && data) heldPreviews.set(id, { id, pk: row.pk, via: row.via, mine: row.mine, bytes: data.length, url: preview.url });
      trimPreviews();
      const pinned = stickToBottom;
      messages = messages;
      if (pinned) scrollToBottom();
    };

    await (local ? run() : withPreviewSlot(run));
    if (previewAborts.get(id) === abort) previewAborts.delete(id);
  }

  const liveClients = new Map<string, Set<string>>();
  const leaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const recentMemberNotices: { kind: string; subject: string; time: number }[] = [];
  const absences = new Absences();
  const takenBack = new Set<string>();
  type HeldNotice = { id: string; parsed: any; signer: string; signed?: string; via?: string; at: number; until: number };
  // By the member they are about: notices that nothing here can confirm or refute yet.
  const heldNotices = new Map<string, HeldNotice>();
  const MAX_HELD_STRANGERS = 64;
  const doubtTimers = new Set<ReturnType<typeof setTimeout>>();
  const LEAVE_TURN_MS = 5000;
  const openedAt = Date.now();

  function clientArrived(signer: string, clientId: unknown) {
    if (typeof clientId !== 'string' || !clientId) return;
    const set = liveClients.get(signer) ?? new Set<string>();
    set.add(clientId);
    liveClients.set(signer, set);
    refreshOnline();
    const pending = leaveTimers.get(signer);
    if (pending) {
      clearTimeout(pending);
      leaveTimers.delete(signer);
    }
    const { wrong, doubtful, brief } = absences.returned(signer);
    const held = heldNotices.get(signer);
    if (brief) heldNotices.delete(signer);
    else if (held) held.until = Math.min(held.until, Date.now() + RETURN_WORD_MS);
    takeBackNotices(signer, wrong, !brief);
    if (!doubtful.length) return;
    const timer = setTimeout(() => {
      doubtTimers.delete(timer);
      takeBackNotices(signer, doubtful);
    }, RETURN_WORD_MS);
    doubtTimers.add(timer);
  }

  // A member who announces a return was gone for the whole grace period by their own account. A join from before the
  // departure proves nothing: an ordinary one would then vouch for any notice about a member who is here.
  function saidJoined(subject: string, leftAt: number): boolean {
    return messages.some(({ notice, time }) => notice?.kind === 'joined' && notice.who === subject && time > leftAt);
  }

  function takeBackNotices(subject: string, noted: string[], mayStand = false) {
    const rows = messages.filter((msg) => msg.notice && noted.includes(msg.id) && !saidJoined(subject, msg.time));
    const ids = rows.map((msg) => msg.id);
    if (!ids.length) return;
    for (const { id, pk, signed, via, time } of rows) {
      if (mayStand && pk && signed) holdNotice(subject, { id, parsed: JSON.parse(signed), signer: pk, signed, via, at: time, until: Date.now() + RETURN_WORD_MS });
    }
    for (const id of ids) {
      takenBack.add(`member-event:${id}`);
      forgetLocalMessage(`member-event:${id}`);
    }
    messages = messages.filter((msg) => !msg.notice || !ids.includes(msg.id));
    for (let i = recentMemberNotices.length - 1; i >= 0; i--) {
      if (recentMemberNotices[i].kind === 'left' && recentMemberNotices[i].subject === subject) recentMemberNotices.splice(i, 1);
    }
  }

  function clientDeparted(clientId: string, signer: string) {
    const set = liveClients.get(signer);
    if (signer === mySignerId || !set || !set.delete(clientId)) return;
    refreshOnline();
    if (set.size) return;
    absences.gone(signer);
    heldNotices.delete(signer);
    awaitReturn(signer, MEMBER_LEAVE_GRACE_MS);
  }

  function holdNotice(subject: string, held: HeldNotice) {
    const known = heldNotices.get(subject);
    if (known && known.until > Date.now() && known.at >= held.at) return;
    if (!known && !members.has(subject) && heldNotices.size >= MAX_HELD_STRANGERS) return;
    heldNotices.set(subject, held);
  }

  function showHeldNotice(subject: string): boolean {
    const held = heldNotices.get(subject);
    heldNotices.delete(subject);
    if (!held || Date.now() > held.until || !showNotice(held.id, held.parsed, held.signer, held.signed, held.via)) return false;
    const key = `member-event:${held.id}`;
    takenBack.delete(key);
    if (held.signed && !messageTtl(held.parsed.ttl, getRoomTtlSeconds())) void storeLocalSigned(key, held.signed, held.at).catch(() => {});
    followIncoming(false);
    return true;
  }

  // Two notices tell of the same absence unless the member was heard from in between. Clocks may differ, but whatever a
  // member said before leaving is older than the notice by the whole grace period.
  function alreadyGone(subject: string, at: number): boolean {
    return messages.some(({ notice, time }) => {
      if (notice?.kind !== 'left' || notice.who !== subject) return false;
      const [from, to] = [Math.min(time, at) - MEMBER_LEAVE_GRACE_MS / 2, Math.max(time, at)];
      return !absences.seenBetween(subject, from, to) && !messages.some((msg) => msg.pk === subject && msg.time > from && msg.time < to);
    });
  }

  function judgeLeave(subject: string, at: number, fromHistory: boolean): 'show' | 'hold' | 'refuse' {
    if (liveClients.get(subject)?.size) {
      if (!fromHistory && !absences.mayHaveLeft(subject)) return 'refuse';
      return saidJoined(subject, at) ? 'show' : 'hold';
    }
    if (absences.premature(subject, at, fromHistory)) return 'refuse';
    return absences.mayReturn(subject, at, fromHistory) ? 'hold' : 'show';
  }

  function awaitReturn(signer: string, wait: number, turn = 0) {
    clearTimeout(leaveTimers.get(signer));
    leaveTimers.set(signer, setTimeout(() => {
      leaveTimers.delete(signer);
      // Joining again looks after everyone who is still missing.
      if (!joinedRoom || liveClients.get(signer)?.size) return;
      const unsure = absences.unsureFor(signer);
      if (unsure) return awaitReturn(signer, unsure);
      if (showHeldNotice(signer) || !members.has(signer) || alreadyGone(signer, Date.now())) return absences.recorded(signer);
      const proven = absences.provenIn(signer);
      if (proven === undefined) return;
      if (proven) return awaitReturn(signer, proven);
      liveClients.delete(signer);
      // One member speaks for all. The next in line takes over when that one never knew the member or stays silent.
      const present = [...new Set([...liveClients].flatMap(([pk, ids]) => (ids.size ? [pk] : [])).concat(mySignerId))].filter(Boolean).sort();
      if (present.indexOf(mySignerId) > turn) return awaitReturn(signer, LEAVE_TURN_MS, turn + 1);
      void announceLeave(signer, turn);
    }, wait));
  }

  async function announceLeave(signer: string, turn: number) {
    if (await sendMemberEvent('left', { name: signer })) absences.recorded(signer);
    else if (!destroyed && !leaveTimers.has(signer)) awaitReturn(signer, LEAVE_TURN_MS, turn);
  }

  function sentLabel(): string {
    return nickname || aliasKey(alias);
  }

  function heldLabel(label: string, pk: string): { key: string; name: string } | null {
    const al = parseAlias(label.split('-').map(Number));
    if (al && aliasKey(al) === label && trustTable[label]?.includes(pk)) return { key: label, name: aliasName(dict, al) };
    const nick = parseNickname(label);
    return nick && trustTable[nicknameKey(nick)]?.includes(pk) ? { key: nicknameKey(nick), name: nick } : null;
  }

  // Everything a notice says comes from the key it is about, never from text its signer wrote.
  function describeMemberEvent(parsed: any, signer: string, fromHistory = false): { text: string; notice: MemberNotice } | null {
    if (parsed.kind === 'left') {
      const at = messageTime(parsed.createdAt || parsed._sentAt);
      if (mySignerId && parsed.name === mySignerId) {
        // What happened after an earlier visit. `announceReturn` needs it to know that the others saw this member go.
        if (signer === mySignerId || !fromHistory || at >= openedAt) return null;
        return { text: t(dict, 'chat.leftRoom').replace('{name}', identity.name), notice: { kind: 'left', who: mySignerId, key: myLabelKey() } };
      }
      const member = members.get(parsed.name);
      if (!member || member.pk === signer) return null;
      return { text: t(dict, 'chat.leftRoom').replace('{name}', member.name), notice: { kind: 'left', who: member.pk, key: member.key } };
    }
    const who = senderInfo(parsed);
    const notice = { kind: parsed.kind, who: signer, key: who.key };
    if (parsed.kind === 'joined') return { text: t(dict, 'chat.joinedRoom').replace('{name}', who.name), notice };
    const from = heldLabel(parsed.from, signer);
    if (!from || from.name === who.name) return null;
    return { text: t(dict, 'chat.renamed').replace('{from}', from.name).replace('{to}', who.name), notice };
  }

  function memberEventSubject(parsed: any, signer: string): string {
    if (parsed.kind === 'left') return parsed.name;
    if (parsed.kind === 'renamed') return `${signer}\n${parsed.from}\n${parsed.to}`;
    return signer;
  }

  function applyMemberEvent(id: string, parsed: any, signer: string, signed?: string, fromHistory = false, via?: string): boolean {
    const subject = memberEventSubject(parsed, signer);
    const at = messageTime(parsed.createdAt || parsed._sentAt);
    if (parsed.kind === 'left' && subject !== mySignerId) {
      if (subject === signer || alreadyGone(subject, at)) return false;
      const verdict = judgeLeave(subject, at, fromHistory);
      if (verdict === 'hold') {
        const present = Boolean(liveClients.get(subject)?.size);
        holdNotice(subject, { id, parsed, signer, signed, via, at, until: present ? Date.now() + RETURN_WORD_MS : Infinity });
        if (!present && heldNotices.has(subject)) awaitReturn(subject, absences.unsureFor(subject));
      }
      if (verdict !== 'show') return false;
    }
    if (!showNotice(id, parsed, signer, signed, via, fromHistory)) return false;
    const held = parsed.kind === 'joined' ? heldNotices.get(signer) : undefined;
    if (held && saidJoined(signer, held.at)) showHeldNotice(signer);
    return true;
  }

  function showNotice(id: string, parsed: any, signer: string, signed?: string, via?: string, fromHistory = false): boolean {
    const described = describeMemberEvent(parsed, signer, fromHistory);
    if (!described) return false;
    // Members who notice the same change each announce it under an id of their own.
    const subject = memberEventSubject(parsed, signer);
    const at = messageTime(parsed.createdAt || parsed._sentAt);
    if (recentMemberNotices.some((n) => isDuplicateMemberNotice(n, parsed.kind, subject, at))) return false;
    recentMemberNotices.push({ kind: parsed.kind, subject, time: at });
    if (recentMemberNotices.length > 64) recentMemberNotices.splice(0, recentMemberNotices.length - 64);
    const msg: Message = {
      id, ...described, sender: '', initials: parsed.kind === 'left' ? '←' : '→', color: 'var(--accent)',
      mine: false, time: at, ttl: 0, remaining: 0, pk: signer, via,
      ...(signed ? { signed } : {}),
    };
    messages = keepRows([...messages, msg].sort((x, y) => x.time - y.time));
    if (parsed.kind === 'left' && subject !== mySignerId && !liveClients.get(subject)?.size) absences.noted(subject, id, at);
    return true;
  }

  async function sendMemberEvent(kind: 'joined' | 'left' | 'renamed', extra: { name?: string; from?: string; to?: string } = {}): Promise<boolean> {
    if (!verified || !cryptoKey || (roomConfig.mode === 'live' && !fsSession)) return false;
    const ttl = roomConfig.mode === 'live' ? 0 : getRoomTtlSeconds();
    const createdAt = Date.now();
    const subject = memberEventSubject({ kind, ...extra }, mySignerId);
    const id = ownedId(mySignerId, await memberEventId(roomId, kind, subject, createdAt));
    if (kind === 'left' && alreadyGone(subject, createdAt)) return true;
    if (seenMessageIds.has(seenKey(mySignerId, id)) || recentMemberNotices.some((n) => isDuplicateMemberNotice(n, kind, subject, createdAt))) return true;
    const payload: ChatPayload = { type: 'member-event', id, kind, ...extra, alias: aliasWire(alias), nick: nickname || undefined, ttl, createdAt };
    try {
      const { signed } = await sendContent(payload, createdAt);
      seenMessageIds.add(seenKey(mySignerId, id));
      if (!applyMemberEvent(id, JSON.parse(signed), mySignerId, signed)) return true;
      followIncoming(true);
      if (!ttl) void storeLocalSigned(`member-event:${id}`, signed, createdAt).catch(() => {});
      return true;
    } catch {
      return false;
    }
  }

  let joinAnnounced = false;
  let joinAfterAbsence = false;
  let returnAnnounced = false;
  $: if (verified && !joinAnnounced && (roomConfig.mode !== 'live' || fsSession)) {
    joinAnnounced = true;
    void announceJoin();
  }

  const myNotices = () => messages.flatMap((m) => (m.notice ? [m.notice] : []));

  // The history shared after joining may be the first to say that the others saw this member leave since the last visit.
  function announceReturn() {
    if (!joinAnnounced || returnAnnounced || !announcedGone(myNotices(), mySignerId)) return;
    returnAnnounced = true;
    joinAnnounced = false;
  }

  async function announceJoin() {
    const key = 'encrypt:joined:' + roomId;
    try {
      if (shouldSuppressJoin(Number(localStorage.getItem(key) || 0))) return;
    } catch {}
    const afterAbsence = joinAfterAbsence;
    joinAfterAbsence = false;
    if (!afterAbsence && stillAnnounced(myNotices(), mySignerId)) return;
    if (await sendMemberEvent('joined')) {
      try { if (mayStore()) localStorage.setItem(key, String(Date.now())); } catch {}
    } else {
      setTimeout(() => { joinAnnounced = false; }, 3000);
    }
  }

  function addSystemMessage(text: string, ttl: number, initials = '→', color = 'var(--accent)') {
    messages = keepRows([...messages, { id: genId(), text, sender: '', initials, color, mine: false, time: Date.now(), ttl, remaining: ttl }]);
    followIncoming(false);
  }

  const connectionClients = new ConnectionClients();

  // The name a remembered label was shown as, so that names trusted in earlier visits are protected too.
  function labelName(label: string): string {
    if (label.startsWith('nick:')) return label.slice(5);
    const alias = parseAlias(label.split('-').map(Number));
    return alias ? aliasName(dict, alias) : label;
  }

  function noteMember(pk: string, who: { key: string; name: string; initials: string; color: string; alias?: Alias; nick?: string }): boolean {
    const known = [...members.values()].filter((m) => m.trusted);
    const self = mySignerId ? [{ pk: mySignerId, key: myLabelKey(), name: identity.name }] : [];
    return recordMember(pk, who, noteLabel(trustTable, { pk, key: who.key, name: who.name }, [...known, ...self], labelName, storeTrust));
  }

  function recordMember(pk: string, who: { key: string; name: string; initials: string; color: string; alias?: Alias; nick?: string }, trusted: boolean): boolean {
    const member = members.get(pk);
    if (member) {
      const renamed = member.key !== who.key || member.name !== who.name || member.color !== who.color;
      if (member.trusted !== trusted || renamed) {
        Object.assign(member, { trusted, ...(member.key !== who.key ? { renamedAt: Date.now() } : {}), key: who.key, name: who.name, initials: who.initials, color: who.color, alias: who.alias });
        memberList = Array.from(members.values(), (member) => ({ ...member }));
        // The banner shows this object, and only an assignment makes it show the new name.
        if (safetyPrompt?.pk === pk) safetyPrompt = member;
      }
    } else {
      const fresh: Member = { pk, key: who.key, name: who.name, initials: who.initials, color: who.color, alias: who.alias, trusted, safety: '', code: '' };
      members.set(pk, fresh);
      memberList = Array.from(members.values(), (member) => ({ ...member }));
      void Promise.all([mySignerId ? safetyNumber(mySignerId, pk) : Promise.resolve(''), keyCode(pk)]).then(([safety, code]) => {
        fresh.safety = safety;
        fresh.code = code;
        memberList = Array.from(members.values(), (member) => ({ ...member }));
        maybeOfferSafetyCompare(fresh);
      });
    }
    return trusted;
  }

  // A name used by a key that is not trusted for it never stands alone.
  function shownName(pk: string, name: string, _members: Member[]): string {
    const member = members.get(pk);
    return member?.trusted ? member.name : `${member?.name ?? name} (${t(dict, 'chat.keyNew')})`;
  }

  function noticeFlagged(notice: MemberNotice, _members: Member[]): boolean {
    return notice.who !== mySignerId && !trustTable[notice.key]?.includes(notice.who);
  }

  function reactionsOf(target: string, _tick: number, list: Member[]) {
    return reactionBook.summary(target, mySignerId, t(dict, 'chat.you'), (pk, name) => shownName(pk, name, list));
  }

  function maybeOfferSafetyCompare(member: Member) {
    if (!verified || !member.safety || member.trusted) return;
    if (safetyPromptSeen.has(member.pk) || safetyPrompt) return;
    safetyPromptSeen.add(member.pk);
    safetyPrompt = member;
  }

  function offerPendingSafetyCompares() {
    for (const member of members.values()) maybeOfferSafetyCompare(member);
  }

  function dismissSafetyPrompt() {
    safetyPrompt = null;
    offerPendingSafetyCompares();
  }

  function startNameEdit() {
    nickInput = nickname || '';
    previewAlias = alias;
    nickError = '';
    nameEditing = true;
    void settled().then(() => { nameInputEl?.focus(); nameInputEl?.select(); });
  }

  function cancelNameEdit() {
    nameEditing = false;
    nickError = '';
  }

  async function saveName() {
    previewAlias = alias;
    await applyProfile();
    if (!nickError) nameEditing = false;
  }

  async function quickReroll() {
    nickInput = nickname || '';
    previewAlias = { ...alias, h: newAlias().h };
    nickError = '';
    await applyProfile();
  }

  function toggleProfile() {
    if (profileOpen) {
      profileOpen = false;
      return;
    }
    nickInput = nickname || '';
    previewAlias = alias;
    nickError = '';
    profileOpen = true;
    membersOpen = false;
    burnConfirmMsg = null;
    headerMenuOpen = false;
    nameEditing = false;
  }

  function closeHeaderMenu() {
    headerMenuOpen = false;
  }

  function closeProfileOnOutside(event: PointerEvent) {
    if (!profileOpen || !profileEl || profileEl.contains(event.target as Node)) return;
    profileOpen = false;
  }

  function closeHeaderMenuOnOutside(event: PointerEvent) {
    const target = event.target as Element | null;
    if (!headerMenuOpen || target?.closest?.('[data-chat-menu], .k-popover')) return;
    headerMenuOpen = false;
  }

  function closeProfileOnEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !profileOpen) return;
    profileOpen = false;
    profileEl?.querySelector<HTMLElement>('button')?.focus();
  }

  function closeMembersOnEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !membersOpen || appMode) return;
    membersOpen = false;
    nameEditing = false;
    membersBtnEl?.focus();
  }

  function openInvite() {
    closeHeaderMenu();
    if (!appMode) document.getElementById('chat-room-menu-trigger')?.focus({ preventScroll: true });
    inviteOpen = true;
  }

  function closeHeaderMenuOnEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !headerMenuOpen) return;
    headerMenuOpen = false;
    document.getElementById('chat-room-menu-trigger')?.focus();
  }

  async function rerollName() {
    nickInput = '';
    previewAlias = newAlias();
    await applyProfile();
  }

  async function applyProfile() {
    const next = nickInput.trim();
    if (next && !NICKNAME_RE.test(next)) {
      nickError = t(dict, 'chat.nicknameInvalid');
      return;
    }
    nickError = '';
    const avatarChanged = aliasKey(previewAlias) !== aliasKey(alias);
    if ((next || null) === nickname && !avatarChanged) return;
    const prev = myLabelKey();
    const from = sentLabel();
    const oldName = identity.name;
    alias = previewAlias;
    nickname = next || null;
    if (mayStore()) saveLabel(trustRoom, { alias, nick: nickname });
    identity = { name: nickname || aliasName(dict, alias), color: aliasColor(alias) };
    if (mySignerId) {
      const mine = myLabelKey();
      if (!trustTable[mine]?.includes(mySignerId)) {
        bindLabel(trustTable, mine, mySignerId);
        storeTrust(trustTable);
      }
      const who = { key: mine, name: identity.name, initials: getInitials(identity.name), color: identity.color, alias, nick: nickname || undefined };
      noteMember(mySignerId, who);
    }
    if (!verified) return;
    await sendEncryptedControl({ type: 'rename', alias: aliasWire(alias), nick: nickname || undefined, prev });
    if (identity.name !== oldName && !(threadEmpty && serverPresence <= 1)) void sendMemberEvent('renamed', { from, to: sentLabel() });
  }

  // The clock advances once a minute, so a time ahead of it is judged against the current one.
  function fileGone(msg: Message): boolean {
    return Boolean(msg.fileError) || !Number.isFinite(msg.time) || msg.time > Date.now() + CLOCK_SKEW_MS || clock - msg.time > FILE_LIFETIME_MS;
  }

  function fileTimeLeft(msg: Message): string {
    const left = Math.max(0, FILE_LIFETIME_MS - (clock - msg.time));
    const hours = Math.floor(left / 3_600_000);
    if (hours >= 1) return t(dict, 'chat.fileExpiresInHours').replace('{n}', String(hours));
    return t(dict, 'chat.fileExpiresInMinutes').replace('{n}', String(Math.max(1, Math.ceil(left / 60_000))));
  }

  function formatCallDuration(ms: number): string {
    const total = Math.max(0, Math.round(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
    const seconds = String(total % 60).padStart(2, '0');
    return hours ? `${hours}:${minutes}:${seconds}` : `${Number(minutes)}:${seconds}`;
  }

  function noteCallParticipant(id: string, name: string, started: boolean) {
    if (!callStartedAt) {
      callStartedAt = Date.now();
      callStartKnown = started;
      if (started) addSystemMessage(t(dict, 'chat.callStartedBy').replace('{name}', name), 0);
    }
    callParticipants.add(id);
  }

  function dropCallParticipant(id: string) {
    if (!callParticipants.delete(id) || callParticipants.size || !callStartedAt) return;
    const text = callStartKnown
      ? t(dict, 'chat.callEndedAfter').replace('{duration}', formatCallDuration(Date.now() - callStartedAt))
      : t(dict, 'chat.callEnded');
    callStartedAt = 0;
    callStartKnown = false;
    addSystemMessage(text, 0, '←');
  }

  function trustKey(pk: string) {
    const member = members.get(pk);
    if (!member || !labelSettled(member)) return;
    bindLabel(trustTable, member.key, pk);
    storeTrust(trustTable);
    member.trusted = true;
    memberList = Array.from(members.values(), (member) => ({ ...member }));
    messages = messages.map((msg) => msg.pk === pk ? { ...msg, keyWarning: false } : msg);
    if (safetyPrompt?.pk === pk) dismissSafetyPrompt();
  }

  function exportHistory() {
    if (!shouldKeepParticipantHistory()) return;
    const doc = buildChatHistoryExport(roomId, messages);
    if (!doc.messages.length) {
      fileError = t(dict, 'chat.exportEmpty');
      return;
    }
    fileError = '';
    const blob = new Blob([chatHistoryExportJson(doc)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = chatHistoryFileName(roomId);
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    if (exportFlashTimer) clearTimeout(exportFlashTimer);
    exportFlash = true;
    exportFlashTimer = setTimeout(() => { exportFlash = false; exportFlashTimer = null; }, 1500);
  }

  function addOnlineUser(user: { key: string; name: string; color: string; alias?: Alias; initials: string }) {
    if (!onlineUsers.find(u => u.key === user.key)) {
      onlineUsers = [...onlineUsers, user];
    }
  }

  function tick() {
    const now = Date.now();
    if (now - clock >= 60_000) clock = now;
    if (scheduledDrafts.length && now - scheduleClock >= 1_000) scheduleClock = now;
    let changed = false;
    const alive: Message[] = [];
    for (const msg of messages) {
      if (!msg.ttl || msg.ttl <= 0 || (msg.file && (msg.pending || msg.failed))) { alive.push(msg); continue; }
      const elapsed = (now - msg.time) / 1000;
      const rem = Number.isFinite(elapsed) ? Math.max(0, msg.ttl - elapsed) : 0;
      if (rem <= 0) { changed = true; clearOnceTimer(msg.id); releasePreview(msg.id); reactionBook.forget(msg.id); continue; }
      if (rem !== msg.remaining) { msg.remaining = rem; changed = true; }
      alive.push(msg);
    }
    if (changed) messages = alive;
  }

  $: localHasCamera = Boolean(localStream?.getVideoTracks().length);
  $: localPreviewTrack = screenSharing && screenTrack
    ? screenTrack
    : (!cameraOff ? localStream?.getVideoTracks()[0] ?? null : null);
  $: localDisplayStream = localPreviewTrack ? new MediaStream([localPreviewTrack]) : null;
  $: localHasVisibleVideo = Boolean(localPreviewTrack);
  $: callHasVideo = localHasVisibleVideo || callPeers.some((peer) => Boolean(peer.stream?.getVideoTracks().length) && (peer.screenSharing || !peer.cameraOff));
  $: callHasScreenSharing = screenSharing || callPeers.some((peer) => peer.screenSharing);
  $: if (callChatVisible) callChatSeen = messages.length;
  $: callChatUnread = callActive && !callChatVisible && messages.length > callChatSeen;
  $: callFullscreenMedia = getCallFullscreenMedia(callFullscreenTarget);
  $: if (callFullscreenTarget && !callFullscreenMedia) closeCallFullscreen(false);
  $: if (callActive && !callMediaSessionHandlersActive) {
    setCallMediaSessionHandlers(true);
    callMediaSessionHandlersActive = true;
  } else if (!callActive && callMediaSessionHandlersActive) {
    setCallMediaSessionHandlers(false);
    callMediaSessionHandlersActive = false;
  }

  onMount(() => {
    screenShareSupported = Boolean(navigator.mediaDevices?.getDisplayMedia);
    pipSupported = 'documentPictureInPicture' in window || Boolean(document.pictureInPictureEnabled);
    baseTitle = document.title;
    notifySupported = 'Notification' in window;
    notifyOn = notifySupported && Notification.permission === 'granted' && loadNotifyPref(localStorage, roomId);
    callDebugEnabled = getCallDebugEnabledFromStorage();
    callDebug('debug enabled', {
      userAgent: navigator.userAgent,
    });
    blurred = document.hidden || !document.hasFocus();
    stopWatchingForgotten = watchRoomForgotten('chat', roomId, forgottenElsewhere, savedElsewhere);
    stopWatchingWipe = watchDeviceWipe(dropRoom);
    void initChat();
    tickInterval = setInterval(tick, 200);
    document.addEventListener('visibilitychange', handleVisibility);
    document.addEventListener('fullscreenchange', handleNativeFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleNativeFullscreenChange);
    window.addEventListener('keydown', handleCallFullscreenKeydown);
    window.addEventListener('blur', handleVisibility);
    window.addEventListener('focus', handleVisibility);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('online', onNetChange);
    window.addEventListener('offline', onNetChange);
    netOffline = !navigator.onLine;
    window.visualViewport?.addEventListener('resize', onViewportResize);
  });

  let stopWatchingWipe: (() => void) | undefined;
  let stopWatchingForgotten: (() => void) | undefined;

  // Another tab wiped the device: this page forgets the room before it reloads.
  function dropRoom(stage: WipeStage) {
    dropped = true;
    destroyed = true;
    window.removeEventListener('beforeunload', chatBeforeUnload);
    // The reload would open the room this address names. In the app, the shell changes the address.
    if (!appMode) history.replaceState(null, '', '/chat');
    clearTimeout(outboxPersistTimer);
    outboxPersistTimer = undefined;
    for (const timer of scheduleTimers.values()) clearTimeout(timer);
    scheduleTimers.clear();
    cleanupCall();
    ws?.close();
    ws = null;
    dropForwardSecrecy();
    cryptoKey = null;
    pendingSecret = null;
    roomIdentity = null;
    accessToken = '';
    localHistoryKey = '';
    passwordInput = '';
    sharePassword = '';
    acceptedPassword = '';
    connected = false;
    verified = false;
    verifying = false;
    needsPassword = false;
    checkingRoom = true;
    outbox = [];
    inflight.clear();
    failedPayloads.clear();
    scheduledDrafts = [];
    inputText = '';
    nickInput = '';
    lightbox = null;
    for (const abort of previewAborts.values()) abort.abort();
    for (const id of [...heldPreviews.keys()]) releasePreview(id);
    messages = [];
    heldNotices.clear();
    heldPass = undefined;
    heldHistory = heldBurns = null;
    reactionLog.length = 0;
    burnLog = [];
    trustTable = {};
    verifiedPks = new Set();
    members.clear();
    memberList = [];
    onlineUsers = [];
    wipeRoomStorage(stage === 'running' ? localStorage : null, sessionStorage);
  }

  onDestroy(() => {
    stopWatchingWipe?.();
    stopWatchingForgotten?.();
    destroyed = true;
    closeCallPip();
    setupCallMediaSession(false);
    clearTimeout(callErrorTimer);
    clearTimeout(typingSweep);
    for (const timer of slowTimers) clearTimeout(timer);
    slowTimers.clear();
    for (const timer of leaveTimers.values()) clearTimeout(timer);
    leaveTimers.clear();
    for (const timer of doubtTimers) clearTimeout(timer);
    doubtTimers.clear();
    if (ackWatch) clearInterval(ackWatch);
    if (outboxPersistTimer && cryptoKey && channelId && typeof sessionStorage !== 'undefined') {
      clearTimeout(outboxPersistTimer);
      if (!isWipeInProgress() && !wipedSince(outboxPersistEpoch)) writeOutbox(channelId, cryptoKey, outboxPersistEpoch);
    }
    for (const abort of previewAborts.values()) abort.abort();
    previewAborts.clear();
    clearTimeout(previewTimer);
    answers.drop();
    for (const id of [...heldPreviews.keys()]) releasePreview(id);
    liveSync.clear();
    uploadMeter.dispose();
    if (typeof document !== 'undefined') clearUnread();
    if (callActive) void sendCallSignal({ action: 'leave' });
    cleanupCall();
    dropForwardSecrecy();
    setCallMediaSessionHandlers(false);
    ws?.close();
    clearInterval(tickInterval);
    if (heartbeatInterval) clearInterval(heartbeatInterval);
    if (exportFlashTimer) clearTimeout(exportFlashTimer);
    for (const timer of onceClearTimers.values()) clearTimeout(timer);
    onceClearTimers.clear();
    for (const timer of scheduleTimers.values()) clearTimeout(timer);
    scheduleTimers.clear();
    clearVerificationTimeout();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibility);
      document.removeEventListener('fullscreenchange', handleNativeFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleNativeFullscreenChange);
      window.removeEventListener('keydown', handleCallFullscreenKeydown);
      window.removeEventListener('blur', handleVisibility);
      window.removeEventListener('focus', handleVisibility);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('online', onNetChange);
      window.removeEventListener('offline', onNetChange);
      window.visualViewport?.removeEventListener('resize', onViewportResize);
      window.removeEventListener('beforeunload', chatBeforeUnload);
    }
  });

  function chatBeforeUnload(e: BeforeUnloadEvent) {
    e.preventDefault();
    e.returnValue = '';
  }

  $: if (typeof window !== 'undefined') {
    if (!dropped && (verified || uploading)) window.addEventListener('beforeunload', chatBeforeUnload);
    else window.removeEventListener('beforeunload', chatBeforeUnload);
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

{#snippet identityCard()}
  <section class="chat-me" aria-label={t(dict, 'chat.yourProfile')}>
    <div class="chat-me__row">
      <span class="chat-avatar chat-me__avatar" use:hop={aliasKey(alias)} style="background: {aliasGradient(alias, identity.name)}" aria-hidden="true"></span>
      <div class="chat-me__text">
        <p class="chat-me__label">{t(dict, 'chat.youAppearAs')}</p>
        <p class="chat-me__name"><Reel text={identity.name} /></p>
        {#if myKeyCode}<p class="chat-me__code" title={t(dict, 'chat.safetyNumberHint')}>{t(dict, 'chat.keyCode')} <span>{myKeyCode}</span></p>{/if}
      </div>
    </div>
    {#if nameEditing}
      <form class="chat-me__form" on:submit|preventDefault={saveName}>
        {#if !appMode}<label class="label" for="chat-me-input">{t(dict, 'chat.yourName')}</label>{/if}
        <input id="chat-me-input" class={appMode ? 'app-dialog-input chat-me__input' : 'input chat-me__input'} bind:this={nameInputEl} bind:value={nickInput} maxlength="24" placeholder={aliasName(dict, alias)} aria-label={appMode ? t(dict, 'chat.yourName') : undefined} autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" aria-invalid={nickError ? 'true' : undefined} aria-describedby="chat-me-hint" on:keydown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); cancelNameEdit(); } }} />
        {#if !appMode}
          <p id="chat-me-hint" class={nickError ? 'field-error' : 'hint'} role={nickError ? 'alert' : undefined}>{nickError || t(dict, 'chat.nicknameHint')}</p>
        {/if}
        <div class="chat-me__actions">
          <button type="submit" class={appMode ? 'app-sheet-btn' : 'btn btn-sm'}>{t(dict, 'chat.nicknameSave')}</button>
          <button type="button" class={appMode ? 'app-sheet-btn app-sheet-btn--tonal' : 'btn-secondary btn-sm'} on:click={cancelNameEdit}>{t(dict, 'chat.cancel')}</button>
        </div>
        {#if appMode}
          <p id="chat-me-hint" class="chat-me__hint" class:chat-me__hint--error={Boolean(nickError)} role={nickError ? 'alert' : undefined}>{nickError || t(dict, 'chat.nicknameHint')}</p>
        {/if}
      </form>
    {:else}
      <div class="chat-me__actions">
        <button type="button" class={appMode ? 'app-sheet-btn app-sheet-btn--tonal' : 'btn-secondary btn-sm'} on:click={startNameEdit}>
          <Icon name="pencil" />
          {t(dict, 'chat.changeName')}
        </button>
        <button type="button" class={appMode ? 'app-sheet-btn app-sheet-btn--tonal' : 'btn-secondary btn-sm'} on:click={quickReroll}>
          <Icon name="dices" />
          {t(dict, 'chat.rerollAvatar')}
        </button>
      </div>
    {/if}
  </section>
{/snippet}

<svelte:window on:paste={handlePaste} on:pointerdown|capture={(e) => { closeCallSettingsOnOutside(e); closeProfileOnOutside(e); closeHeaderMenuOnOutside(e); closeMenusOnOutside(e); onEmojiOutside(e); }} on:keydown={(e) => { closeCallSettingsOnEscape(e); closeProfileOnEscape(e); closeHeaderMenuOnEscape(e); closeMembersOnEscape(e); }} />

<div class="chat-container" class:chat-away={blurWhenAway && blurred} inert={Boolean(lightbox)}>
  {#if unsupportedBrowser}
    <div class="chat-center">
      <div class="space-y-4 max-w-xs w-full text-center">
        {#if appMode}<span class="app-state-glyph" aria-hidden="true"><Icon name="search" size={20} /></span>{/if}
        <p class="status status--error" role="alert">{t(dict, 'chat.unsupportedBrowser')}</p>
      </div>
    </div>

  {:else if configChanged}
    <div class="chat-center">
      <div class="space-y-4 max-w-xs w-full text-center">
        {#if appMode}<span class="app-state-glyph" aria-hidden="true"><Icon name="search" size={20} /></span>{/if}
        <p class="status status--error" role="alert">{t(dict, 'chat.configChanged')}</p>
        <p class="hint">{t(dict, 'chat.configChangedDetail')}</p>
        {#if appMode}
          <button type="button" class="btn-secondary btn-block" on:click={() => onExitApp?.()}>{t(dict, 'common.back')}</button>
        {:else}
          <a class="btn-secondary btn-block" href={`${getLocalePrefix()}/chat`}>{t(dict, 'chat.newChat')}</a>
        {/if}
      </div>
    </div>

  {:else if roomFull || lockedOut}
    <div class="chat-center">
      <div class="space-y-4 max-w-xs w-full text-center">
        {#if appMode}<span class="app-state-glyph" aria-hidden="true"><Icon name={lockedOut ? 'lock' : 'users'} size={20} /></span>{/if}
        <p class="status {lockedOut ? 'status--warn' : 'status--error'}" role="alert">{t(dict, lockedOut ? 'common.roomLock.outTitle' : 'chat.roomFull')}</p>
        <p class="hint">{t(dict, lockedOut ? 'common.roomLock.outDetail' : 'chat.roomFullDetail')}</p>
        <button type="button" class="btn btn-block" on:click={retryRoom}>{t(dict, 'chat.roomFullRetry')}</button>
        {#if appMode}
          <button type="button" class="btn-secondary btn-block" on:click={() => onExitApp?.()}>{t(dict, 'common.back')}</button>
        {/if}
      </div>
    </div>

  {:else if roomMissing}
    <div class="chat-center">
      <div class="space-y-4 max-w-xs w-full text-center">
        {#if appMode}<span class="app-state-glyph" aria-hidden="true"><Icon name="search" size={20} /></span>{/if}
        <h2 class="text-base font-bold text-text">{t(dict, 'chat.roomMissing')}</h2>
        <p class="hint">{t(dict, 'chat.roomMissingDetail')}</p>
        {#if appMode}
          <button type="button" class="btn btn-block" on:click={() => onExitApp?.()}>{t(dict, 'common.back')}</button>
        {:else}
          <a class="btn btn-block" href={`${getLocalePrefix()}/chat?room=${encodeURIComponent(roomId)}`}>{t(dict, 'chat.roomMissingCreate')}</a>
        {/if}
        <button type="button" class="btn-secondary btn-block" on:click={retryPasswordEntry}>{t(dict, 'chat.tryAgain')}</button>
      </div>
    </div>

  {:else if checkingRoom}
    {#if appMode}
      {@render chatSkeleton(t(dict, 'chat.opening'))}
    {:else}
    <div class="chat-center">
      <p class="status status--busy" role="status">{t(dict, 'common.working')}</p>
    </div>
    {/if}

  {:else if needsPassword}
    <div class="chat-center">
      <div class="stack max-w-xs w-full">
        <div class="text-center space-y-2">
          {#if appMode}<span class="app-state-glyph" aria-hidden="true"><Icon name="lock-keyhole" size={20} /></span>{/if}
          <h2 class="text-base font-bold text-text">{t(dict, 'chat.roomRequiresPassword')}</h2>
          <p id="chat-password-hint" class="hint">{t(dict, 'chat.roomPasswordHint')}</p>
        </div>
        <form class="stack" novalidate on:submit|preventDefault={submitPassword}>
          {#if appMode && onSavedPassword && savedPasswordReady}
            <button type="button" class="btn btn-block" on:click={() => void usePasskeyPassword(true)}>{t(dict, 'rooms.unlock')}</button>
          {/if}
          <div class="field">
            <label class="label" class:sr-only={appMode} for="chat-password">{t(dict, 'chat.password')}</label>
            <input
              id="chat-password"
              type="password"
              class="input w-full"
              aria-invalid={passwordError ? 'true' : undefined}
              aria-describedby={passwordError ? 'chat-password-error chat-password-hint' : 'chat-password-hint'}
              placeholder={t(dict, 'chat.roomPasswordPlaceholder')}
              bind:value={passwordInput}
              autocomplete="off"
              data-lpignore="true"
              data-1p-ignore
              data-bwignore="true"
            />
            {#if passwordError}
              <p id="chat-password-error" class="field-error" role="alert">{passwordError}</p>
            {/if}
          </div>
          <button type="submit" class={appMode && onSavedPassword && savedPasswordReady ? 'btn-secondary btn-block' : 'btn btn-block'}>{t(dict, 'chat.enterRoom')}</button>
        </form>
      </div>
    </div>

  {:else if verifying && !everVerified}
    {#if appMode}
      {@render chatSkeleton(serverPresence > 1 ? t(dict, 'chat.verifyingPassword') : t(dict, 'chat.verifyingAlone'))}
    {:else}
    <div class="chat-center">
      <p class="status status--busy max-w-xs" role="status">{serverPresence > 1 ? t(dict, 'chat.verifyingPassword') : t(dict, 'chat.verifyingAlone')}</p>
    </div>
    {/if}

  {:else}
    {#if !appMode}
    <div class="chat-header">
      <div class="flex items-center gap-2">
        <span class="chat-status" class:chat-status--connected={connected}></span>
        <div class="flex items-center -space-x-1.5">
          <div class="chat-profile" bind:this={profileEl}>
            <button type="button" class="btn-ghost btn-sm chat-me-pill" title={t(dict, 'chat.editProfile')} aria-expanded={profileOpen} aria-controls="chat-profile-pop" on:click={toggleProfile}>
              <span class="chat-avatar chat-avatar--sm" style="background: {aliasGradient(alias, identity.name)}" aria-hidden="true"></span>
              <span class="chat-me-pill__name">{identity.name}</span>
              <Icon name="pencil" />
            </button>
            {#if profileOpen}
              <div id="chat-profile-pop" class="chat-profile__pop popover">
                {@render identityCard()}
              </div>
            {/if}
          </div>
          {#each onlineUsers as user}
            <div class="chat-avatar chat-avatar--sm" style="background: {gradientFor(user.alias, user.name)}" title={user.name} role="img" aria-label={user.name}></div>
          {/each}
        </div>
      </div>
      <div class="chat-header__actions flex flex-wrap items-center justify-end gap-1.5">
        <span class="sr-only" aria-live="polite">{connected ? t(dict, 'chat.connected') : cryptoKey ? t(dict, 'chat.connecting') : t(dict, 'common.working')}</span>
        <div class="chat-room-chips" role="group" aria-label={getRoomModeLabel()}>
          <span class="badge" title={t(dict, 'chat.chip.online').replace('{n}', String(serverPresence))}>{t(dict, 'chat.chip.online').replace('{n}', String(Math.max(0, serverPresence)))}</span>
          {#if roomLocked}<span class="badge badge--accent" title={t(dict, 'common.roomLock.on')}><LockIcon locked /><span class="chat-lock-label">{t(dict, 'common.roomLock.badge')}</span></span>{/if}
        </div>
        <button type="button" class="btn-ghost btn-sm btn-icon" title={t(dict, 'chat.callStart')} aria-label={t(dict, 'chat.callStart')} on:click={() => { closeHeaderMenu(); startCall(); }} disabled={!connected || !verified || callJoining || callActive}>
          {#if callJoining}
            <Icon name="loader-circle" class="animate-spin" />
          {:else}
            <Icon name="phone" />
          {/if}
        </button>
        <button type="button" class="btn-ghost btn-sm btn-icon" title={t(dict, 'chat.members')} aria-label={t(dict, 'chat.members')} aria-expanded={membersOpen} aria-controls="chat-members" bind:this={membersBtnEl} on:click={() => { membersOpen = !membersOpen; burnConfirmMsg = null; headerMenuOpen = false; }}>
          <Icon name="key" />
        </button>
        <div class="chat-header-menu relative" data-chat-menu>
          <button
            id="chat-room-menu-trigger"
            bind:this={roomMenuTriggerEl}
            type="button"
            class="btn-ghost btn-sm btn-icon"
            title={t(dict, 'chat.roomMenu')}
            aria-label={t(dict, 'chat.roomMenu')}
            aria-haspopup="menu"
            aria-expanded={headerMenuOpen}
            aria-controls="chat-room-menu"
            on:click={() => { headerMenuOpen = !headerMenuOpen; membersOpen = false; burnConfirmMsg = null; profileOpen = false; }}
          >
            <Icon name="ellipsis-vertical" />
          </button>
          <div id="chat-room-menu" class="menu menu--end chat-header-menu__panel" class:menu--open={headerMenuOpen} role="menu" tabindex="-1" aria-label={t(dict, 'chat.roomMenu')} bind:this={roomMenuEl} use:menu={{ open: headerMenuOpen, onclose: closeHeaderMenu, trigger: roomMenuTriggerEl, autofocus: false }}>
            <button type="button" class="menu__item" role="menuitem" on:click={openInvite}>
              <Icon name="share-2" />
              {t(dict, 'chat.invite')}
            </button>
            <button type="button" class="menu__item" role="menuitem" on:click={() => { closeHeaderMenu(); copyShareLink(); }}>
              <Icon name="link" />
              {shareCopiedLink ? t(dict, 'common.copied') : t(dict, 'chat.inviteCard.copyInvite')}
            </button>
            <div role="none" on:click={closeHeaderMenu}>
              <SaveRoomButton {dict} kind="chat" {roomId} mode={roomConfig.mode} password={passwordInput} ready={verified} variant="menu" away={blurWhenAway && blurred} onforget={stopKeepingRecords} onsaved={keepRecordsAgain} />
            </div>
            <button type="button" class="menu__item" role="menuitemcheckbox" aria-checked={roomLocked} title={t(dict, roomLocked ? 'common.roomLock.unlockHint' : 'common.roomLock.lockHint')} disabled={!connected || !verified} on:click={() => { toggleRoomLock(); closeHeaderMenu(); }}>
              <LockIcon locked={roomLocked} />
              {t(dict, 'common.roomLock.lock')}
              {#if roomLocked}<Icon name="check" class="ml-auto text-accent" />{/if}
            </button>
          <button type="button" class="menu__item" role="menuitemcheckbox" aria-checked={blurWhenAway} on:click={() => { setBlurWhenAway(!blurWhenAway); closeHeaderMenu(); }}>
              <Icon name="eye" />
              {t(dict, 'chat.blurWhenAway')}
              {#if blurWhenAway}<Icon name="check" class="ml-auto text-accent" />{/if}
            </button>
            {#if notifySupported}
              <button type="button" class="menu__item" role="menuitemcheckbox" aria-checked={notifyOn} on:click={() => { void toggleNotifications(); closeHeaderMenu(); }}>
                <Icon name="bell" />
                {t(dict, 'chat.notifications')}
                {#if notifyOn}<Icon name="check" class="ml-auto text-accent" />{/if}
              </button>
            {/if}
            {#if shouldKeepParticipantHistory()}
              <button type="button" class="menu__item" role="menuitem" on:click={() => { closeHeaderMenu(); exportHistory(); }} disabled={!verified}>
                <Icon name="download" />
                {exportFlash ? t(dict, 'chat.exportDownloaded') : t(dict, 'chat.exportHistory')}
              </button>
            {/if}
          </div>
        </div>
      </div>
    </div>
    {/if}

    {#if appMode}
      <Popover class="w-72!" opened={headerMenuOpen} inert={!headerMenuOpen} target="#chat-room-menu-trigger" angle onBackdropClick={closeHeaderMenu} id="chat-room-menu" role="dialog" aria-modal="true" aria-label={t(dict, 'chat.roomMenu')} onkeydown={(e) => trapOverlayTab(e, e.currentTarget as HTMLElement)}>
        <MenuList>
          <MenuListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button' }} title={t(dict, 'chat.invite')} onClick={openInvite}>
            {#snippet media()}
              <Icon name="share-2" size={20} />
            {/snippet}
          </MenuListItem>
          {#if onShareApp}
            <MenuListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button' }} title={t(dict, 'common.shareLink')} onClick={() => { closeHeaderMenu(); if (roomLocked) openInvite(); else onShareApp(); }}>
              {#snippet media()}
                <Icon name="share-2" size={20} />
              {/snippet}
            </MenuListItem>
          {/if}
          <MenuListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button' }} title={shareCopiedLink ? t(dict, 'common.copied') : t(dict, 'chat.inviteCard.copyInvite')} onClick={() => { closeHeaderMenu(); copyShareLink(); }}>
            {#snippet media()}
              <Icon name="link" size={20} />
            {/snippet}
          </MenuListItem>
          <SaveRoomButton {dict} kind="chat" {roomId} mode={roomConfig.mode} password={passwordInput} ready={verified} variant="konsta" away={blurWhenAway && blurred} onopen={closeHeaderMenu} onforget={stopKeepingRecords} onsaved={keepRecordsAgain} />
          <MenuListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button', role: 'switch', 'aria-checked': roomLocked, disabled: !connected || !verified }} title={t(dict, 'common.roomLock.lock')} onClick={() => { toggleRoomLock(); closeHeaderMenu(); }}>
            {#snippet media()}
              <LockIcon locked={roomLocked} size={20} />
            {/snippet}
            {#snippet after()}{#if roomLocked}
              <Icon name="check" size={20} />
            {/if}{/snippet}
          </MenuListItem>
          <MenuListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button', role: 'switch', 'aria-checked': blurWhenAway }} title={t(dict, 'chat.blurWhenAway')} onClick={() => { setBlurWhenAway(!blurWhenAway); closeHeaderMenu(); }}>
            {#snippet media()}
              <Icon name="eye" size={20} />
            {/snippet}
            {#snippet after()}{#if blurWhenAway}
              <Icon name="check" size={20} />
            {/if}{/snippet}
          </MenuListItem>
          {#if notifySupported}
            <MenuListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button', role: 'switch', 'aria-checked': notifyOn }} title={t(dict, 'chat.notifications')} onClick={() => { void toggleNotifications(); closeHeaderMenu(); }}>
              {#snippet media()}
                <Icon name="bell" size={20} />
              {/snippet}
              {#snippet after()}{#if notifyOn}
                <Icon name="check" size={20} />
              {/if}{/snippet}
            </MenuListItem>
          {/if}
          {#if shouldKeepParticipantHistory()}
            <MenuListItem link chevron={false} linkComponent="button" linkProps={{ type: 'button', disabled: !verified }} title={exportFlash ? t(dict, 'chat.exportDownloaded') : t(dict, 'chat.exportHistory')} onClick={() => { closeHeaderMenu(); exportHistory(); }}>
              {#snippet media()}
                <Icon name="download" size={20} />
              {/snippet}
            </MenuListItem>
          {/if}
        </MenuList>
      </Popover>
    {/if}

    {#if appMode}
      <Sheet opened={actionMenuFor !== null} inert={actionMenuFor === null} onBackdropClick={() => { actionMenuFor = null; }} class="app-sheet chat-msg-sheet pb-[env(safe-area-inset-bottom)]" role="dialog" aria-modal="true" aria-label={t(dict, 'chat.messageActions')} onkeydown={(e) => trapOverlayTab(e, e.currentTarget as HTMLElement)}>
        <div class="app-sheet__handle"></div>
        {#if sheetMsg}
          {@const picked = myReactions(sheetMsg.id, reactionTick)}
          <div class="chat-react-row" role="group" aria-label={t(dict, 'chat.messageActions')}>
            {#each REACTION_EMOJI as emoji}
              <button
                type="button"
                class="chat-react-btn"
                class:chat-react-btn--on={picked.includes(emoji)}
                aria-pressed={picked.includes(emoji)}
                aria-label={t(dict, 'chat.reactWith').replace('{emoji}', emoji)}
                on:click={() => { if (sheetMsg) void toggleReaction(sheetMsg, emoji); actionMenuFor = null; }}
              >{emoji}</button>
            {/each}
            <button
              type="button"
              class="chat-react-btn chat-react-btn--more"
              aria-label={t(dict, 'chat.reactMore')}
              on:click={() => { const target = sheetMsg; actionMenuFor = null; if (target) openEmoji({ kind: 'react', msg: target }); }}
            ><Icon name="smile-plus" size={20} /></button>
          </div>
          <List strongIos insetIos class="mt-1! mb-3!">
            <ListItem link linkComponent="button" linkProps={{ type: 'button' }} chevron={false} title={t(dict, 'chat.reply')} onClick={() => { if (sheetMsg) startReply(sheetMsg); }}>
              {#snippet media()}
                <Icon name="reply" size={20} />
              {/snippet}
            </ListItem>
            {#if sheetMsg.text && !sealedOnce(sheetMsg)}
              <ListItem link linkComponent="button" linkProps={{ type: 'button' }} chevron={false} title={t(dict, 'chat.copyMessage')} onClick={() => { if (sheetMsg) void copyMessageText(sheetMsg); }}>
                {#snippet media()}
                  <Icon name="copy" size={20} />
                {/snippet}
              </ListItem>
            {/if}
            {#if sheetMsg.mine && !sheetMsg.whiteboard}
              <ListItem link linkComponent="button" linkProps={{ type: 'button' }} chevron={false} onClick={() => { if (sheetMsg) burnOwnMessage(sheetMsg); }}>
                {#snippet title()}<span class="app-danger-text">{t(dict, 'chat.burnForEveryone')}</span>{/snippet}
                {#snippet media()}
                  <Icon name="trash" size={20} class="app-danger-text" />
                {/snippet}
              </ListItem>
            {/if}
          </List>
        {/if}
      </Sheet>
    {/if}

    {#if safetyPrompt}
      <section class="chat-call-banner chat-safety-banner" aria-labelledby="chat-safety-title">
        <div class="chat-call-banner__meta">
          <p id="chat-safety-title" class="chat-call-banner__title">{t(dict, 'chat.safetyCompareTitle')}</p>
          <p class="chat-call-banner__name">{safetyPrompt.name}</p>
          <p class="chat-member__emoji chat-member__safety">{#each safetyPrompt.safety.split(' ') as group}<span>{group}</span>{/each}</p>
          <p class="hint">{t(dict, 'chat.safetyCompareHint')}</p>
        </div>
        <div class="chat-call-banner__actions">
          {#if !safetyPrompt.trusted}
            <button type="button" class={appMode ? 'btn-outline btn-sm' : 'btn-secondary btn-sm'} on:click={() => trustKey(safetyPrompt!.pk)}>{t(dict, 'chat.keyTrust')}</button>
          {/if}
          <button type="button" class="btn-ghost btn-sm" on:click={dismissSafetyPrompt}>{t(dict, 'chat.safetyCompareDismiss')}</button>
        </div>
      </section>
    {/if}

    {#if burnConfirmMsg}
      {#if appMode}
        <Dialog
          class={burnDialogClass()}
          opened={Boolean(burnConfirmMsg)}
          onBackdropClick={() => { burnConfirmMsg = null; }}
        >
          {#snippet title()}{t(dict, 'chat.burnForEveryone')}{/snippet}
          {t(dict, 'chat.burnConfirm')}
          {#snippet buttons()}
            <DialogButton class="app-dialog-cancel" onClick={() => { burnConfirmMsg = null; }}>{t(dict, 'chat.burnConfirmNo')}</DialogButton>
            <DialogButton class="app-dialog-destructive" onClick={() => { void confirmBurnOwnMessage(); }}>{t(dict, 'chat.burnConfirmYes')}</DialogButton>
          {/snippet}
        </Dialog>
      {:else}
        <Modal
          open
          {dict}
          role="alertdialog"
          tone="danger"
          icon="trash"
          size="sm"
          title={t(dict, 'chat.burnForEveryone')}
          description={t(dict, 'chat.burnConfirm')}
          initialFocus=".modal__actions .btn-secondary"
          onsubmit={() => { void confirmBurnOwnMessage(); }}
          onclose={() => { burnConfirmMsg = null; }}
        >
          {#snippet actions()}
            <button type="button" class="btn-secondary" on:click={() => { burnConfirmMsg = null; }}>{t(dict, 'chat.burnConfirmNo')}</button>
            <button type="submit" class="btn-danger">{t(dict, 'chat.burnConfirmYes')}</button>
          {/snippet}
        </Modal>
      {/if}
    {/if}

    {#if membersOpen && !appMode}
      <div class="chat-members chat-members--site" id="chat-members">
        {@render identityCard()}
        <ChatMembers {dict} members={memberList} online={onlinePks} verified={verifiedPks} self={mySignerId} ontrust={trustKey} onverify={setVerified} />
      </div>
    {/if}

    {#if appMode}
      <Sheet opened={membersOpen} inert={!membersOpen} onBackdropClick={() => { membersOpen = false; nameEditing = false; }} class="app-sheet app-members-sheet pb-safe" role="dialog" aria-modal="true" aria-label={t(dict, 'chat.members')} onkeydown={(e) => trapOverlayTab(e, e.currentTarget as HTMLElement)}>
        <div class="app-sheet__handle"></div>
        <div class="app-room-info">
          <p class="app-room-info__title">{roomLabel || roomId}</p>
          <p class="app-room-info__meta">{t(dict, 'chat.chip.online').replace('{n}', String(Math.max(0, serverPresence)))} · {getRoomModeLabel()}</p>
          <div class="chat-members">
            {@render identityCard()}
            <ChatMembers {dict} appMode members={memberList} online={onlinePks} verified={verifiedPks} self={mySignerId} ontrust={trustKey} onverify={setVerified} />
          </div>
        </div>
      </Sheet>
    {/if}

    {#if appMode}
      <Sheet opened={inviteOpen} inert={!inviteOpen} onBackdropClick={() => { inviteOpen = false; }} class="app-sheet pb-safe">
        <div class="app-sheet__handle"></div>
        <div class="app-invite-sheet">
          <RoomInviteCard
            {dict}
            kind={inviteKind}
            {appMode}
            title={roomId}
            url={shareUrl}
            password={invitePassword}
            onUnlock={roomLocked ? toggleRoomLock : null}
            onDismiss={() => { inviteOpen = false; }}
          />
        </div>
      </Sheet>
    {:else if inviteOpen}
      <Modal
        open
        {dict}
        class={blurWhenAway && blurred ? 'invite-modal chat-away' : 'invite-modal'}
        title={t(dict, 'chat.invite')}
        badge={roomId}
        initialFocus="[data-handoff-copy]"
        onclose={() => { inviteOpen = false; }}
      >
        <RoomInviteCard {dict} kind={inviteKind} url={shareUrl} password={invitePassword} onUnlock={roomLocked ? toggleRoomLock : null} />
      </Modal>
    {/if}

    {#if appMode}
      <Sheet class="app-incoming-call" opened={Boolean(activeCallNotice && !callActive)} inert={!activeCallNotice || callActive} onBackdropClick={dismissCallNotice}>
        {#if activeCallNotice}
          <div class="app-incoming" role="alertdialog" aria-label={t(dict, 'chat.callIncoming')}>
            <div class="chat-avatar app-incoming__avatar" style="background: {gradientFor(activeCallNotice.alias, activeCallNotice.name)}" aria-hidden="true"></div>
            <p class="app-incoming__label">{t(dict, 'chat.callIncoming')}</p>
            <p class="app-incoming__name">{activeCallNotice.name}</p>
            <div class="app-incoming__actions">
              <div class="app-incoming__choice">
                <button type="button" class="app-incoming__btn app-incoming__btn--decline" on:click={dismissCallNotice} aria-label={t(dict, 'chat.callDecline')}>
                  <Icon name="phone-off" size={20} />
                </button>
                <span>{t(dict, 'chat.callDecline')}</span>
              </div>
              <div class="app-incoming__choice">
                <button type="button" class="app-incoming__btn app-incoming__btn--accept" on:click={joinActiveCall} aria-label={t(dict, 'chat.callAccept')}>
                  <Icon name="phone" size={20} />
                </button>
                <span>{t(dict, 'chat.callAccept')}</span>
              </div>
            </div>
          </div>
        {/if}
      </Sheet>
    {:else if activeCallNotice && !callActive}
      <div class="chat-call-banner">
        <div class="chat-call-banner__meta">
          <div class="chat-avatar chat-avatar--sm" style="background: {gradientFor(activeCallNotice.alias, activeCallNotice.name)}" aria-hidden="true"></div>
          <div class="min-w-0">
            <p class="chat-call-banner__title">{t(dict, 'chat.callInProgress')}</p>
            <p class="chat-call-banner__name">{t(dict, 'chat.callInProgressBy').replace('{name}', activeCallNotice.name)}</p>
          </div>
        </div>
        <div class="chat-call-banner__actions">
          <button type="button" class="btn btn-sm" on:click={joinActiveCall}>{t(dict, 'chat.callJoin')}</button>
          <button type="button" class="btn-secondary btn-sm" on:click={() => { activeCallNotice = null; callNoticeDismissed = true; }}>{t(dict, 'chat.callDismiss')}</button>
        </div>
      </div>
    {/if}

    <div class="chat-body" bind:this={chatBodyEl} bind:clientWidth={chatBodyWidth} style:--call-chat-w={splitChatW !== null ? `${splitChatW}px` : null} class:chat-body--call={callActive} class:chat-body--call-mini={callActive && callMinimized} class:chat-body--chat-hidden={callActive && !callChatVisible}>
      <ChatCall
        {dict}
        {appMode}
        {callActive}
        {callError}
        {callPeers}
        {serverQuality}
        {serverLatencyMs}
        {callHasScreenSharing}
        {callHasVideo}
        {localDisplayStream}
        {localHasVisibleVideo}
        {localSpeaking}
        {localAudioLevel}
        {micMuted}
        {cameraOff}
        {screenSharing}
        {callAudioMuted}
        {callVolume}
        {callChatUnread}
        {blurWhenAway}
        {blurred}
        {alias}
        localName={identity.name}
        {audioInputDevices}
        {videoInputDevices}
        {audioOutputDevices}
        {canSelectAudioOutput}
        relayTitle={getRelayTitle()}
        relayStatusLabel={getRelayStatusLabel()}
        fullscreenMedia={callFullscreenMedia}
        bind:callSettingsOpen
        bind:callChatOpen
        bind:selectedAudioInputId
        bind:selectedVideoInputId
        bind:selectedAudioOutputId
        bind:fullscreenOverlayEl={callFullscreenOverlayEl}
        ontogglemic={toggleMic}
        ontogglecamera={toggleCamera}
        ontogglescreen={() => screenSharing ? stopScreenShare() : startScreenShare()}
        onendcall={() => endCall(true)}
        onrefreshdevices={refreshCallDevices}
        onaudioinputchange={handleAudioInputChange}
        onvideoinputchange={handleVideoInputChange}
        onaudiooutputchange={handleAudioOutputChange}
        onsetvolume={setCallVolume}
        onsetaudiomuted={setCallAudioMuted}
        onsetblurwhenaway={setBlurWhenAway}
        onsetpeeraudiomuted={setPeerAudioMuted}
        onsetpeervolume={setPeerVolume}
        onopenfullscreen={openCallFullscreen}
        onclosefullscreen={() => closeCallFullscreen()}
        onkeepplaying={keepCallMediaPlaying}
        onpreventcontextmenu={preventMediaContextMenu}
        bind:minimized={callMinimized}
        wide={callWide}
        {callStartedAt}
        {screenShareSupported}
        {pipSupported}
        onpip={openCallPip}
      />

      {#if splitShown}
        <div
          class="chat-split"
          role="separator"
          tabindex="0"
          aria-orientation="vertical"
          aria-label={t(dict, 'chat.callResize')}
          aria-valuemin={20}
          aria-valuemax={80}
          aria-valuenow={splitCallShare}
          on:pointerdown={startSplitDrag}
          on:keydown={splitKey}
          on:dblclick={() => saveCallSplit(null)}
        ></div>
      {/if}

      <div class="chat-thread" class:chat-thread--drop={dragDepth > 0} on:dragenter={handleDragEnter} on:dragover={handleDragOver} on:dragleave={handleDragLeave} on:drop={handleDrop}>
        <div class="chat-messages-shell">
        <div class="chat-messages" bind:this={messagesEl} on:scroll={updateStickToBottom} on:wheel={cancelPin} on:touchstart|passive={cancelPin} use:revealSpoilers role="log" aria-live="polite" aria-label={t(dict, 'chat.messagesLabel')} tabindex="0">
      {#if threadEmpty && historyReady}
        <div class="empty chat-empty">
          <span class="chat-avatar chat-empty__avatar" use:hop={aliasKey(alias)} style="background: {aliasGradient(alias, identity.name)}" aria-hidden="true"></span>
          <p class="empty__title">{youAre[0]}<Reel text={identity.name} />{youAre[1] ?? ''}</p>
          <p class="text-text">{t(dict, serverPresence > 1 ? 'chat.empty.together' : 'chat.empty.alone')}</p>
          <div class="chat-empty__actions">
            {#if serverPresence <= 1}
              {#if appMode}
                <Button rounded class="app-hit-btn px-5 w-auto! whitespace-nowrap" onClick={openInvite}><span class="app-btn-label"><Icon name="users" />{t(dict, 'chat.invite')}</span></Button>
              {:else}
                {#if !roomLocked}<CopyButton text={inviteMessage} label={t(dict, 'chat.inviteCard.copyInvite')} copiedLabel={t(dict, 'chat.inviteCard.copiedInvite')} errorLabel={t(dict, 'common.uploadChallenge.retry')} variant="primary" />{/if}
                <button type="button" class="btn-secondary" on:click={openInvite}><Icon name="qr-code" />{t(dict, 'chat.inviteCard.more')}</button>
              {/if}
            {/if}
            {#if !nickname}
              {#if appMode}
                <Button rounded tonal class="app-hit-btn app-tonal-btn px-5 w-auto! whitespace-nowrap" onClick={rerollName}><span class="app-btn-label"><Icon name="dices" />{t(dict, 'chat.empty.reroll')}</span></Button>
              {:else}
                <button type="button" class="btn-ghost" on:click={rerollName}><Icon name="dices" />{t(dict, 'chat.empty.reroll')}</button>
              {/if}
            {/if}
          </div>
          <p class="hint">{t(dict, roomConfig.mode === 'live' ? 'chat.emptyRoomNotice3' : 'chat.emptyRoomNotice3Ttl')}</p>
        </div>
      {/if}

      {#if rowsDropped}<p class="chat-system">{t(dict, 'chat.rowsDropped')}</p>{/if}
      {#each messages as msg, i (msg.id)}
        {#if !msg.sender}
          <p class="chat-system">{msg.text}{#if msg.notice && noticeFlagged(msg.notice, memberList)} <span class="chat-system__warn">({t(dict, 'chat.keyNew')})</span>{/if}</p>
        {:else if appMode}
        {@const groupStart = !messages[i - 1]?.sender || messages[i - 1]?.sender !== msg.sender}
        {@const groupEnd = !messages[i + 1] || messages[i + 1]?.sender !== msg.sender}
        {#snippet bubbleAvatar()}
          <div class="chat-avatar" role="img" style="background: {gradientFor(msg.alias, msg.sender)}" title={msg.sender} aria-label={msg.sender}></div>
        {/snippet}
        {#snippet bubbleMeta()}
          <div class="chat-sender-row">
            {#if !msg.mine && groupStart}
              <span class="chat-sender" style="--sender-color: {safeColor(msg.color)}">{msg.sender}</span>
            {/if}
            {#if msg.once}
              <span class="chat-once-badge" title={t(dict, 'chat.onceHint')}>{t(dict, 'chat.onceBadge')}</span>
            {/if}
            {#if msg.keyWarning}
              <button type="button" class="chat-key-warn" title={t(dict, 'chat.keyNewHint')} on:click={() => { membersOpen = true; burnConfirmMsg = null; headerMenuOpen = false; }}>{t(dict, 'chat.keyNew')}</button>
            {/if}
          </div>
        {/snippet}
        <div
          class="chat-kmsg-wrap"
          class:chat-kmsg-wrap--break={groupStart}
          class:chat-bubble--menu={actionMenuFor === msg.id}
          class:chat-bubble--highlight={highlightedId === msg.id}
          id={`chat-msg-${msg.id}`}
          use:longPress={() => { if (verified) actionMenuFor = msg.id; }}
          use:swipeReply={{ onreply: () => startReply(msg), enabled: verified && !msg.pending }}
          on:contextmenu|preventDefault={() => { if (verified) actionMenuFor = msg.id; }}
        >
          <Message
            type={msg.mine ? 'sent' : 'received'}
            colors={kmsgColors}
            class={`${msg.mine ? 'chat-kmsg chat-kmsg--mine' : 'chat-kmsg'}${(msg.pending || msg.unacked) && msg.slow ? ' chat-kmsg--pending' : ''}${!msg.mine && !groupEnd ? ' chat-kmsg--gutter' : ''}${msg.preview?.type === 'image' && msg.previewState === 'ready' && !msg.text ? ' chat-kmsg--photo' : ''}`}
            avatar={msg.mine || !groupEnd ? undefined : bubbleAvatar}
            name={(!msg.mine && groupStart) || msg.once || msg.keyWarning ? bubbleMeta : undefined}
          >
            {#snippet text()}
              {#if msg.replyTo}
                {@const quote = quoteOf(msg.replyTo, messageIndex)}
                <ChatQuote {dict} {appMode} name={quote.name} color={quote.color} text={quote.text} onjump={quote.name ? () => jumpTo(msg.replyTo) : undefined} />
              {/if}
              {#if sealedOnce(msg)}
                <button type="button" class="chat-once-reveal" on:click={() => revealOnce(msg)}>
                  <span class="chat-once-reveal__blur" aria-hidden="true">{msg.file?.voice ? t(dict, 'chat.onceBlurVoice') : msg.file ? t(dict, 'chat.onceBlurFile') : t(dict, 'chat.onceBlurText')}</span>
                  <span class="chat-once-reveal__label">{t(dict, 'chat.onceReveal')}</span>
                </button>
              {:else}
              {#if msg.file?.voice && !msg.pending}
                {@const gone = fileGone(msg)}
                <ChatVoiceMessage {dict} {appMode} seed={msg.id} seconds={msg.file.duration ?? 0} waveform={msg.file.peaks} {gone} note={gone ? t(dict, 'chat.fileExpired') : fileTimeLeft(msg)} load={() => loadVoice(msg)} />
              {:else if msg.file && msg.previewState === 'loading'}
                <div class="chat-preview-skeleton" class:chat-preview-skeleton--text={!IMAGE_EXTS.has(getFileExt(msg.file.name))} aria-busy="true" aria-label={msg.file.name}></div>
              {:else if msg.file && appMode && msg.previewState === 'ready' && msg.preview?.type === 'image'}
              {:else if msg.file}
                {@const gone = !msg.pending && fileGone(msg)}
                <div class="chat-file" class:chat-file--error={gone}>
                  <Icon name="file" />
                  <div class="flex-1 min-w-0">
                    <span class="chat-file__name">{msg.file.name}</span>
                    <span class="chat-file__size">
                      {#if gone}
                        {t(dict, 'chat.fileExpired')}
                      {:else if msg.pending}
                        {msg.file.size < 1048576 ? `${(msg.file.size / 1024).toFixed(1)} KB` : `${(msg.file.size / 1048576).toFixed(1)} MB`} · {t(dict, 'chat.queued')}
                      {:else}
                        {msg.file.size < 1048576 ? `${(msg.file.size / 1024).toFixed(1)} KB` : `${(msg.file.size / 1048576).toFixed(1)} MB`} · {fileTimeLeft(msg)}
                      {/if}
                    </span>
                  </div>
                  {#if !gone && !msg.pending}
                    <button type="button" class="chat-file__dl" on:click={() => downloadChatFile(msg)} aria-label={t(dict, 'chat.downloadFile')}>
                      <Icon name="download" />
                    </button>
                  {/if}
                </div>
              {/if}
              {#if msg.whiteboard}
                <div class="chat-whiteboard-card">
                  <div class="chat-whiteboard-card__icon">
                    <Icon name="presentation" />
                  </div>
                  <div class="chat-whiteboard-card__body">
                    <p class="chat-whiteboard-card__title">{t(dict, 'chat.whiteboardTitle')}</p>
                    <p class="chat-whiteboard-card__meta">{t(dict, 'chat.whiteboardStartedBy').replace('{name}', msg.whiteboard.sender)}</p>
                    <div class="chat-whiteboard-card__actions">
                      <button type="button" class="chat-whiteboard-card__btn chat-whiteboard-card__btn--primary" on:click={() => openWhiteboardNewTab(msg.whiteboard!)}>
                        <Icon name="external-link" />
                        {t(dict, 'chat.whiteboardOpenNewTab')}
                      </button>
                    </div>
                  </div>
                </div>
              {/if}
              {#if msg.preview}
                {#if msg.preview.type === 'image' && msg.preview.url}
                  {#if appMode}
                    <button type="button" class="chat-preview-img-btn" on:click={() => openLightbox(msg.preview!.url!, msg.file?.name)} aria-label={t(dict, 'app.lightbox.image')}>
                      <img src={msg.preview.url} alt={msg.file?.name || ''} class="chat-preview-img" decoding="async" use:pixelReveal style={msg.preview.width && msg.preview.height ? `aspect-ratio: ${msg.preview.width} / ${msg.preview.height}` : undefined} />
                    </button>
                  {:else}
                    <img src={msg.preview.url} alt={msg.file?.name || ''} class="chat-preview-img" decoding="async" use:pixelReveal style={msg.preview.width && msg.preview.height ? `aspect-ratio: ${msg.preview.width} / ${msg.preview.height}` : undefined} />
                  {/if}
                {:else if msg.preview.type === 'text' && msg.preview.text}
                  <div class="chat-preview-text">
                    <pre class="chat-preview-code">{msg.preview.expanded ? msg.preview.text : msg.preview.text.slice(0, PREVIEW_TEXT_LIMIT)}{!msg.preview.expanded && msg.preview.text.length > PREVIEW_TEXT_LIMIT ? '…' : ''}</pre>
                    {#if msg.preview.text.length > PREVIEW_TEXT_LIMIT}
                      <button class="chat-preview-expand" on:click={() => { if (msg.preview) msg.preview.expanded = !msg.preview.expanded; messages = messages; }}>
                        {msg.preview.expanded ? t(dict, 'chat.previewLess') : t(dict, 'chat.previewMore')}
                      </button>
                    {/if}
                  </div>
                {/if}
              {/if}
              {#if msg.text}
                <div class="chat-text chat-md">{@html messageHtml(msg)}</div>
              {/if}
              {#if msg.once && !msg.mine && msg.revealed}
                <p class="chat-once-note">{t(dict, 'chat.onceBurned')}</p>
              {/if}
              {/if}
              {#if verified}
                <div class="chat-kmsg-actions">
                  <button
                    type="button"
                    class="chat-kmsg-actions__btn"
                    aria-haspopup="dialog"
                    aria-expanded={actionMenuFor === msg.id}
                    aria-label={t(dict, 'chat.messageActions')}
                    title={t(dict, 'chat.messageActions')}
                    on:click={() => { actionMenuFor = msg.id; }}
                  >
                    <Icon name="ellipsis" />
                  </button>
                </div>
              {/if}
            {/snippet}
            {#snippet footer()}
              <div class="chat-kmsg-meta">
                {#if (msg.pending || msg.unacked) && msg.slow}
                  <span class="chat-kmsg-pending" role="status">
                    <Icon name="clock" />
                    {t(dict, 'chat.queued')}
                  </span>
                {:else if msg.failed}
                  <button type="button" class="chat-kmsg-pending chat-kmsg-pending--failed" on:click={() => retryQueued(msg)}>
                    <Icon name="rotate-ccw-clock" />
                    {t(dict, 'chat.tryAgain')}
                  </button>
                {/if}
                <ChatReactions {dict} {appMode} items={reactionsOf(msg.id, reactionTick, memberList)} ontoggle={(emoji) => toggleReaction(msg, emoji)} />
                {#if msg.ttl > 0}
                  <div class="chat-timer" title="{Math.ceil(msg.remaining)}s">
                    <svg class="chat-timer__ring" viewBox="0 0 24 24">
                      <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="2" opacity="0.1" />
                      <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="2"
                        stroke-dasharray="62.83"
                        stroke-dashoffset={62.83 * (1 - msg.remaining / msg.ttl)}
                        stroke-linecap="round"
                        transform="rotate(-90 12 12)" />
                    </svg>
                    <span class="chat-timer__num" aria-hidden="true">{Math.ceil(msg.remaining)}</span>
                  </div>
                {/if}
              </div>
            {/snippet}
          </Message>
        </div>
        {:else}
        <div
          class="chat-bubble"
          class:chat-bubble--mine={msg.mine}
          class:chat-bubble--menu={actionMenuFor === msg.id}
          class:chat-bubble--highlight={highlightedId === msg.id}
          id={`chat-msg-${msg.id}`}
          use:longPress={() => { actionMenuFor = msg.id; }}
        >
          <div class="flex items-start gap-2">
            {#if !msg.mine}
              <div class="chat-avatar" style="background: {gradientFor(msg.alias, msg.sender)}" title={msg.sender} aria-hidden="true"></div>
            {/if}
            <div class="flex-1 min-w-0">
              <div class="chat-sender-row">
                <span class="chat-sender" style="color: {msg.mine ? 'var(--on-accent)' : `color-mix(in srgb, ${safeColor(msg.color)} 40%, var(--text))`}">{msg.sender}</span>
                {#if msg.once}
                  <span class="badge badge--accent" title={t(dict, 'chat.onceHint')}>{t(dict, 'chat.onceBadge')}</span>
                {/if}
                {#if msg.keyWarning}
                  <button type="button" class="btn-secondary btn-sm text-warn" title={t(dict, 'chat.keyNewHint')} on:click={() => { membersOpen = true; burnConfirmMsg = null; headerMenuOpen = false; }}>{t(dict, 'chat.keyNew')}</button>
                {/if}
                {#if (msg.pending || msg.unacked) && msg.slow}
                  <span class="chat-send-state" role="status">
                    <Icon name="clock" />
                    {t(dict, 'chat.queued')}
                  </span>
                {:else if msg.failed}
                  <button type="button" class="btn-secondary btn-sm text-danger" on:click={() => retryQueued(msg)}>
                    <Icon name="rotate-ccw-clock" />
                    {t(dict, 'chat.tryAgain')}
                  </button>
                {/if}
                {#if verified}
                  <ChatMessageActions
                    {dict}
                    open={actionMenuFor === msg.id}
                    align={msg.mine ? 'end' : 'start'}
                    mine={actionMenuFor === msg.id ? myReactions(msg.id, reactionTick) : []}
                    canBurn={msg.mine && !msg.whiteboard}
                    ontoggle={(open) => { actionMenuFor = open ? msg.id : actionMenuFor === msg.id ? null : actionMenuFor; }}
                    onreply={() => startReply(msg)}
                    onreact={(emoji) => toggleReaction(msg, emoji)}
                    onmore={(anchor) => openEmoji({ kind: 'react', msg }, anchor)}
                    onburn={() => burnOwnMessage(msg)}
                  />
                {/if}
              </div>
              {#if msg.replyTo}
                {@const quote = quoteOf(msg.replyTo, messageIndex)}
                <ChatQuote {dict} {appMode} name={quote.name} color={quote.color} text={quote.text} onjump={quote.name ? () => jumpTo(msg.replyTo) : undefined} />
              {/if}
              {#if sealedOnce(msg)}
                <button type="button" class="btn-secondary btn-block chat-once-veil" on:click={() => revealOnce(msg)}>
                  <span class="chat-once-reveal__blur" aria-hidden="true">{msg.file?.voice ? t(dict, 'chat.onceBlurVoice') : msg.file ? t(dict, 'chat.onceBlurFile') : t(dict, 'chat.onceBlurText')}</span>
                  <span class="chat-once-reveal__label">{t(dict, 'chat.onceReveal')}</span>
                </button>
              {:else}
              {#if msg.file?.voice && !msg.pending}
                {@const gone = fileGone(msg)}
                <ChatVoiceMessage {dict} {appMode} seed={msg.id} seconds={msg.file.duration ?? 0} waveform={msg.file.peaks} {gone} note={gone ? t(dict, 'chat.fileExpired') : fileTimeLeft(msg)} load={() => loadVoice(msg)} />
              {:else if msg.file && msg.previewState === 'loading'}
                <div class="chat-preview-skeleton" class:chat-preview-skeleton--text={!IMAGE_EXTS.has(getFileExt(msg.file.name))} aria-busy="true" aria-label={msg.file.name}></div>
              {:else if msg.file && appMode && msg.previewState === 'ready' && msg.preview?.type === 'image'}
              {:else if msg.file}
                {@const gone = !msg.pending && fileGone(msg)}
                <div class="chat-file" class:chat-file--error={gone}>
                  <Icon name="file" />
                  <div class="flex-1 min-w-0">
                    <span class="chat-file__name">{msg.file.name}</span>
                    <span class="chat-file__size">
                      {#if gone}
                        {t(dict, 'chat.fileExpired')}
                      {:else if msg.pending}
                        {msg.file.size < 1048576 ? `${(msg.file.size / 1024).toFixed(1)} KB` : `${(msg.file.size / 1048576).toFixed(1)} MB`} · {t(dict, 'chat.queued')}
                      {:else}
                        {msg.file.size < 1048576 ? `${(msg.file.size / 1024).toFixed(1)} KB` : `${(msg.file.size / 1048576).toFixed(1)} MB`} · {fileTimeLeft(msg)}
                      {/if}
                    </span>
                  </div>
                  {#if !gone && !msg.pending}
                    <button type="button" class="btn-ghost btn-sm btn-icon" on:click={() => downloadChatFile(msg)} aria-label={t(dict, 'chat.downloadFile')} title={t(dict, 'chat.downloadFile')}>
                      <Icon name="download" />
                    </button>
                  {/if}
                </div>
              {/if}
              {#if msg.whiteboard}
                <div class="chat-whiteboard-card">
                  <div class="chat-whiteboard-card__icon">
                    <Icon name="presentation" />
                  </div>
                  <div class="chat-whiteboard-card__body">
                    <p class="chat-whiteboard-card__title">{t(dict, 'chat.whiteboardTitle')}</p>
                    <p class="chat-whiteboard-card__meta">{t(dict, 'chat.whiteboardStartedBy').replace('{name}', msg.whiteboard.sender)}</p>
                    <div class="chat-whiteboard-card__actions">
                      <button type="button" class="btn btn-sm" on:click={() => openWhiteboardNewTab(msg.whiteboard!)}>
                        <Icon name="external-link" />
                        {t(dict, 'chat.whiteboardOpenNewTab')}
                      </button>
                    </div>
                  </div>
                </div>
              {/if}
              {#if msg.preview}
                {#if msg.preview.type === 'image' && msg.preview.url}
                  <img src={msg.preview.url} alt={msg.file?.name || ''} class="chat-preview-img" decoding="async" use:pixelReveal style={msg.preview.width && msg.preview.height ? `aspect-ratio: ${msg.preview.width} / ${msg.preview.height}` : undefined} />
                {:else if msg.preview.type === 'text' && msg.preview.text}
                  <div class="chat-preview-text">
                    <pre class="chat-preview-code" tabindex="0">{msg.preview.expanded ? msg.preview.text : msg.preview.text.slice(0, PREVIEW_TEXT_LIMIT)}{!msg.preview.expanded && msg.preview.text.length > PREVIEW_TEXT_LIMIT ? '…' : ''}</pre>
                    {#if msg.preview.text.length > PREVIEW_TEXT_LIMIT}
                      <button type="button" class="btn-ghost btn-sm btn-block chat-preview-more" aria-expanded={msg.preview.expanded} on:click={() => { if (msg.preview) msg.preview.expanded = !msg.preview.expanded; messages = messages; }}>
                        {msg.preview.expanded ? t(dict, 'chat.previewLess') : t(dict, 'chat.previewMore')}
                      </button>
                    {/if}
                  </div>
                {/if}
              {/if}
              {#if msg.text}
                <div class="chat-text chat-md">{@html messageHtml(msg)}</div>
              {/if}
              {#if msg.once && !msg.mine && msg.revealed}
                <p class="chat-once-note">{t(dict, 'chat.onceBurned')}</p>
              {/if}
              {/if}
              <ChatReactions {dict} {appMode} items={reactionsOf(msg.id, reactionTick, memberList)} ontoggle={(emoji) => toggleReaction(msg, emoji)} />
            </div>
            {#if msg.ttl > 0}
              <div class="chat-timer" title={formatDuration(Math.ceil(msg.remaining), locale)}>
                <svg class="chat-timer__ring" viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="2" opacity="0.1" />
                  <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="2"
                    stroke-dasharray="62.83"
                    stroke-dashoffset={62.83 * (1 - msg.remaining / msg.ttl)}
                    stroke-linecap="round"
                    transform="rotate(-90 12 12)" />
                </svg>
                <span class="chat-timer__num" aria-hidden="true">{Math.ceil(msg.remaining)}</span>
              </div>
            {/if}
          </div>
        </div>
        {/if}
      {/each}


        </div>

        {#if !stickToBottom}
          <button
            type="button"
            class={appMode ? 'chat-jump-latest' : belowCount > 0 ? 'btn-secondary btn-sm chat-jump' : 'btn-secondary btn-sm btn-icon chat-jump'}
            class:chat-jump-latest--new={appMode && belowCount > 0}
            on:click={jumpToLatest}
            aria-label={appMode || belowCount === 0 ? t(dict, 'chat.jumpLatest') : undefined}
            title={appMode ? undefined : t(dict, 'chat.jumpLatest')}
          >
            {#if !appMode && belowCount > 0}<span class="sr-only">{t(dict, 'chat.jumpLatest')}</span>{/if}
            {#if belowCount > 0}
              <span class="chat-jump-latest__count">{belowCount > 99 ? '99+' : belowCount}</span>
              <span>{t(dict, 'chat.newBelow')}</span>
            {/if}
            <Icon name="arrow-down" />
          </button>
        {/if}
        </div>

        <div class="chat-typing" aria-live="polite" aria-atomic="true">
          {#if typers.length}
            <div class="chat-typing__row" transition:typingFade>
              <span class="chat-typing__avatars" aria-hidden="true">
                {#each typers.slice(0, 3) as typer (typer.id)}
                  <span class="chat-avatar chat-avatar--xs" style="background: {gradientFor(typer.alias, typer.sender)}"></span>
                {/each}
              </span>
              <span class="chat-typing__dots" aria-hidden="true"><i></i><i></i><i></i></span>
              <span class="chat-typing__text">
                {#if typers.length === 1}
                  <strong style="color: {safeColor(typers[0].color)}">{shownName(typers[0].id, typers[0].sender, memberList)}</strong> {t(dict, 'chat.isTyping')}
                {:else if typers.length === 2}
                  <strong>{shownName(typers[0].id, typers[0].sender, memberList)}</strong> {t(dict, 'chat.typingAnd')} <strong>{shownName(typers[1].id, typers[1].sender, memberList)}</strong> {t(dict, 'chat.areTyping')}
                {:else}
                  {t(dict, 'chat.severalTyping')}
                {/if}
              </span>
            </div>
          {/if}
        </div>

        {#if uploading}
          <div class="chat-upload-progress">
            {#if appMode}
              <Progressbar progress={uploadBar} />
              <span class="chat-upload-line">{uploadLine || t(dict, 'chat.uploading')}</span>
            {:else}
              <ProgressPulse
                title={t(dict, 'chat.uploading')}
                compact={true}
                ratio={uploadBar}
                transferLine={uploadLine}
              />
            {/if}
          </div>
        {/if}
        {#if fileError}
          <div class={appMode ? 'chat-file-error' : 'status status--error chat-file-error--site'} role="alert">
            <span class="flex-1">{fileError}</span>
            <button type="button" class="btn-ghost btn-sm btn-icon" on:click={() => { fileError = ''; }} aria-label={t(dict, 'chat.callDismiss')}>
              <Icon name="x" />
            </button>
          </div>
        {/if}
        {#if replyTarget}
          {@const quote = quoteOf(replyTarget.id, messageIndex)}
          <div class="chat-reply-bar">
            <ChatQuote {dict} {appMode} name={quote.name} color={quote.color} text={quote.text} oncancel={() => { replyTarget = null; inputEl?.focus(); }} />
          </div>
        {/if}
        {#if scheduledDrafts.length}
          <div class="chat-schedule-list" aria-live="polite">
            {#each scheduledDrafts as draft (draft.id)}
              <div class="chat-schedule-item">
                <div class="chat-schedule-item__body">
                  <span class="chat-schedule-item__when">{t(dict, 'chat.scheduleFor').replace('{when}', formatScheduleAt(draft.sendAt, locale, scheduleClock))}</span>
                  <span class="chat-schedule-item__text">{draft.text}</span>
                </div>
                <button type="button" class="btn-ghost btn-sm" on:click={() => cancelScheduled(draft.id)}>{t(dict, 'chat.scheduleCancel')}</button>
              </div>
            {/each}
          </div>
        {/if}
        <ChatComposer
          {dict}
          {connected}
          {verified}
          {uploading}
          allowQueue={Boolean(cryptoKey)}
          {appMode}
          bind:inputText
          bind:inputEl
          bind:fileInputEl
          bind:composerMenuOpen
          bind:voiceRecording
          bind:onceEnabled
          bind:scheduleMenuOpen
          hasReply={Boolean(replyTarget)}
          schedulePresets={SCHEDULE_PRESETS}
          onsend={handleSend}
          ontyping={handleTyping}
          onchoosefile={chooseFileUpload}
          oncreatewhiteboard={createWhiteboardInvite}
          onfileselect={handleFileSelect}
          onvoicerecorded={sendVoice}
          onvoiceerror={(message) => { fileError = message; }}
          onclearreply={() => { replyTarget = null; }}
          onschedule={(offsetMs) => queueScheduled(offsetMs)}
          emojiOpen={emojiTarget?.kind === 'insert'}
          onemoji={(anchor) => openEmoji({ kind: 'insert' }, anchor)}
        />
      </div>
    </div>
  {/if}

</div>

{#if appMode}
  <Sheet opened={emojiTarget !== null} inert={emojiTarget === null} onBackdropClick={() => closeEmoji(false)} class="app-sheet app-emoji-sheet pb-[env(safe-area-inset-bottom)]" role="dialog" aria-modal="true" aria-label={t(dict, 'emoji.label')} onkeydown={(e) => trapOverlayTab(e, e.currentTarget as HTMLElement)}>
    <div class="app-sheet__handle"></div>
    {#if emojiTarget}
      <EmojiPicker {locale} {dict} skin={emojiSkin} mode={emojiTarget.kind === 'react' ? 'reaction' : 'insert'} onpick={pickEmoji} onclose={() => closeEmoji()} />
    {/if}
  </Sheet>
{:else if emojiTarget}
  <div
    class="chat-emoji-pop popover"
    role="dialog"
    aria-label={t(dict, 'emoji.label')}
    bind:this={emojiPopEl}
    on:focusout={onEmojiFocusout}
    style="left: {emojiPos.left}px; top: {emojiPos.top}px; width: {emojiPos.width}px; --emoji-picker-h: {emojiPos.height}px;"
  >
    <EmojiPicker {locale} {dict} skin="web" autofocus mode={emojiTarget.kind === 'react' ? 'reaction' : 'insert'} onpick={pickEmoji} onclose={() => closeEmoji()} />
  </div>
{/if}

{#if appMode && lightbox}
  <div
    class="chat-lightbox"
    class:chat-away={blurWhenAway && blurred}
    role="dialog"
    aria-modal="true"
    aria-label={t(dict, 'app.lightbox.image')}
    tabindex="-1"
    bind:this={lightboxEl}
    on:keydown={(e) => trapOverlayTab(e, lightboxEl)}
  >
    <div class="chat-lightbox__stage" use:zoomPan={{ onDismiss: closeLightbox }}>
      <img src={lightbox.url} alt={lightbox.name} class="chat-lightbox__img" draggable="false" />
    </div>
    <button
      type="button"
      class="chat-lightbox__close"
      on:click={closeLightbox}
      aria-label={t(dict, 'app.lightbox.close')}
    >
      <Icon name="x" size={20} />
    </button>
    <button
      type="button"
      class="chat-lightbox__close chat-lightbox__save"
      on:click={saveLightboxImage}
      aria-label={t(dict, 'chat.downloadFile')}
    >
      <Icon name="download" size={20} />
    </button>
  </div>
{/if}

<style>
  .chat-container {
    display: flex;
    flex-direction: column;
    container: chat-body / inline-size;
    height: clamp(22rem, calc(100dvh - 8.5rem), 1200px);
    border-radius: 8px;
    overflow: hidden;
    border: 1px solid var(--line-soft);
    background: var(--surface);
  }
  .chat-container:has(.chat-body--call) {
    height: clamp(24rem, calc(100dvh - 8.5rem), 1300px);
  }
  .chat-center {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 2rem;
  }
  .chat-header__actions { margin-inline-start: auto; }
  .chat-header {
    flex-wrap: wrap;
    gap: 0.5rem;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.75rem 1.25rem;
    border-bottom: 1px solid var(--line-soft);
  }
  .chat-header-menu__panel {
    min-width: min(17rem, calc(100cqi - 2rem));
    max-width: min(22rem, calc(100cqi - 2rem));
    max-height: min(70dvh, 28rem);
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .chat-profile { position: relative; z-index: 3; }
  .chat-profile__pop {
    position: absolute;
    top: calc(100% + 0.5rem);
    left: 0;
    z-index: 30;
    width: min(20rem, calc(100vw - 2rem));
    max-height: calc(100dvh - 4rem);
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 1rem;
  }
  @media (max-width: 30rem) {
    .chat-header { position: relative; }
    .chat-profile { position: static; }
    .chat-profile__pop { top: 100%; left: 0.75rem; right: 0.75rem; width: auto; }
  }
  .chat-body {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .chat-split {
    position: relative;
    z-index: 2;
    flex: none;
    width: 1px;
    background: var(--line-soft);
    cursor: col-resize;
    touch-action: none;
    transition: background-color var(--duration-fast) var(--ease-out);
  }
  .chat-split::before {
    content: "";
    position: absolute;
    inset: 0 -6px;
  }
  @container chat-body (min-width: 760px) {
    :global(.chat-body--call:not(.chat-body--call-mini)) > .chat-thread {
      flex: 0 0 var(--call-chat-w, clamp(280px, 34%, 380px));
      min-width: 260px;
      max-width: calc(100% - 320px);
    }
  }
  .chat-split:hover,
  .chat-split:active,
  .chat-split:focus-visible {
    background: var(--accent);
    outline: none;
    box-shadow: 0 0 0 1px var(--accent);
  }
  @media (pointer: coarse) {
    .chat-split::before { inset: 0 -11px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .chat-split { transition: none; }
  }
  @media (forced-colors: active) {
    .chat-split { background: CanvasText; }
    .chat-split:focus-visible { outline: 2px solid Highlight; }
  }
  .chat-thread {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .chat-messages-shell {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .chat-jump-latest {
    position: absolute;
    right: 1.25rem;
    bottom: 0.75rem;
    z-index: 4;
    min-width: 2.5rem;
    min-height: 2.5rem;
    justify-content: center;
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    max-width: calc(100% - 2rem);
    padding: 0.45rem 0.85rem;
    border: 1px solid var(--accent-line);
    border-radius: 6px;
    background: var(--surface);
    color: var(--accent-strong);
    font-size: 0.8125rem;
    font-weight: 600;
    line-height: 1.2;
    cursor: pointer;
  }
  .chat-jump-latest--new { border-radius: 6px; padding-inline: 0.9rem; }
  .chat-jump-latest:hover {
    background: var(--accent-weak);
  }
  .chat-jump-latest:focus-visible {
    background: var(--accent-weak);
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .chat-jump {
    position: absolute;
    right: 1.25rem;
    bottom: 0.75rem;
    z-index: 4;
    max-width: calc(100% - 2rem);
  }
  .chat-jump-latest__count {
    display: inline-flex;
    min-width: 1.25rem;
    justify-content: center;
    padding: 0.05rem 0.35rem;
    border-radius: 6px;
    background: var(--accent);
    color: var(--on-accent);
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
  }
  @media (max-width: 479px) {
    .chat-lock-label {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  }
  .chat-room-chips {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 0.35rem;
  }
  .chat-safety-banner .chat-member__safety {
    margin-top: 0.15rem;
    font-size: 1.15rem;
    letter-spacing: 0.08em;
  }
  .chat-emoji-pop {
    position: fixed;
    z-index: 60;
    overflow: hidden;
    animation: chat-emoji-pop-in var(--duration-fast) var(--ease-out);
  }
  @keyframes chat-emoji-pop-in { from { opacity: 0; transform: translateY(4px) scale(0.98); } to { opacity: 1; transform: none; } }
  @media (prefers-reduced-motion: reduce) { .chat-emoji-pop { animation: none; } }
  .chat-react-btn--more { color: var(--muted); }
  .chat-empty { max-width: 24rem; margin: auto; padding-block: 1rem; }
  .chat-empty .chat-empty__avatar { width: 56px; height: 56px; margin-bottom: 0.25rem; }
  @media (max-height: 760px) {
    .chat-empty { padding-block: 0.25rem; gap: 0.25rem; }
    .chat-empty .chat-empty__avatar { width: 40px; height: 40px; }
    .chat-empty .chat-empty__actions { margin-block: 0.375rem; }
  }
  .chat-empty__actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.5rem; margin-block: 0.75rem; }
  .chat-me-pill { max-width: 14rem; padding-block: 0; padding-inline: 0.25rem 0.625rem; }
  .chat-me-pill[aria-expanded="true"] { --btn-fg: var(--text); background: var(--surface-2); }
  .chat-me-pill__name { font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .chat-me { display: grid; gap: 0.875rem; padding: 0.875rem; border-radius: 8px; background: var(--surface-2); }
  .chat-profile__pop .chat-me { padding: 0; background: none; }
  .chat-me__row { display: flex; align-items: center; gap: 0.875rem; min-width: 0; }
  .chat-me .chat-me__avatar { width: 52px; height: 52px; flex: none; }
  .chat-me__text { min-width: 0; display: grid; gap: 0.0625rem; }
  .chat-me__label { margin: 0; font-size: 0.75rem; color: var(--muted); }
  .chat-me__name { margin: 0; font-size: 1.125rem; font-weight: 700; line-height: 1.25; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .chat-me__code { margin: 0; font-size: 0.75rem; color: var(--muted); }
  .chat-me__code span { font-size: 0.9375rem; letter-spacing: 0.06em; margin-left: 0.25rem; }
  .chat-me__actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  .chat-me__actions > button { display: inline-flex; align-items: center; gap: 0.375rem; }
  .chat-me__form { display: grid; gap: 0.5rem; }
  .chat-me__input { width: 100%; }
  .chat-me__hint { margin: 0; font-size: 0.75rem; line-height: 1.35; color: var(--muted); }
  .chat-me__hint--error { color: var(--danger); }
  .chat-members {
    display: grid;
    gap: 0.75rem;
    padding: 0.75rem 1.25rem;
    border-bottom: 1px solid var(--line-soft);
  }
  .chat-members--site {
    flex: none;
    max-height: 55%;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .chat-member__emoji {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 0.2rem;
    font-size: 1.15rem;
    line-height: 1.3;
    letter-spacing: 0.05em;
    color: var(--text);
  }
  .chat-member__safety {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }
  .chat-key-warn {
    display: inline-flex;
    align-items: center;
    margin-left: 0.35rem;
    padding: 0 0.4rem;
    border-radius: 6px;
    border: 1px solid var(--warn);
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--warn);
    background: var(--surface);
  }
  .chat-once-veil {
    display: block;
    margin-top: 0.15rem;
    padding: 0.65rem 0.75rem;
    border-style: dashed;
    background: var(--surface-2);
    text-align: start;
    overflow: hidden;
  }
  .chat-preview-more {
    border-radius: 0;
    border-top: 1px solid var(--line);
    background: var(--surface-2);
  }
  .chat-call-banner {
    display: flex; align-items: center; justify-content: space-between; gap: 0.75rem;
    padding: 0.65rem 0.85rem;
    border-bottom: 1px solid var(--accent-line);
    background: var(--accent-weak);
  }
  .chat-call-banner__meta {
    min-width: 0;
    display: flex; align-items: center; gap: 0.55rem;
  }
  .chat-call-banner__title {
    font-size: 0.8125rem; font-weight: 600;
    color: var(--text);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .chat-call-banner__name {
    font-size: 0.75rem; color: var(--muted);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .chat-call-banner__actions { display: flex; align-items: center; gap: 0.45rem; flex-shrink: 0; }
  .chat-safety-banner { flex-wrap: wrap; }
  .chat-safety-banner .chat-call-banner__meta { flex: 1 1 16rem; flex-wrap: wrap; row-gap: 0.25rem; }
  @media (max-width: 639px) {
    .chat-safety-banner .hint { flex-basis: 100%; }
  }
  .chat-status {
    width: 8px; height: 8px; border-radius: 50%;
    box-sizing: border-box;
    border: 1.5px solid color-mix(in srgb, var(--accent) 30%, transparent);
    border-top-color: var(--accent);
    background: transparent;
    animation: chat-spin var(--duration-slow) linear infinite;
    will-change: transform;
    backface-visibility: hidden;
  }
  .chat-status--connected {
    border: 0;
    background: var(--accent);
    animation: none;
    will-change: auto;
  }
  @keyframes chat-spin {
    from { transform: rotate(0deg); }
    to { transform: rotate(360deg); }
  }
  @media (prefers-reduced-motion: reduce) {
    .chat-status { animation: none; will-change: auto; opacity: 0.85; }
  }
  .chat-messages {
    scrollbar-width: auto;
    scrollbar-color: auto;
    flex: 1; min-height: 0; overflow-y: auto; padding: 1.25rem;
    display: flex; flex-direction: column; gap: 0.6rem;
  }
  .chat-messages::-webkit-scrollbar { width: 12px; }
  .chat-messages::-webkit-scrollbar-track { background: transparent; }
  .chat-messages::-webkit-scrollbar-thumb {
    min-height: 72px;
    border: 3px solid transparent;
    border-radius: 6px;
    background: var(--line) padding-box;
  }
  .chat-messages::-webkit-scrollbar-thumb:hover { background: var(--accent) padding-box; }
  .chat-thread--drop { outline: 1px dashed var(--control-line); outline-offset: -6px; border-radius: 8px; }
  .chat-avatar {
    width: 34px; height: 34px; border-radius: 50%;
    display: flex; align-items: center; justify-content: center;
    flex-shrink: 0;
    overflow: hidden;
    background-color: var(--surface-2);
    outline: 1px solid var(--line);
    outline-offset: -1px;
  }
  .chat-avatar--sm {
    width: 24px; height: 24px; border-radius: 50%;
  }
  .chat-system {
    align-self: center;
    max-width: 85%;
    padding: 0.1rem 0.75rem;
    text-align: center;
    font-size: 12px;
    line-height: 1.4;
    color: var(--muted);
    word-break: break-word;
  }
  .chat-system__warn { color: var(--warn); }
  .chat-bubble {
    max-width: 85%; padding: 0.5rem 0.75rem; border-radius: 8px;
    background: var(--surface); border: 1px solid var(--line); align-self: flex-start;
    content-visibility: auto;
    contain-intrinsic-size: auto 12rem auto 4rem;
  }
  .chat-bubble--mine {
    align-self: flex-end;
    background: var(--accent);
    border-color: var(--accent);
    color: var(--on-accent);
  }
  .chat-bubble--menu { content-visibility: visible; position: relative; z-index: 5; }
  .chat-bubble--highlight { outline: 2px solid var(--accent-strong); outline-offset: 2px; }
  .chat-bubble--mine.chat-bubble--highlight { outline-color: var(--on-accent); }
  .chat-reply-bar { padding: 0.4rem 0.75rem 0; }
  .chat-schedule-list {
    display: grid;
    gap: 0.35rem;
    padding: 0.5rem 0.75rem 0;
  }
  .chat-schedule-item {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.45rem 0.65rem;
    border-radius: 8px;
    border: 1px solid var(--line-soft);
    background: var(--surface-2);
  }
  .chat-schedule-item__body {
    flex: 1;
    min-width: 0;
    display: grid;
    gap: 0.1rem;
  }
  .chat-schedule-item__when {
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--accent);
  }
  .chat-schedule-item__text {
    font-size: 0.85rem;
    color: var(--text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chat-sender-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.35rem;
    margin-bottom: 2px;
  }
  .chat-sender { font-size: 12px; font-weight: 700; display: block; overflow-wrap: anywhere; }
  .chat-once-badge {
    display: inline-flex;
    align-items: center;
    padding: 0.05rem 0.4rem;
    border-radius: 6px;
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--accent-strong);
    background: var(--accent-weak);
  }
  .chat-once-reveal {
    position: relative;
    display: block;
    width: 100%;
    margin-top: 0.15rem;
    padding: 0.65rem 0.75rem;
    border-radius: 8px;
    border: 1px dashed var(--control-line);
    background: var(--surface-2);
    text-align: left;
    overflow: hidden;
  }
  .chat-once-reveal__blur {
    display: block;
    user-select: none;
    color: transparent;
    background: color-mix(in srgb, var(--text) 14%, var(--surface-2));
    border-radius: 6px;
    font-size: 14px;
    line-height: 1.4;
    max-height: 3.2em;
    overflow: hidden;
  }
  .chat-once-reveal__label {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--accent-strong);
  }
  .chat-once-note {
    margin-top: 0.35rem;
    font-size: 0.75rem;
    color: var(--muted);
  }
  .chat-text {
    font-size: 15px; line-height: 1.5; color: var(--muted); word-break: break-word;
  }
  :global(.dark) .chat-text { color: var(--text); }
  .chat-bubble--mine .chat-text,
  .chat-bubble--mine .chat-send-state,
  .chat-bubble--mine .chat-once-note,
  .chat-bubble--mine .chat-timer__ring,
  .chat-bubble--mine .chat-timer__num {
    color: var(--on-accent);
  }
  .chat-bubble--mine :global(.voice-msg__meta) {
    color: var(--on-accent);
  }
  .chat-bubble--mine :global(.voice-msg) {
    --voice-on: var(--on-accent);
  }
  .chat-bubble--mine :global(.voice-msg__rate) {
    --btn-fg: var(--on-accent);
  }
  .chat-timer {
    position: relative; width: 32px; height: 32px; flex-shrink: 0;
    display: flex; align-items: center; justify-content: center;
  }
  .chat-timer__ring {
    position: absolute; inset: 0; width: 100%; height: 100%;
    color: var(--accent);
  }
  .chat-timer__num {
    font-size: 0.75rem; font-weight: 700; color: var(--muted);
    position: relative; z-index: 1;
  }
  .chat-send-state {
    display: inline-flex; align-items: center; gap: 4px;
    font-size: 0.75rem; color: var(--muted);
    animation: chat-send-state-in var(--duration-base) var(--ease-out);
  }
  @keyframes chat-send-state-in { from { opacity: 0; } to { opacity: 1; } }
  @media (prefers-reduced-motion: reduce) {
    .chat-send-state { animation: none; }
  }
  .chat-typing {
    height: 1.5rem; flex: none;
    font-size: 12px; color: var(--muted); padding: 0 1.25rem;
    position: relative; overflow: hidden;
  }
  .chat-typing__row {
    position: absolute; inset: 0 1.25rem; display: flex; align-items: center; gap: 0.45rem;
    white-space: nowrap; min-width: 0;
  }
  .chat-typing__avatars { display: inline-flex; flex: none; }
  .chat-typing__avatars .chat-avatar + .chat-avatar { margin-left: -5px; outline: 2px solid var(--bg); outline-offset: 0; }
  .chat-typing__text { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .chat-typing__dots { display: inline-flex; gap: 3px; flex: none; align-items: center; }
  .chat-typing__dots i {
    width: 4px; height: 4px; border-radius: 50%; background: currentColor;
    animation: chat-typing-dot 1.2s ease-in-out infinite;
  }
  .chat-typing__dots i:nth-child(2) { animation-delay: 0.18s; }
  .chat-typing__dots i:nth-child(3) { animation-delay: 0.36s; }
  @keyframes chat-typing-dot {
    0%, 60%, 100% { opacity: 0.35; transform: translateY(0); }
    30% { opacity: 1; transform: translateY(-2.5px); }
  }
  @media (prefers-reduced-motion: reduce) {
    .chat-typing__dots i { animation: none; opacity: 0.7; }
  }
  .chat-avatar--xs { width: 16px; height: 16px; }
  .chat-file-error {
    display: flex; align-items: center; justify-content: space-between; gap: 0.5rem;
    padding: 0.375rem 0.75rem 0.375rem 1rem;
    background: color-mix(in srgb, var(--danger) 12%, var(--surface));
    color: var(--danger);
    font-size: 0.875rem;
  }
  .chat-file-error--site {
    align-items: center;
    margin: 0.5rem 0.75rem 0;
    padding-block: 0.25rem;
    padding-inline-end: 0.25rem;
  }
  .chat-upload-line {
    font-size: 11px;
    color: var(--muted);
  }
  .chat-upload-progress {
    padding: 0.5rem 0.75rem 0;
  }
  .chat-upload-progress :global(.status) {
    margin: 0;
  }
  .chat-preview-skeleton {
    position: relative;
    overflow: hidden;
    width: 100%;
    max-width: min(300px, 70vw);
    aspect-ratio: 4 / 3;
    margin-top: 0.25rem;
    border-radius: 8px;
    background: color-mix(in srgb, var(--text) 8%, transparent);
  }
  .chat-preview-skeleton--text { aspect-ratio: 16 / 5; }
  .chat-preview-skeleton::after {
    content: '';
    position: absolute;
    inset: 0;
    background: color-mix(in srgb, var(--text) 10%, transparent);
    animation: chat-skel-pulse 1.6s var(--ease-move, ease) infinite;
  }
  @keyframes chat-skel-pulse {
    0%, 100% { opacity: 0; }
    50% { opacity: 1; }
  }
  @media (prefers-reduced-motion: reduce) {
    .chat-preview-skeleton::after { animation: none; opacity: 0; }
  }
  .chat-preview-img {
    max-width: 100%; max-height: 240px;
    border-radius: 8px; margin-top: 0.25rem;
    object-fit: contain;
  }
  .chat-preview-text {
    margin-top: 0.25rem; border-radius: 6px; overflow: hidden;
    border: 1px solid var(--line);
  }
  .chat-preview-code {
    margin: 0; padding: 0.5rem 0.6rem;
    font-family: var(--font-mono); font-size: 12px; line-height: 1.5;
    white-space: pre-wrap; word-break: break-all;
    color: var(--muted); background: var(--surface-2);
    max-height: 200px; overflow-y: auto;
  }
  .chat-preview-expand {
    display: block; width: 100%; padding: 0.3rem;
    font-size: 0.75rem; font-weight: 600; text-align: center;
    color: var(--accent);
    background: var(--surface-2);
    border-top: 1px solid var(--line);
  }
  .chat-preview-expand:hover { background: var(--accent-weak); }
  .chat-file {
    display: flex; align-items: center; gap: 0.5rem;
    padding: 0.4rem 0.6rem; margin: 0.25rem 0;
    border-radius: 8px;
    background: var(--surface-2);
    border: 1px solid var(--line);
    color: var(--accent);
  }
  .chat-file--error {
    border-color: var(--danger);
    background: color-mix(in srgb, var(--danger) 10%, var(--surface));
    color: var(--danger);
    opacity: 0.6;
  }
  .chat-file__name {
    font-size: 13px; font-weight: 600; display: block;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    color: var(--muted);
  }
  :global(.dark) .chat-file__name { color: var(--text); }
  .chat-file__size { font-size: 0.75rem; color: var(--muted); }
  .chat-file__dl {
    padding: 0.25rem; border-radius: 6px;
    color: var(--accent); transition: background-color var(--duration-fast) var(--ease-out);
  }
  .chat-file__dl:hover { background: var(--accent-weak); }
  .chat-whiteboard-card {
    display: flex;
    gap: 0.6rem;
    min-width: min(320px, 72vw);
    margin: 0.25rem 0;
    padding: 0.6rem;
    border-radius: 8px;
    border: 1px solid var(--accent-line);
    background: var(--accent-weak);
  }
  .chat-whiteboard-card__icon {
    width: 32px;
    height: 32px;
    border-radius: 6px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    color: var(--accent);
    background: var(--surface);
  }
  .chat-whiteboard-card__body {
    min-width: 0;
    flex: 1;
  }
  .chat-whiteboard-card__title {
    font-size: 13px;
    font-weight: 700;
    color: var(--text);
  }
  .chat-whiteboard-card__meta {
    margin-top: 1px;
    font-size: 0.75rem;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .chat-whiteboard-card__actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    margin-top: 0.55rem;
  }
  .chat-whiteboard-card__btn {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    min-height: 32px;
    padding: 0 0.65rem;
    border-radius: 6px;
    font-size: 0.75rem;
    font-weight: 700;
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--line);
  }
  .chat-whiteboard-card__btn:hover {
    color: var(--accent-strong);
    border-color: var(--accent-line);
    background: var(--surface-2);
  }
  .chat-whiteboard-card__btn--primary {
    color: var(--on-accent);
    background: var(--accent);
    border-color: var(--accent);
  }
  .chat-whiteboard-card__btn--primary:hover {
    color: var(--on-accent);
    background: var(--accent-strong);
    border-color: var(--accent-strong);
  }
  .chat-kmsg-actions__btn {
    display: grid;
    place-items: center;
    width: 2rem;
    height: 2rem;
    border-radius: 6px;
    color: var(--muted);
    background: var(--surface);
    border: 1px solid var(--line-soft);
    transition: background-color var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
  }
  .chat-kmsg-actions__btn:hover,
  .chat-kmsg-actions__btn:focus-visible {
    background: var(--surface-2);
    color: var(--text);
  }
  @media (prefers-reduced-motion: reduce) {
    .chat-kmsg-actions__btn { transition: none; }
  }
</style>
