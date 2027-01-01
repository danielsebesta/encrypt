<script lang="ts">
  import Button from '../ui/Button.svelte';
  import Disclosure from '../ui/Disclosure.svelte';
  import FormActions from '../ui/FormActions.svelte';
  import LockIcon from '../ui/LockIcon.svelte';
  import Odometer from '../ui/Odometer.svelte';
  import Icon from '../Icon.svelte';
  import type { IconName } from '../../lib/iconManifest';
  import { dropFiles } from './dropFiles';
  import ToolResult from './ToolResult.svelte';
  import { generatePassphrase } from "../../lib/passphrase";
  import { onMount, onDestroy } from 'svelte';
  import { cubicOut } from 'svelte/easing';
  import { sealPassword } from '../../lib/passwordEnvelope';
  import { encryptData, encryptForRecipients } from '../../lib/fileCrypto';
  import { unlockIdentity, type IdentityKind } from '../../lib/identityVault';
  import { forgetIdentityKeys, type Card, type Identity } from '../../lib/identity';
  import type { Contact } from '../../lib/contacts';
  import { keyErrorText } from '../keys/keysUi';
  import { sendWithUploadPass, uploadFirstParty } from '../../lib/firstPartyUpload';
  import { MAX_SINGLE_UPLOAD_BYTES, FIRST_PARTY_ENVELOPE_LIMIT, SEND_ENVELOPE_LIMIT } from '../../lib/httpLimits';
  import {
    TransferMeter,
    formatBytes,
    formatTransferLine,
    transferRatio,
    type TransferSnapshot,
  } from '../../lib/transferProgress';
  import { plural } from '../../lib/plural';
  import { pixelReveal, showTop } from '../../lib/motion';
  import { t } from '../../lib/t';
  import { checkRoomPassword } from '../../lib/chatRoomSettings';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import { haptic } from '../../lib/haptics';
  import { tick } from 'svelte';
  import { takeSharedContent } from '../../lib/shareTarget';
  import Receipt from '../share/Receipt.svelte';
  import LinkCard from '../share/LinkCard.svelte';
  import SecretLine from '../share/SecretLine.svelte';
  import type { LaterPick } from '../share/ShareLater.svelte';
  import ShareSettings from '../share/ShareSettings.svelte';
  import TwoStepCopy from '../share/TwoStepCopy.svelte';
  import ShareResult from '../share/ShareResult.svelte';
  import { DEFAULT_RETENTION, retentionForUnlock, type Retention } from '../../lib/retention';
  import { formatShareFragment, withShareKey } from '../../lib/shareLink';
  import { encodeShareDrop, shareDropFilename } from '../../lib/shareDrop';
  import { lockTimeSecret, roundTime, type TimeLock } from '../../lib/timelock';

  export let locale = 'en';
  export let dict: Record<string, string>;
  export let appMode = false;
  /** The app opens its own sheet of keys and contacts. */
  export let onkeys: (() => void) | undefined = undefined;
  export let keysOpen = false;

  type Step = 'input' | 'confirm' | 'fallback' | 'processing' | 'result';
  type Protection = 'password' | 'contacts';
  type DeliveryMode = 'auto' | 'link' | 'upload';

  let step: Step = 'input';

  let textInput = '';
  let file: File | null = null;
  let password = '';

  let resultUrl = '';
  let shortUrl = '';
  let localFileUrl = '';
  let localFileName = '';
  let localAt = 0;
  let localShut = false;
  let error = '';
  let resultPassword = '';

  let pendingUploadBytes: Uint8Array | null = null;
  let pendingUploadFilename = '';
  let pendingPayloadPassword = '';
  let pendingUsedStego = false;
  let pendingHosts: HostInfo[] = [];
  let sendInstance: { host: string; country?: string } | null = null;
  let failedSendHosts: string[] = [];
  let resultHasTemporaryUpload = false;
  let progressTitle = '';
  let progressDetail = '';
  let transferSnap: TransferSnapshot | null = null;
  const transferMeter = new TransferMeter();
  let shortenableUrl = '';
  let shortening = false;
  let shortenFailed = false;

  let retention: Retention = DEFAULT_RETENTION;
  let burn = false;
  let sendSeparately = false;
  let resultExpires: number | undefined;
  let resultBurn = false;
  let unlockAt = '';
  let laterPick: LaterPick = 'now';
  let pendingLock: { secret: Uint8Array; lock: TimeLock } | null = null;
  let resultUnlock: number | undefined;
  let dropUrl = '';
  let dropName = '';
  let resultFragment = '';
  let protection: Protection = 'password';
  let recipientIds: string[] = [];
  let includeSelf = true;
  let signFile = true;
  let keyPassword = '';
  let pickerContacts: Contact[] = [];
  let pickerOwn: { kind: IdentityKind; card: Card } | null = null;
  let pendingSigner: Identity | null = null;
  let pendingRecipients: Uint8Array[] = [];
  let pendingForRecipients = false;
  let resultRecipients: string[] = [];
  $: forContacts = protection === 'contacts';
  $: if (forContacts) {
    burn = false;
    unlockAt = '';
    laterPick = 'now';
  }
  $: recipientCount = recipientIds.length + (pickerOwn && includeSelf ? 1 : 0);
  $: unlockMs = unlockAt && Number.isFinite(new Date(unlockAt).getTime()) ? new Date(unlockAt).getTime() : null;
  $: effectiveRetention = retentionForUnlock(retention, unlockMs);
  // Send instances keep files on their own terms, so only shares with the default settings may fall back to them.
  $: sendAllowed = retention === DEFAULT_RETENTION && !burn && !unlockAt;

  const INLINE_LIMIT = 10 * 1024;
  const MAX_FILE = MAX_SINGLE_UPLOAD_BYTES;
  const STEGO_THRESHOLD = 500 * 1024;

  interface HostInfo { id: string; maxBytes: number; }

  const FIRST_PARTY_HOST: HostInfo = { id: 'eclk', maxBytes: FIRST_PARTY_ENVELOPE_LIMIT };
  const SEND_HOST: HostInfo = { id: 'send', maxBytes: SEND_ENVELOPE_LIMIT };

  $: totalFileSize = files.reduce((s, f) => s + f.size, 0);
  $: payloadSize = files.length > 0 ? totalFileSize : new TextEncoder().encode(textInput.trim()).byteLength;
  $: isLarge = payloadSize > INLINE_LIMIT;
  $: isHuge = payloadSize > MAX_FILE;
  $: deliveryMode = (isHuge ? 'local' : isLarge || burn || forContacts ? 'upload' : 'link') as 'local' | 'upload' | 'link';
  $: resultPass = resultPassword || password;
  $: plainUrl = shortUrl || resultUrl;
  $: fullUrl = resultUrl && oneLink && resultPass ? withShareKey(resultUrl, resultPass) : resultUrl;
  $: oneLink = !sendSeparately && !resultRecipients.length;
  $: shareUrlOne = plainUrl && resultPass && !resultRecipients.length ? withShareKey(plainUrl, resultPass) : plainUrl;

  // The real name travels inside the encrypted metadata; the file a user hands to a third-party host should not reveal it.
  function neutralEncName(): string {
    const tag = Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('');
    return `encrypted-${tag}.enc`;
  }

  function useGeneratedPassphrase() {
    password = generatePassphrase();
  }

  const SHOWN_FILES = 4;
  const NAME_TAIL = 9;
  const THUMB_LIMIT = 20 * 1024 * 1024;
  const SIZE_LIMIT = 128_000_000;

  let dragging = false;
  let formEl: HTMLFormElement | undefined;
  let boxEl: HTMLDivElement | undefined;
  let rootEl: HTMLDivElement | undefined;
  let listEl: HTMLUListElement | undefined;
  let textEl: HTMLTextAreaElement | undefined;
  let downloadEl: HTMLAnchorElement | undefined;
  let modKey = locale === 'de' ? 'Strg' : 'Ctrl';
  let files: File[] = [];
  let freshFrom = 0;
  let allShown = false;
  let noThumb = new Set<File>();

  $: file = files.length === 1 && !needsZip ? files[0] : null;
  $: needsZip = files.length > 1;
  $: zipName = needsZip ? (files[0]?.webkitRelativePath?.split('/')[0] || 'files') + '.zip' : '';
  $: hiddenFiles = !allShown && files.length > SHOWN_FILES + 1 ? files.length - SHOWN_FILES : 0;
  $: shownFiles = hiddenFiles ? files.slice(0, SHOWN_FILES) : files;
  $: if (files.length <= SHOWN_FILES) allShown = false;

  const sameFile = (a: File, b: File) => a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;

  // Two files of one name would overwrite each other when the ZIP is unpacked. Pictures pasted one by one are all called image.png.
  function withFreeName(f: File, taken: File[]): File {
    if (!taken.some((k) => k.name === f.name)) return f;
    const dot = f.name.lastIndexOf('.') > 0 ? f.name.lastIndexOf('.') : f.name.length;
    let n = 2;
    const name = () => `${f.name.slice(0, dot)} (${n})${f.name.slice(dot)}`;
    while (taken.some((k) => k.name === name())) n++;
    return new File([f], name(), { type: f.type, lastModified: f.lastModified });
  }

  function addFiles(incoming: FileList | File[]) {
    const arr = Array.from(incoming);
    if (arr.length === 0 || step !== 'input') return;
    void settleHeight(boxEl);
    freshFrom = files.length;
    files = arr.reduce((kept, f) => kept.some((k) => sameFile(k, f)) ? kept : [...kept, withFreeName(f, kept)], files);
  }

  function handleFileChange(e: Event) {
    const target = e.target as HTMLInputElement;
    if (target.files) addFiles(target.files);
    target.value = '';
  }

  async function removeFile(index: number) {
    void settleHeight(boxEl);
    files = files.filter((_, i) => i !== index);
    freshFrom = files.length;
    await tick();
    if (!files.length) textEl?.focus();
    else listEl?.querySelectorAll<HTMLElement>('button[data-remove]')[Math.min(index, shownFiles.length - 1)]?.focus();
  }

  async function showAllFiles() {
    void settleHeight(boxEl);
    freshFrom = SHOWN_FILES;
    allShown = true;
    await tick();
    listEl?.querySelectorAll<HTMLElement>('button[data-remove]')[SHOWN_FILES]?.focus();
  }

  /** The box runs from the height it has now to the one it gets with the next draw. */
  async function settleHeight(node: HTMLElement | undefined, from = node?.offsetHeight ?? 0) {
    await tick();
    if (!node?.isConnected || !from || prefersReducedMotion()) return;
    const to = node.offsetHeight;
    if (Math.abs(to - from) < 2) return;
    node.animate([{ height: `${from}px`, overflow: 'clip' }, { height: `${to}px`, overflow: 'clip' }], { duration: 180, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
  }

  const ARCHIVE = /\.(zip|7z|rar|gz|tgz|tar|xz|zst|bz2)$/i;

  function fileIcon(f: File): IconName {
    const kind = f.type.split('/')[0];
    if (kind === 'image') return 'image';
    if (kind === 'audio') return 'audio-lines';
    if (kind === 'video') return 'video';
    if (ARCHIVE.test(f.name)) return 'package';
    return kind === 'text' || f.type === 'application/pdf' ? 'file-text' : 'file';
  }

  /** Drawn from the file on this device; the address of the picture never leaves the page. */
  function thumbnail(img: HTMLImageElement, f: File) {
    const url = URL.createObjectURL(f);
    img.src = url;
    const reveal = pixelReveal(img);
    return {
      destroy() {
        reveal?.destroy();
        URL.revokeObjectURL(url);
      },
    };
  }

  function handlePaste(e: ClipboardEvent) {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pasted: File[] = [];
    for (const item of items) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) pasted.push(f);
      }
    }
    if (pasted.length > 0) {
      e.preventDefault();
      addFiles(pasted);
    }
  }

  /** A file pasted anywhere on the page lands here, unless another field or dialog should get it. */
  function handlePagePaste(e: ClipboardEvent) {
    const target = e.target as Element | null;
    if (appMode || step !== 'input' || e.defaultPrevented || !formEl?.checkVisibility() || formEl.contains(target)) return;
    if (target?.closest('input, textarea, [contenteditable]') || document.querySelector('dialog[open]')) return;
    handlePaste(e);
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.isComposing) return;
    e.preventDefault();
    if (step === 'input' && !e.repeat) formEl?.requestSubmit();
  }

  /** The empty part of the row under the text belongs to the text. */
  function handleFootPress(e: PointerEvent) {
    if (e.target !== e.currentTarget || !textEl || step !== 'input') return;
    e.preventDefault();
    textEl.focus();
  }

  async function buildZip(entries: File[]): Promise<Uint8Array> {
    const enc = new TextEncoder();
    const centralHeaders: Uint8Array[] = [];
    const localParts: Uint8Array[] = [];
    let offset = 0;

    for (const f of entries) {
      const name = enc.encode(f.webkitRelativePath || f.name);
      const data = new Uint8Array(await f.arrayBuffer());
      const d = new Date(f.lastModified);
      const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
      const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
      const crc = crc32(data);
      const local = new Uint8Array(30 + name.length + data.length);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, name.length, true);
      local.set(name, 30);
      local.set(data, 30 + name.length);
      localParts.push(local);
      const ch = new Uint8Array(46 + name.length);
      const cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, name.length, true);
      cv.setUint32(42, offset, true);
      ch.set(name, 46);
      centralHeaders.push(ch);

      offset += local.length;
    }

    const cdSize = centralHeaders.reduce((s, h) => s + h.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);

    const total = offset + cdSize + 22;
    const zip = new Uint8Array(total);
    let pos = 0;
    for (const p of localParts) { zip.set(p, pos); pos += p.length; }
    for (const h of centralHeaders) { zip.set(h, pos); pos += h.length; }
    zip.set(eocd, pos);
    return zip;
  }

  function crc32(data: Uint8Array): number {
    let crc = ~0;
    for (let i = 0; i < data.length; i++) {
      crc ^= data[i];
      for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0);
    }
    return (~crc) >>> 0;
  }

  function setProgress(title: string, detail = '') {
    progressTitle = title;
    progressDetail = detail;
    if (!title) {
      transferSnap = null;
      transferMeter.reset();
    }
  }

  function showServerBusy() {
    progressDetail = t(dict, 'tools.shareForm.serverBusy');
  }

  function onTransferProgress(loaded: number, total: number) {
    transferSnap = transferMeter.report(loaded, total);
  }

  $: transferLine = transferSnap ? formatTransferLine(dict, t, transferSnap, locale) : '';
  $: transferBar = transferRatio(transferSnap);
  let unlocking = false;
  $: busy = unlocking || step === 'processing';
  const inPercent = (share: number) => new Intl.NumberFormat(locale, { style: 'percent' }).format(share);
  $: percent = transferBar === null ? '' : inPercent(transferBar);
  $: spokenPercent = transferBar !== null && transferBar >= 0.25 ? ` ${inPercent(Math.floor(transferBar * 4) / 4)}` : '';

  const TELL_AFTER_MS = 400;
  let telling = false;
  let tellTimer: ReturnType<typeof setTimeout> | undefined;
  $: tellWhenSlow(busy);

  /** Work that is over in a moment gets a spinner; only longer work is worth words. */
  function tellWhenSlow(working: boolean) {
    clearTimeout(tellTimer);
    telling = false;
    if (working) tellTimer = setTimeout(() => { telling = true; }, TELL_AFTER_MS);
  }

  function base64UrlEncode(bytes: Uint8Array): string {
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  function buildReceiveUrls(fragment: string) {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://encrypt.click';
    return {
      direct: `${origin}/u/#${fragment}`,
      shortenable: `${origin}/u/?p=${encodeURIComponent(fragment)}`,
    };
  }

  async function gzipBytes(input: Uint8Array): Promise<Uint8Array> {
    const stream = new Blob([input]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  $: passwordChecks = checkRoomPassword(password, '');
  $: passwordRules = [
    { ok: passwordChecks.length, label: t(dict, 'common.passwordRuleLength') },
    { ok: passwordChecks.variety, label: t(dict, 'common.passwordRuleVariety') },
    { ok: passwordChecks.strength, label: t(dict, 'common.passwordRuleStrength') },
  ];
  $: shareName = files.length > 1 ? plural(dict, locale, 'common.files', files.length) : files[0]?.name ?? '';
  $: hasContent = files.length > 0 || textInput.trim().length > 0;
  $: sizeText = formatBytes(payloadSize, locale);
  $: void showSize(sizeText, files.length > 0);
  $: sizeNote = files.length
    ? (step === 'input' && totalFileSize < SIZE_LIMIT ? t(dict, 'tools.shareForm.size.limit').replace('{max}', formatBytes(SIZE_LIMIT, locale)) : '')
    : deliveryMode === 'link'
      ? t(dict, 'tools.shareForm.size.link')
      : deliveryMode === 'upload'
        ? t(dict, 'tools.shareForm.size.stored').replace('{time}', t(dict, `tools.shareForm.options.retention${effectiveRetention ?? retention}`))
        : '';
  let sizeShown = '';
  let sizedFiles = false;

  /** The digits of the first file roll up from nothing; later ones roll from the last total. */
  async function showSize(text: string, forFiles: boolean) {
    const first = forFiles && !sizedFiles;
    sizedFiles = forFiles;
    sizeShown = first ? text.replace(/\d/g, '0') : text;
    if (!first) return;
    await tick();
    sizeShown = formatBytes(payloadSize, locale);
  }

  /** Only the word that changes comes in; the ones that stay do not move. */
  function rise(_: Element) {
    return { duration: prefersReducedMotion() ? 0 : 180, easing: cubicOut, css: (p: number) => `opacity: ${p}; transform: translateY(${(1 - p) * 4}px)` };
  }

  let asked = false;
  $: if (hasContent) asked = false;

  $: actionLabel = failure
    ? t(dict, 'tools.shareForm.confirm.retryUploadBtn')
    : t(dict, hasContent && deliveryMode === 'local' ? 'tools.shareForm.encrypt.download' : 'tools.shareForm.encryptAndShare');

  let optionsOpen = false;
  let moreOptionsOpen = false;
  let storageChecked = false;
  let burnUnavailable = false;
  $: if (optionsOpen && !storageChecked) void checkStorage();
  $: if (burnUnavailable) burn = false;

  async function checkStorage() {
    storageChecked = true;
    try {
      const res = await fetch('/upload/status', { cache: 'no-store' });
      const data = await res.json().catch(() => null) as { available?: unknown } | null;
      burnUnavailable = res.ok && data?.available === false;
    } catch {
      burnUnavailable = false;
    }
  }

  let attempted = false;
  let weakOk = false;

  function passwordProblem(value: string, checks: typeof passwordChecks, weak: boolean): string {
    if (!value) return t(dict, 'tools.shareForm.errorPasswordRequired');
    if (!weak && (!checks.length || !checks.variety || !checks.strength)) return t(dict, 'common.passwordWeak');
    return '';
  }

  function unlockProblem(at: string, ms: number | null, mode: typeof deliveryMode, keep: Retention, pick: LaterPick): string {
    if (!at && pick !== 'own') return '';
    if (mode === 'local') return t(dict, 'tools.shareForm.options.unlockLocal');
    if (!at) return t(dict, 'tools.shareForm.options.unlockMissing');
    if (ms === null || ms <= Date.now() + 5000) return t(dict, 'tools.shareForm.options.unlockPast');
    if (mode === 'upload' && !retentionForUnlock(keep, ms)) return t(dict, 'tools.shareForm.options.unlockTooFar');
    return '';
  }

  function recipientProblem(mode: Protection, count: number): string {
    return mode === 'contacts' && count === 0 ? t(dict, 'tools.shareForm.recipients.required') : '';
  }

  $: passwordError = attempted ? passwordProblem(password, passwordChecks, weakOk) : '';
  let keyError = '';
  $: clearKeyError(keyPassword);
  $: recipientError = attempted ? recipientProblem(protection, recipientCount) || keyError : '';
  $: unlockError = attempted ? unlockProblem(unlockAt, unlockMs, deliveryMode, retention, laterPick) : '';

  function clearKeyError(_typed: string) {
    keyError = '';
  }

  let failure: '' | 'lock' | 'other' = '';
  $: clearFailure(textInput, files, unlockAt, protection);

  /** Once anything about the share changes, the old failure says nothing about it any more. */
  function clearFailure(..._changed: unknown[]) {
    failure = '';
    error = '';
  }

  /** The page moves only as far as it must, so what is being sent stays in view with the answer. */
  async function focusAction() {
    await tick();
    const action = rootEl?.querySelector<HTMLElement>('.form-actions .btn, .share-result .btn');
    action?.focus({ preventScroll: true });
    action?.scrollIntoView({ block: 'nearest' });
  }

  function sendWithoutLock() {
    unlockAt = '';
    laterPick = 'now';
    void tick().then(handleEncrypt);
  }

  async function focusEncryptError() {
    if (forContacts) {
      optionsOpen = true;
      moreOptionsOpen = true;
      await tick();
      const target = recipientProblem(protection, recipientCount) ? document.querySelector<HTMLInputElement>('.rp-list input') : document.getElementById('rp-key-password');
      (target ?? document.getElementById('share-text'))?.focus();
      return;
    }
    const unlock = !passwordProblem(password, passwordChecks, weakOk) && !!unlockProblem(unlockAt, unlockMs, deliveryMode, retention, laterPick);
    optionsOpen = true;
    moreOptionsOpen = true;
    await tick();
    document.getElementById(unlock ? 'share-unlock' : 'share-pass')?.focus();
  }

  let sealFrom = '';

  async function goToResult() {
    // A message inside the link is stored nowhere until the sender asks for a short link.
    if (resultHasTemporaryUpload && shortenableUrl && !shortUrl) {
      await requestShortUrl(shortenableUrl);
      shortenFailed = !shortUrl;
    }
    step = 'result';
    haptic('success');
    sealFrom = files.length ? files[0].name : textInput;
    await tick();
  }

  /** The logo in the header closes its lock. The event says that something was sealed, never what. */
  function tellSealed() {
    document.dispatchEvent(new CustomEvent('encrypt:sealed'));
  }

  /** The link takes the place of what was written, in the same panel. */
  async function showResult() {
    const from = rootEl?.offsetHeight;
    await goToResult();
    tellSealed();
    void settleHeight(rootEl, from);
    rootEl?.querySelector<HTMLElement>('[data-handoff-copy], button')?.focus({ preventScroll: true });
    showTop(rootEl?.firstElementChild);
  }

  async function handleEncrypt() {
    if (step !== 'input') return;
    error = '';
    failure = '';
    if (!hasContent) {
      asked = true;
      textEl?.focus();
      return;
    }
    resultUrl = '';
    shortUrl = '';
    resultHasTemporaryUpload = false;
    sendInstance = null;
    failedSendHosts = [];
    setProgress('', '');

    attempted = true;
    resultRecipients = [];
    pendingForRecipients = forContacts;
    if (forContacts) {
      if (recipientProblem(protection, recipientCount)) {
        await focusEncryptError();
        return;
      }
      unlocking = true;
      const prepared = await prepareRecipients().finally(() => { unlocking = false; });
      if (!prepared) {
        // Only a mistyped key password has a field to go back to.
        if (keyError) await focusEncryptError();
        else await focusAction();
        return;
      }
    } else if (passwordProblem(password, passwordChecks, weakOk) || unlockProblem(unlockAt, unlockMs, deliveryMode, retention, laterPick)) {
      await focusEncryptError();
      return;
    }
    const locking = !forContacts && unlockAt !== '';

    step = 'processing';

    try {
      pendingLock = null;
      if (locking && unlockMs !== null) {
        setProgress(t(dict, 'tools.shareForm.progressLockingTitle'), t(dict, 'tools.shareForm.progressDetail'));
        pendingLock = await lockTimeSecret(unlockMs).catch(() => { failure = 'lock'; throw new Error(t(dict, 'tools.shareForm.options.lockFailed')); });
      }
      if (deliveryMode === 'local') {
        await encryptLocal();
        await goToConfirm();
        tellSealed();
        if (!appMode) downloadEl?.click();
      } else if (deliveryMode === 'link') {
        await encryptInline();
        await showResult();
      } else {
        await prepareUpload();
        await uploadToHosts(firstPartyHosts());
      }
    } catch (e: any) {
      // What the browser says about a file or its memory is in English and helps nobody.
      const own = e instanceof Error && !(e instanceof TypeError) && !(e instanceof RangeError) && e.message;
      error = own || t(dict, 'tools.shareForm.errorEncryptionFailed');
      failure ||= 'other';
      step = 'input';
      await focusAction();
    }
  }

  let offline = false;

  async function goToConfirm() {
    offline = navigator.onLine === false;
    const from = rootEl?.offsetHeight;
    step = 'confirm';
    await focusAction();
    if (deliveryMode !== 'local') return;
    localShut = true;
    void settleHeight(rootEl, from);
    showTop(rootEl?.firstElementChild);
  }

  // The passkey prompt has to be the first await after the click, so the key is opened before anything else runs.
  async function prepareRecipients(): Promise<boolean> {
    forgetIdentityKeys(pendingSigner);
    pendingSigner = null;
    const own = pickerOwn;
    if (own && signFile) {
      if (own.kind === 'password' && !keyPassword) {
        keyError = t(dict, 'common.error.password');
        return false;
      }
      const unlocked = await unlockIdentity(own.kind === 'password' ? keyPassword : undefined);
      if ('error' in unlocked) {
        const message = keyErrorText(dict, unlocked.error);
        if (own.kind === 'password') keyError = message;
        else {
          failure = 'other';
          error = message;
        }
        return false;
      }
      unlocked.identity.kemSecret.fill(0);
      pendingSigner = unlocked.identity;
    }
    const chosen = pickerContacts.filter((c) => recipientIds.includes(c.id));
    pendingRecipients = [...chosen.map((c) => c.card.kemPub), ...(own && includeSelf ? [own.card.kemPub] : [])];
    resultRecipients = [...chosen.map((c) => c.name), ...(own && includeSelf ? [t(dict, 'tools.shareForm.recipients.you')] : [])];
    return true;
  }

  async function sealContent(buffer: Uint8Array, filename: string, timeSecret?: Uint8Array): Promise<Uint8Array> {
    if (!pendingForRecipients) return encryptData(buffer, password, filename, timeSecret);
    try {
      return await encryptForRecipients(buffer, pendingRecipients, pendingSigner, filename);
    } finally {
      forgetIdentityKeys(pendingSigner);
      pendingSigner = null;
    }
  }

  const firstPartyHosts = () => pendingHosts.filter(h => h.id === 'eclk');
  const sendHosts = () => pendingHosts.filter(h => h.id === 'send');

  /** The person said no to the check before the upload. That is not a failure, and nothing else is tried. */
  class CalledOff extends Error {}

  // Send is run by third parties, so it is only used after the sender agrees to a specific instance.
  async function uploadToHosts(hosts: HostInfo[]) {
    try {
      await uploadAndBuildLink(hosts);
      await showResult();
      return;
    } catch (e) {
      if (e instanceof CalledOff) {
        pendingUploadBytes = null;
        step = 'input';
        await focusAction();
        return;
      }
    }

    const failedHost = hosts.some(h => h.id === 'send') ? sendInstance?.host : undefined;
    if (failedHost) failedSendHosts = [...failedSendHosts, failedHost];
    if (sendAllowed && sendHosts().length > 0 && await pickSendInstance()) {
      error = failedHost ? t(dict, 'tools.shareForm.fallback.failed').replace('{host}', failedHost) : '';
      step = 'fallback';
      await focusAction();
      return;
    }
    await goToConfirm();
  }

  async function pickSendInstance(): Promise<boolean> {
    sendInstance = null;
    try {
      const params = new URLSearchParams({ size: String(pendingUploadBytes?.length ?? 0), exclude: failedSendHosts.join(',') });
      const res = await fetch(`/api/send/upload?${params}`);
      const data = await res.json().catch(() => null) as any;
      if (res.ok && typeof data?.instance?.host === 'string') {
        sendInstance = { host: data.instance.host, country: data.instance.country };
        return true;
      }
    } catch {}
    return false;
  }

  function countryName(code?: string): string {
    if (!code) return '';
    try {
      return new Intl.DisplayNames([locale], { type: 'region' }).of(code) ?? code;
    } catch {
      return code;
    }
  }

  $: fallbackBody = t(dict, 'tools.shareForm.fallback.body').split('{server}');

  function edit() {
    step = 'input';
    void tick().then(() => (textEl ?? listEl?.querySelector<HTMLElement>('button[data-remove]'))?.focus());
  }

  async function confirmUpload() {
    step = 'processing';
    error = '';
    await uploadToHosts(firstPartyHosts());
  }

  async function uploadToSend() {
    step = 'processing';
    error = '';
    await uploadToHosts(sendHosts());
  }

  async function resolvePayload(): Promise<{ buffer: Uint8Array; filename: string }> {
    if (needsZip) {
      setProgress(t(dict, 'tools.shareForm.progressZipTitle'), t(dict, 'tools.shareForm.progressDetail'));
      const buffer = await buildZip(files);
      const filename = zipName;
      return { buffer, filename };
    }
    if (files.length === 1) {
      const f = files[0];
      const buffer = new Uint8Array(await f.arrayBuffer());
      return { buffer, filename: f.name };
    }
    return { buffer: new TextEncoder().encode(textInput.trim()), filename: 'message.txt' };
  }

  async function encryptLocal() {
    if (files.length === 0) throw new Error(t(dict, 'tools.shareForm.errorNoFileSelected'));
    const encryptionPassword = pendingForRecipients ? '' : password;
    const { buffer, filename } = await resolvePayload();
    setProgress(t(dict, 'tools.shareForm.progressEncryptingTitle'), t(dict, 'tools.shareForm.progressDetail'));

    if (pendingLock) throw new Error(t(dict, 'tools.shareForm.options.unlockLocal'));
    const encrypted = await sealContent(buffer, filename);

    const blob = new Blob([encrypted], { type: 'application/octet-stream' });
    localFileName = neutralEncName();
    localAt = Date.now();
    localShut = false;
    if (localFileUrl) URL.revokeObjectURL(localFileUrl);
    localFileUrl = URL.createObjectURL(blob);

    pendingHosts = [];
    pendingUploadBytes = null;
    pendingPayloadPassword = '';
    resultPassword = encryptionPassword;
    resultHasTemporaryUpload = false;
  }

  async function encryptInline() {
    const encryptionPassword = password;
    setProgress(t(dict, 'tools.shareForm.progressPreparingTitle'), t(dict, 'tools.shareForm.progressDetail'));
    let payload: any;
    if (files.length > 0) {
      const { buffer: bytes, filename } = await resolvePayload();
      const b64 = btoa(String.fromCharCode(...bytes));
      payload = { v: 2, mode: 'inline', kind: 'file', name: filename, type: 'application/octet-stream', data: b64 };
    } else {
      payload = { v: 2, mode: 'inline', kind: 'text', text: textInput.trim() };
    }

    setProgress(t(dict, 'tools.shareForm.progressEncryptingTitle'), t(dict, 'tools.shareForm.progressDetail'));
    const json = JSON.stringify(payload);
    const jsonBytes = new TextEncoder().encode(json);
    const compressed = await gzipBytes(jsonBytes);
    // The gzip bytes go into the envelope directly; the old v1 path wrapped them in a base64 string first, which
    // cost a third of the fragment for nothing. The receiver tells the layouts apart by the gzip magic.
    const encrypted = await sealPassword(compressed, encryptionPassword, { timeSecret: pendingLock?.secret });
    const encoded = base64UrlEncode(encrypted);

    const fragment = formatShareFragment({ payload: encoded, lock: pendingLock?.lock });
    const urls = buildReceiveUrls(fragment);
    resultUrl = urls.direct;
    resultPassword = encryptionPassword;
    shortenableUrl = urls.shortenable;
    resultHasTemporaryUpload = false;
    resultExpires = undefined;
    resultBurn = false;
    resultUnlock = pendingLock ? roundTime(pendingLock.lock.round) : undefined;
    setDropFromFragment(fragment);
  }

  async function prepareUpload() {
    const encryptionPassword = pendingForRecipients ? '' : password;
    pendingUploadBytes = null;

    setProgress(t(dict, 'tools.shareForm.progressPreparingTitle'), t(dict, 'tools.shareForm.progressDetail'));
    const { buffer, filename } = files.length > 0
      ? await resolvePayload()
      : { buffer: new TextEncoder().encode(textInput.trim()), filename: 'message.txt' };

    setProgress(t(dict, 'tools.shareForm.progressEncryptingTitle'), t(dict, 'tools.shareForm.progressDetail'));
    const encrypted = await sealContent(buffer, filename, pendingLock?.secret);

    let usedStego = false;
    if (encrypted.length <= STEGO_THRESHOLD) {
      const { createStegoImage } = await import('../../lib/pngSteganography');
      pendingUploadBytes = await createStegoImage(encrypted);
      pendingUploadFilename = 'share.png';
      usedStego = true;
    } else {
      pendingUploadBytes = encrypted;
      pendingUploadFilename = 'share.bin';
    }
    pendingUsedStego = usedStego;
    pendingPayloadPassword = encryptionPassword;
    resultPassword = encryptionPassword;

    if (localFileUrl) URL.revokeObjectURL(localFileUrl);
    localFileUrl = '';
    if (!pendingLock) {
      localFileName = neutralEncName();
      localFileUrl = URL.createObjectURL(new Blob([encrypted as BlobPart], { type: 'application/octet-stream' }));
    }

    const firstPartyEligible = pendingUploadBytes!.length <= FIRST_PARTY_HOST.maxBytes ? [FIRST_PARTY_HOST] : [];
    const sendEligible = pendingUploadBytes!.length <= SEND_HOST.maxBytes ? [SEND_HOST] : [];
    pendingHosts = [...firstPartyEligible, ...sendEligible];
  }

  async function uploadAndBuildLink(hosts: HostInfo[]) {
    const encryptionPassword = pendingPayloadPassword || password;
    const usedStego = pendingUsedStego;
    transferMeter.reset();
    transferSnap = null;
    setProgress(t(dict, 'tools.shareForm.progressSendingTitle'), t(dict, 'tools.shareForm.progressSendingDetail'));
    const uploadUrls: string[] = [];
    let calledOff = false;
    let expires: number | undefined;
    let burned = false;
    const kept = pendingLock ? retentionForUnlock(retention, roundTime(pendingLock.lock.round)) ?? retention : retention;

    if (!pendingUploadBytes) throw new Error(t(dict, 'tools.shareForm.errorNoEncryptedData'));
    const uploadBytes = pendingUploadBytes;
    const uploadFilename = pendingUploadFilename;

    async function tryUploadHost(host: HostInfo): Promise<string | null> {
      try {
        transferMeter.reset();
        if (host.id === 'eclk') {
          const uploaded = await uploadFirstParty(uploadBytes, dict, {
            retention: kept,
            burn,
            onProgress: onTransferProgress,
            onWait: showServerBusy,
            onCalledOff: () => { calledOff = true; },
          });
          if (uploaded?.expires) expires = Math.floor(uploaded.expires / 1000);
          burned = uploaded?.burn ?? false;
          return uploaded?.url ?? null;
        }

        const { prepareSendUpload } = await import('../../lib/sendClient');
        const prepared = await prepareSendUpload(uploadBytes, uploadFilename, uploadFilename.endsWith('.png') ? 'image/png' : 'application/octet-stream');
        const res = await sendWithUploadPass('/api/send/upload', {
          method: 'POST',
          body: prepared.encryptedBytes,
          headers: {
            'X-Send-Metadata': prepared.metadataB64,
            'X-Send-Auth': prepared.authHeader,
            ...(sendInstance ? { 'X-Send-Instance': sendInstance.host } : {}),
          },
        }, dict, onTransferProgress, showServerBusy);
        if (res.status === 428) calledOff = true;
        const data = await res.json().catch(() => null) as any;
        const result = data?.results?.[0];
        if (!res.ok || !result?.url) {
          return null;
        }
        return `${result.url}#${prepared.secretB64}`;
      } catch { return null; }
    }

    for (const host of hosts) {
      const url = await tryUploadHost(host);
      if (url) uploadUrls.push(url);
      if (url || calledOff) break;
    }
    if (calledOff) throw new CalledOff();
    if (uploadUrls.length === 0) {
      throw new Error('No host took the upload');
    }
    pendingUploadBytes = null;

    transferSnap = null;
    setProgress(t(dict, 'tools.shareForm.progressLinkTitle'));
    if (pendingForRecipients) {
      const listed = await gzipBytes(new TextEncoder().encode(JSON.stringify({ v: 3, mode: 'recipients', urls: uploadUrls, stego: usedStego })));
      const fragment = formatShareFragment({ payload: base64UrlEncode(listed), expires, recipients: true });
      const urls = buildReceiveUrls(fragment);
      resultUrl = urls.direct;
      resultPassword = '';
      shortenableUrl = uploadUrls.some((url) => url.includes('#')) ? '' : urls.shortenable;
      resultHasTemporaryUpload = true;
      resultExpires = expires;
      resultBurn = false;
      resultUnlock = undefined;
      setDropFromFragment(fragment);
      return;
    }

    const linkPayload = { v: 2, mode: 'upload', urls: uploadUrls, stego: usedStego };
    const payloadJson = JSON.stringify(linkPayload);
    const payloadBytes = new TextEncoder().encode(payloadJson);
    const compressed = await gzipBytes(payloadBytes);
    const encPayload = await sealPassword(compressed, encryptionPassword, { timeSecret: pendingLock?.secret });
    const encoded = base64UrlEncode(encPayload);

    const fragment = formatShareFragment({ payload: encoded, expires, burn: burned, lock: pendingLock?.lock });
    const urls = buildReceiveUrls(fragment);
    resultUrl = urls.direct;
    resultPassword = encryptionPassword;
    shortenableUrl = urls.shortenable;
    resultHasTemporaryUpload = true;
    resultExpires = expires;
    resultBurn = burned;
    resultUnlock = pendingLock ? roundTime(pendingLock.lock.round) : undefined;
    setDropFromFragment(fragment);

    pendingPayloadPassword = '';
  }

  function setDropFromFragment(fragment: string) {
    resultFragment = fragment;
    if (dropUrl) URL.revokeObjectURL(dropUrl);
    dropUrl = '';
    dropName = '';
    try {
      const body = encodeShareDrop(fragment);
      dropName = shareDropFilename();
      dropUrl = URL.createObjectURL(new Blob([body], { type: 'application/json' }));
    } catch {}
  }

  async function shortenLink(): Promise<void> {
    const url = shortenableUrl;
    if (!url || shortening) return;
    shortening = true;
    shortenFailed = false;
    await requestShortUrl(url);
    if (shortenableUrl !== url) return;
    shortening = false;
    shortenFailed = !shortUrl;
  }

  async function requestShortUrl(url: string): Promise<void> {
    for (let attempt = 0; attempt < 2 && shortenableUrl === url; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      try {
        const res = await fetch('/api/shorten', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url }),
          signal: controller.signal,
        });
        const data = (await res.json().catch(() => null)) as { shorturl?: unknown } | null;
        if (res.ok && typeof data?.shorturl === 'string') {
          if (shortenableUrl === url) shortUrl = data.shorturl;
          return;
        }
      } catch {} finally {
        clearTimeout(timer);
      }
    }
  }

  async function reset() {
    step = 'input';
    attempted = false;
    weakOk = false;
    asked = false;
    failure = '';
    textInput = files.length ? textInput : '';
    files = [];
    useGeneratedPassphrase();
    resultUrl = '';
    shortUrl = '';
    shortenableUrl = '';
    shortening = false;
    shortenFailed = false;
    error = '';
    resultPassword = '';
    pendingPayloadPassword = '';
    resultHasTemporaryUpload = false;
    retention = DEFAULT_RETENTION;
    burn = false;
    sendSeparately = false;
    resultExpires = undefined;
    resultBurn = false;
    unlockAt = '';
    laterPick = 'now';
    pendingLock = null;
    resultUnlock = undefined;
    resultFragment = '';
    resultRecipients = [];
    pendingRecipients = [];
    forgetIdentityKeys(pendingSigner);
    pendingSigner = null;
    keyPassword = '';
    if (dropUrl) URL.revokeObjectURL(dropUrl);
    dropUrl = '';
    dropName = '';
    setProgress('', '');
    if (localFileUrl) URL.revokeObjectURL(localFileUrl);
    localFileUrl = '';
    localFileName = '';
    await tick();
    document.getElementById('share-text')?.focus();
  }

  onMount(() => {
    if (/Mac|iPhone|iPad/.test(navigator.platform)) modKey = '⌘';
    useGeneratedPassphrase();
    // Somebody may have been faster than the script.
    const early = rootEl?.querySelector<HTMLInputElement>('#share-file');
    if (early?.files?.length) {
      addFiles(early.files);
      early.value = '';
    }
    void takeSharedContent().then((shared) => {
      if (shared?.files.length) addFiles(shared.files);
      else if (shared) textInput = shared.text;
    });
  });

  function ueBeforeUnload(e: BeforeUnloadEvent) {
    e.preventDefault();
    e.returnValue = '';
  }

  $: if (typeof window !== 'undefined') {
    if (step === 'processing') window.addEventListener('beforeunload', ueBeforeUnload);
    else window.removeEventListener('beforeunload', ueBeforeUnload);
  }

  onDestroy(() => {
    if (typeof window !== 'undefined') window.removeEventListener('beforeunload', ueBeforeUnload);
    transferMeter.dispose();
    clearTimeout(tellTimer);
  });
</script>
<svelte:window on:paste={handlePagePaste} />

{#snippet fileRow(f: File, i: number)}
  <li class="file-chip--enter" style:--i={Math.min(Math.max(i - freshFrom, 0), 3)}>
    <div class="person">
      <span class="icon-tile composer__file-tile">
        {#if f.type.startsWith('image/') && f.size <= THUMB_LIMIT && !noThumb.has(f)}
          <img alt="" use:thumbnail={f} on:error={() => { noThumb = new Set(noThumb).add(f); }} />
        {:else}
          <Icon name={fileIcon(f)} size={20} />
        {/if}
      </span>
      <span class="person__text">
        <span class="person__name file-name" title={f.name}><span class="file-name__head">{f.name.slice(0, -NAME_TAIL)}</span><span class="file-name__tail">{f.name.slice(-NAME_TAIL)}</span></span>
        <span class="person__sub font-mono">{formatBytes(f.size, locale)}</span>
      </span>
      {#if step === 'input'}
        <button type="button" class="btn-ghost btn-sm btn-icon" data-remove aria-label="{t(dict, 'tools.shareForm.remove')}: {f.name}" title={t(dict, 'tools.shareForm.remove')} on:click={() => removeFile(i)}><Icon name="x" /></button>
      {/if}
    </div>
  </li>
{/snippet}

{#snippet byHand()}
  <p class="hint">{t(dict, 'tools.shareForm.confirm.manualUploadHint')}</p>
  <p class="flex flex-wrap gap-x-4 gap-y-1 text-sm">
    <a href="https://github.com/timvisee/send-instances/blob/master/README.md#instances" target="_blank" rel="noopener noreferrer" class="link">{t(dict, 'tools.shareForm.confirm.sendInstances')}</a>
    <a href="https://swisstransfer.com" target="_blank" rel="noopener noreferrer" class="link">{t(dict, 'tools.shareForm.confirm.swissTransfer')}</a>
    <a href="/u" class="link">{t(dict, 'tools.shareForm.confirm.decryptPath')}</a>
  </p>
{/snippet}

{#snippet bySelf()}
  {#if localFileUrl}
    <Disclosure title={t(dict, 'tools.shareForm.confirm.howTitle')} bodyClass="grid gap-3">
      {@render byHand()}
      {#if deliveryMode !== 'local'}{@render sealedPassword()}{/if}
    </Disclosure>
  {/if}
{/snippet}

{#snippet sealedPassword()}
  {#if resultPassword}<ToolResult {dict} id="share-local-password" label={t(dict, 'tools.shareForm.passwordLabel')} text={resultPassword}>{#snippet output()}<SecretLine {dict} value={resultPassword} open />{/snippet}</ToolResult>{/if}
{/snippet}

{#snippet sealedLead()}
  <span class="icon-tile icon-tile--accent"><LockIcon locked={localShut} size={20} /></span>
{/snippet}

{#snippet sealedReceipt()}
  <Receipt {dict} {locale} name={shareName} size={payloadSize} at={localAt} lead={sealedLead} />
{/snippet}

{#snippet sealedFile()}
  <div class="share-result">
    <p class="sr-only" role="status">{t(dict, 'tools.shareForm.confirm.title')}</p>
    {#if appMode}
      {@render sealedReceipt()}
      <div class="grid gap-2">
        {@render download('btn btn-block')}
        <p class="hint font-mono">{localFileName}</p>
      </div>
      <p class="hint">{t(dict, 'tools.shareForm.confirm.subtitle')}</p>
      {@render sealedPassword()}
      {@render bySelf()}
    {:else}
      <LinkCard closing>
        <div>
          <h2 class="link-card__title">{t(dict, 'tools.shareForm.confirm.title')}</h2>
          <p class="link-card__text"><span class="inline-block">{t(dict, 'tools.shareForm.confirm.downloading')}</span> {t(dict, 'tools.shareForm.confirm.subtitle')}</p>
        </div>
        {#if resultPassword}
          <TwoStepCopy {dict} password={resultPassword} shown doneNote={t(dict, 'tools.shareForm.confirm.both')} first={{ icon: 'download', text: t(dict, 'tools.shareForm.confirm.downloadAgain'), done: true, ticked: false, run: () => downloadEl?.click() }} />
          <a href={localFileUrl} download={localFileName} class="hidden" aria-hidden="true" tabindex="-1" bind:this={downloadEl}>{localFileName}</a>
        {:else}
          {@render download('btn btn-block')}
        {/if}
      </LinkCard>
      <Disclosure title={t(dict, 'tools.shareForm.result.moreTitle')} bodyClass="share-result__more">
        {@render sealedReceipt()}
        <p class="hint font-mono">{localFileName}</p>
        {@render byHand()}
      </Disclosure>
    {/if}
    <div class="share-result__next">
      <button type="button" class={appMode ? 'app-sheet-btn app-sheet-btn--tonal w-full' : 'btn-secondary'} on:click={reset}><Icon name="plus" />{t(dict, 'tools.shareForm.encryptAnother')}</button>
      <button type="button" class="btn-ghost" on:click={edit}><Icon name="pencil" />{t(dict, 'tools.shareForm.edit')}</button>
    </div>
  </div>
{/snippet}

{#snippet download(variant: 'btn btn-block' | 'btn-secondary')}
  <a href={localFileUrl} download={localFileName} class={variant} bind:this={downloadEl}><Icon name="download" />{t(dict, 'tools.shareForm.confirm.downloadBtn')}</a>
{/snippet}

<div class="text-left" bind:this={rootEl}>
  {#if step === 'result'}
    {@render ready()}
  {:else if step === 'confirm' && deliveryMode === 'local'}
    {@render sealedFile()}
  {:else}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <form class="stack share-form__panes" bind:this={formEl} method="dialog" novalidate on:submit|preventDefault={handleEncrypt} on:paste={handlePaste} on:keydown={handleKeydown}>
      <div class={appMode ? 'contents' : 'stack share-form__send'}>
        <div class="grid gap-2">
          <div class="composer" class:composer--still={step !== 'input'} bind:this={boxEl} use:dropFiles={{ page: true, onkind: (kind) => { dragging = kind !== null; } }}>
            {#if files.length > 0}
              <ul class="composer__files" bind:this={listEl}>
                {#each shownFiles as f, i (f)}{@render fileRow(f, i)}{/each}
                {#if hiddenFiles}
                  <li class="composer__file-more"><button type="button" class="btn-ghost btn-sm flush-start" on:click={showAllFiles}>{plural(dict, locale, 'tools.shareForm.files.more', hiddenFiles)}</button></li>
                {/if}
              </ul>
            {:else}
              <label class="sr-only" for="share-text">{t(dict, 'tools.shareForm.messageLabel')}</label>
              <textarea
                id="share-text"
                class="composer__text"
                bind:this={textEl}
                bind:value={textInput}
                readonly={step !== 'input'}
                placeholder={t(dict, 'tools.shareForm.composerPlaceholder')}
                aria-describedby={asked ? 'share-empty-hint' : undefined}
                spellcheck="false"
                autocomplete="off"
                autocapitalize="off"
              ></textarea>
            {/if}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div class="composer__foot" class:composer__foot--row={!appMode} class:composer__foot--zone={!appMode && !hasContent && step === 'input'} on:pointerdown={handleFootPress}>
              {#if busy}
                {#if transferLine}<span class="composer__foot-transfer swap-in"><span class="composer__drop">{progressDetail}</span><span class="font-mono tabular-nums">{transferLine}</span></span>
                {:else}{#key progressDetail}<span class="composer__foot-line swap-in">{progressDetail}</span>{/key}{/if}
              {:else}
                {#if step === 'input' && !appMode}
                  <label class="composer__add" class:composer__add--zone={!hasContent} for="share-file">
                    <span class="composer__add-tile"><Icon name={files.length ? 'plus' : 'upload'} size={20} /></span>
                    <span class="composer__add-words">
                      <span>{t(dict, files.length ? 'tools.shareForm.attachMore' : 'tools.shareForm.attach')}</span>
                      {#if !hasContent}
                        <span class="composer__add-hint composer__add-hint--mouse">{t(dict, 'tools.shareForm.dropHint').replace('{key}', modKey === '⌘' ? '⌘V' : `${modKey}+V`)}</span>
                        <span class="composer__add-hint composer__add-hint--touch">{t(dict, 'tools.shareForm.attachWhat')}</span>
                      {/if}
                    </span>
                  </label>
                {:else if step === 'input'}
                  <label class="btn-secondary btn-sm composer__attach" for="share-file"><Icon name={files.length ? 'plus' : 'upload'} />{#key files.length > 0}<span class:swap-in={files.length > 0}>{t(dict, files.length ? 'tools.shareForm.attachMore' : 'app.files.choose')}</span>{/key}</label>
                {:else}
                  <button type="button" class="btn-secondary btn-sm shrink-0" on:click={edit}><Icon name="pencil" />{t(dict, 'tools.shareForm.edit')}</button>
                {/if}
                {#if hasContent && (appMode || files.length) && (sizeNote || files.length !== 1)}
                  <span class="composer__foot-size" class:composer__foot-size--one={files.length === 1}><Odometer text={sizeShown} />{#if sizeNote}<span class="composer__drop">{sizeNote}</span>{/if}</span>
                {:else if !appMode && hasContent && step === 'input'}
                  <kbd class="composer__drop composer__foot-key" aria-hidden="true">{modKey}{modKey === '⌘' ? '' : ' '}Enter</kbd>
                {:else if !hasContent}
                  <span id="share-empty-hint" class={asked ? 'composer__foot-answer swap-in' : 'sr-only'}>{t(dict, 'tools.shareForm.errorEnterMessageOrFile')}</span>
                {/if}
              {/if}
            </div>
            <input id="share-file" type="file" multiple class="sr-only" disabled={step !== 'input'} aria-label={t(dict, files.length ? 'tools.shareForm.attachMore' : 'tools.shareForm.attach')} on:change={handleFileChange} />
            {#if dragging && step === 'input'}
              <div class="composer__drop-here"><Icon name="file" size={20} />{t(dict, 'tools.shareForm.dropHere')}</div>
            {/if}
          </div>
          {#if files.length && step === 'input' && (needsZip || textInput.trim())}
            <p class="hint text-pretty">{[needsZip && t(dict, 'tools.shareForm.files.zip'), textInput.trim() && t(dict, needsZip ? 'tools.shareForm.files.textKeptMany' : 'tools.shareForm.files.textKept')].filter(Boolean).join(' ')}</p>
          {/if}
        </div>

        {#if step === 'confirm'}
          <div class="status status--error" role="alert">
            <div>
              <p class="status__title">{t(dict, offline ? 'tools.shareForm.confirm.offlineTitle' : 'tools.shareForm.confirm.failedTitle')}</p>
              <p>{t(dict, localFileUrl ? 'tools.shareForm.confirm.failedText' : 'tools.shareForm.confirm.failedTextLocked')}</p>
            </div>
          </div>
          <div class="grid gap-2">
            <FormActions>
              {#if localFileUrl}{@render download('btn-secondary')}{/if}
              {#if pendingHosts.length > 0}<button class="btn" type="button" on:click={confirmUpload}>{t(dict, 'tools.shareForm.confirm.retryUploadBtn')}</button>{/if}
            </FormActions>
            {#if localFileUrl}<p class="hint font-mono">{localFileName}</p>{/if}
          </div>
          {@render bySelf()}

        {:else if step === 'fallback'}
          <div class="status status--warn" role="alert">
            <div>
              <p class="status__title">{error || t(dict, 'tools.shareForm.fallback.title')}</p>
              <p>{fallbackBody[0]}{#if sendInstance}<a href="https://{sendInstance.host}" target="_blank" rel="noopener noreferrer" class="link text-current">{sendInstance.host}</a>{#if sendInstance.country}{' '}({countryName(sendInstance.country)}){/if}{/if}{fallbackBody[1] ?? ''}</p>
            </div>
          </div>
          <div class="grid gap-2">
            <FormActions>
              {#if localFileUrl}{@render download('btn-secondary')}{/if}
              <button class="btn" type="button" on:click={uploadToSend}>{t(dict, 'tools.shareForm.fallback.uploadBtn')}</button>
            </FormActions>
            <p class="hint">{t(dict, 'tools.shareForm.fallback.availability')}</p>
          </div>
          {@render bySelf()}

        {:else}
          {#if hasContent && isHuge}
            <div class="status">
              <div>
                <p class="status__title">{t(dict, 'tools.shareForm.largeNotice.title')}</p>
                <p>{t(dict, 'tools.shareForm.largeNotice.desc')}</p>
              </div>
            </div>
          {/if}

          {#if error}
            <p class="status status--error" role="alert">{error}</p>
          {/if}

          <FormActions>
            {#if failure === 'lock'}
              <button type="button" class="btn-secondary" on:click={sendWithoutLock}>{t(dict, 'tools.shareForm.encrypt.withoutLock')}</button>
            {/if}
            <Button
              type="submit"
              {busy}
              progress={busy && telling ? transferBar ?? 0 : undefined}
              disabled={appMode && !hasContent}
              data-waiting={!hasContent || undefined}
              aria-describedby={hasContent ? undefined : 'share-empty-hint'}
              aria-keyshortcuts="Control+Enter Meta+Enter"
            >
              {#if busy && telling}
                {#if transferBar === null}<span class="spinner" aria-hidden="true"></span>{/if}<span>{progressTitle}{percent && ` ${percent}`}</span>
              {:else}
                <span>{#each actionLabel.split(' ') as word, i (i)}{#if i}{' '}{/if}{#key word}<span class="inline-block" in:rise|global>{word}</span>{/key}{/each}</span>
              {/if}
            </Button>
          </FormActions>
          <span class="sr-only" role="status">{busy ? progressTitle + spokenPercent : ''}</span>
        {/if}
      </div>
      {#if step !== 'confirm' && step !== 'fallback'}
        <div class="grid grid-cols-1" inert={busy}>{@render settings()}</div>
      {/if}
    </form>
  {/if}
</div>

{#snippet settings()}
  <ShareSettings
    {dict}
    {appMode}
    sample={files[0]?.name ?? textInput}
    filed={files.length > 0}
    bind:open={optionsOpen}
    bind:moreOpen={moreOptionsOpen}
    mode={deliveryMode}
    {burnUnavailable}
    bind:retention
    {effectiveRetention}
    bind:burn
    bind:unlockAt
    {unlockError}
    bind:separate={sendSeparately}
    bind:protection
    bind:password
    bind:laterPick
    {passwordRules}
    {passwordError}
    bind:weakOk
    bind:recipientIds
    bind:includeSelf
    bind:sign={signFile}
    bind:keyPassword
    bind:contacts={pickerContacts}
    bind:own={pickerOwn}
    {recipientError}
    {onkeys}
    {keysOpen}
  />
{/snippet}

{#snippet ready()}
  <ShareResult
    {dict}
    {locale}
    {appMode}
    urls={{ one: shareUrlOne, plain: plainUrl, short: shortUrl, full: fullUrl }}
    password={resultRecipients.length ? '' : resultPass}
    recipients={resultRecipients}
    bind:separate={sendSeparately}
    {sealFrom}
    name={shareName}
    size={payloadSize}
    facts={{ expires: resultExpires, burn: resultBurn, unlock: resultUnlock, stored: resultHasTemporaryUpload }}
    drop={{ url: dropUrl, name: dropName }}
    shorten={{ available: !!shortenableUrl, busy: shortening, failed: shortenFailed }}
    onshorten={shortenLink}
    onreset={reset}
  />
{/snippet}
