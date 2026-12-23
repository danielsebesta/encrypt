<script lang="ts">
  import { QR_COLORS } from '../../lib/qrColors';
  import Icon from '../Icon.svelte';
  import { generatePassphrase } from "../../lib/passphrase";
  import { onMount, onDestroy } from 'svelte';
  import { sealPassword } from '../../lib/passwordEnvelope';
  import { encryptData, encryptForRecipients } from '../../lib/fileCrypto';
  import RecipientPicker from '../share/RecipientPicker.svelte';
  import Tabs from '../ui/Tabs.svelte';
  import { unlockIdentity, type IdentityKind } from '../../lib/identityVault';
  import { forgetIdentityKeys, type Card, type Identity } from '../../lib/identity';
  import type { Contact } from '../../lib/contacts';
  import { keyErrorText } from '../keys/keysUi';
  import { sendWithUploadPass, uploadFirstParty } from '../../lib/firstPartyUpload';
  import { MAX_SINGLE_UPLOAD_BYTES, FIRST_PARTY_ENVELOPE_LIMIT, SEND_ENVELOPE_LIMIT } from '../../lib/httpLimits';
  import {
    TransferMeter,
    formatTransferLine,
    transferRatio,
    type TransferSnapshot,
  } from '../../lib/transferProgress';
  import CopyButton from '../CopyButton.svelte';
  import ShareLinkButton from '../ShareLinkButton.svelte';
  import ProgressPulse from '../ProgressPulse.svelte';
  import { t } from '../../lib/t';
  import PassphraseField from '../PassphraseField.svelte';
  import PasswordChecklist from '../PasswordChecklist.svelte';
  import { checkRoomPassword } from '../../lib/chatRoomSettings';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import { haptic } from '../../lib/haptics';
  import { playFrames, sealFrame } from '../../lib/scramble';
  import { tick } from 'svelte';
  import { takeSharedContent } from '../../lib/shareTarget';
  import ShareOptions from '../share/ShareOptions.svelte';
  import ShareLinkFacts from '../share/ShareLinkFacts.svelte';
  import { DEFAULT_RETENTION, retentionForUnlock, type Retention } from '../../lib/retention';
  import { encodeShareKey, formatShareFragment } from '../../lib/shareLink';
  import { encodeShareDrop, shareDropFilename } from '../../lib/shareDrop';
  import { lockTimeSecret, roundTime, type TimeLock } from '../../lib/timelock';

  export let locale = 'en';
  export let dict: Record<string, string>;
  export let appMode = false;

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
  let error = '';
  let resultPassword = '';

  let pendingUploadBytes: Uint8Array | null = null;
  let pendingUploadFilename = '';
  let pendingPayloadPassword = '';
  let pendingUsedStego = false;
  let pendingHosts: HostInfo[] = [];
  let showManualTransferHelp = false;
  let sendButtonEl: HTMLButtonElement | undefined;
  let sendInstance: { host: string; country?: string } | null = null;
  let failedSendHosts: string[] = [];
  let resultHasTemporaryUpload = false;
  let progressTitle = '';
  let progressDetail = '';
  let transferSnap: TransferSnapshot | null = null;
  const transferMeter = new TransferMeter();
  let debugLog: string[] = [];
  let qrSvg = '';
  let shortenableUrl = '';
  let shortening = false;
  let shortenFailed = false;
  let qrOpen = false;

  let retention: Retention = DEFAULT_RETENTION;
  let burn = false;
  let deadMan = false;
  let keyInLink = false;
  let resultKeyInLink = false;
  let resultExpires: number | undefined;
  let resultBurn = false;
  let unlockAt = '';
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
    keyInLink = false;
    unlockAt = '';
    deadMan = false;
  }
  $: recipientCount = recipientIds.length + (pickerOwn && includeSelf ? 1 : 0);
  $: unlockMs = unlockAt && Number.isFinite(new Date(unlockAt).getTime()) ? new Date(unlockAt).getTime() : null;
  $: effectiveRetention = retentionForUnlock(retention, unlockMs);
  // Send instances keep files on their own terms, so only shares with the default settings may fall back to them.
  $: sendAllowed = retention === DEFAULT_RETENTION && !burn && !unlockAt;

  const INLINE_LIMIT = 10 * 1024;
  const MAX_FILE = MAX_SINGLE_UPLOAD_BYTES;
  const STEGO_THRESHOLD = 500 * 1024;

  interface HostInfo { id: string; name: string; maxBytes: number; }

  $: FIRST_PARTY_HOST = {
    id: 'eclk',
    name: t(dict, 'tools.shareForm.firstPartyUpload'),
    maxBytes: FIRST_PARTY_ENVELOPE_LIMIT,
  } as HostInfo;

  const SEND_HOST: HostInfo = { id: 'send', name: 'Send network (E2E encrypted)', maxBytes: SEND_ENVELOPE_LIMIT };

  $: totalFileSize = files.reduce((s, f) => s + f.size, 0);
  $: payloadSize = files.length > 0 ? totalFileSize : new TextEncoder().encode(textInput.trim()).byteLength;
  $: isLarge = payloadSize > INLINE_LIMIT;
  $: isHuge = payloadSize > MAX_FILE;
  $: deliveryMode = (isHuge ? 'local' : isLarge || burn || forContacts ? 'upload' : 'link') as 'local' | 'upload' | 'link';
  $: shareUrl = shortUrl || resultUrl;
  $: resultPass = resultPassword || password;
  $: resultBlurb = shareUrl && resultRecipients.length
    ? t(dict, 'tools.shareForm.result.blurbRecipients').replace('{link}', shareUrl)
    : shareUrl && resultPass
    ? t(dict, resultKeyInLink ? 'tools.shareForm.result.blurbKey' : 'tools.shareForm.result.blurb').replace('{link}', shareUrl)
    : '';
  $: if (step === 'result' && shareUrl) {
    void generateQr(shareUrl);
  }

  // The real name travels inside the encrypted metadata; the file a user hands to a third-party host should not reveal it.
  function neutralEncName(): string {
    const tag = Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('');
    return `encrypted-${tag}.enc`;
  }

  let passwordRevealed = false;
  let resultPasswordVisible = false;

  function useGeneratedPassphrase() {
    password = generatePassphrase();
    passwordRevealed = true;
  }

  let dragging = false;
  let fileInputEl: HTMLInputElement;
  let files: File[] = [];

  $: file = files.length === 1 && !needsZip ? files[0] : null;
  $: needsZip = files.length > 1;
  $: zipName = needsZip ? (files[0]?.webkitRelativePath?.split('/')[0] || 'files') + '.zip' : '';

  function addFiles(incoming: FileList | File[]) {
    const arr = Array.from(incoming);
    if (arr.length === 0) return;
    files = arr;
    textInput = '';
  }

  function handleFileChange(e: Event) {
    const target = e.target as HTMLInputElement;
    if (target.files) addFiles(target.files);
  }

  function formatSize(bytes: number): string {
    return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function clearFile() {
    files = [];
    if (fileInputEl) fileInputEl.value = '';
  }

  function handleDrop(e: DragEvent) {
    e.preventDefault();
    dragging = false;
    if (e.dataTransfer?.files) addFiles(e.dataTransfer.files);
  }

  function handleDragOver(e: DragEvent) {
    e.preventDefault();
    dragging = true;
  }

  function handleDragLeave() {
    dragging = false;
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

  $: transferLine = transferSnap ? formatTransferLine(dict, t, transferSnap) : '';
  $: transferBar = transferRatio(transferSnap);

  function pushDebug(message: string) {
    const line = `[${new Date().toLocaleTimeString('en-GB', { hour12: false })}] ${message}`;
    debugLog = [...debugLog, line];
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

  async function generateQr(url: string) {
    try {
      const { default: QRCode } = await import('qrcode');
      qrSvg = await QRCode.toString(url, {
        type: 'svg',
        errorCorrectionLevel: 'H',
        margin: 1,
        width: 320,
        color: QR_COLORS,
      });
    } catch (e: any) {
      pushDebug(`QR generation failed: ${e?.message || 'unknown error'}`);
      qrSvg = '';
    }
  }

  $: passwordChecks = checkRoomPassword(password, '');
  $: passwordRules = [
    { ok: passwordChecks.length, label: t(dict, 'common.passwordRuleLength') },
    { ok: passwordChecks.variety, label: t(dict, 'common.passwordRuleVariety') },
    { ok: passwordChecks.strength, label: t(dict, 'common.passwordRuleStrength') },
  ];
  $: hasContent = files.length > 0 || textInput.trim().length > 0;
  $: reviewWhat = files.length === 1 ? files[0].name : files.length > 1 ? `${files.length} ${t(dict, 'tools.shareForm.confirm.files')}` : t(dict, 'tools.shareForm.review.message').replace('{count}', String(textInput.trim().length));
  $: reviewWhere = t(dict, deliveryMode === 'upload' ? 'tools.shareForm.review.whereUpload' : deliveryMode === 'link' ? 'tools.shareForm.review.whereLink' : 'tools.shareForm.review.whereLocal');

  let optionsOpen = false;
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

  function unlockProblem(at: string, ms: number | null, mode: typeof deliveryMode, keep: Retention): string {
    if (mode === 'local' || !at) return '';
    if (ms === null || ms <= Date.now() + 5000) return t(dict, 'tools.shareForm.options.unlockPast');
    if (mode === 'upload' && !retentionForUnlock(keep, ms)) return t(dict, 'tools.shareForm.options.unlockTooFar');
    return '';
  }

  function recipientProblem(mode: Protection, count: number): string {
    return mode === 'contacts' && count === 0 ? t(dict, 'tools.shareForm.recipients.required') : '';
  }

  $: passwordError = attempted ? passwordProblem(password, passwordChecks, weakOk) : '';
  $: recipientError = attempted ? recipientProblem(protection, recipientCount) : '';
  $: unlockError = attempted ? unlockProblem(unlockAt, unlockMs, deliveryMode, retention) : '';

  async function focusEncryptError() {
    if (forContacts) {
      await tick();
      const target = recipientProblem(protection, recipientCount) ? document.querySelector<HTMLInputElement>('.rp-list input') : document.getElementById('rp-key-password');
      (target ?? document.getElementById('share-text'))?.focus();
      return;
    }
    const unlock = !passwordProblem(password, passwordChecks, weakOk) && !!unlockProblem(unlockAt, unlockMs, deliveryMode, retention);
    if (unlock) optionsOpen = true;
    await tick();
    document.getElementById(unlock ? 'share-unlock' : 'share-pass')?.focus();
  }

  let orbDone = false;
  let sealText = '';
  let cancelSeal = () => {};

  const SEAL_HOLD_MS = 180;
  const SEAL_MS = 500;
  const SEAL_CHARS = 64;

  function playSeal(link: string) {
    cancelSeal();
    const plain = (files.length ? reviewWhat : textInput.trim().split('\n')[0]).slice(0, SEAL_CHARS);
    if (!plain || !link || prefersReducedMotion()) return;
    const hold = SEAL_HOLD_MS / SEAL_MS;
    cancelSeal = playFrames(
      SEAL_MS,
      (progress) => { sealText = sealFrame(plain, link.slice(0, SEAL_CHARS), (progress - hold) / (1 - hold)); },
      () => { sealText = ''; },
    );
  }

  onDestroy(() => cancelSeal());

  async function goToResult() {
    if (shortenableUrl && !shortUrl) {
      await requestShortUrl(shortenableUrl);
      shortenFailed = !shortUrl;
    }
    if (step === 'processing' && !prefersReducedMotion()) {
      orbDone = true;
      await new Promise((resolve) => setTimeout(resolve, 500));
      orbDone = false;
    }
    step = 'result';
    haptic('success');
    playSeal(shareUrl);
    await tick();
    const link = document.getElementById('share-result-link') as HTMLInputElement | null;
    link?.focus();
    if (link) link.scrollLeft = 0;
  }

  async function handleEncrypt() {
    error = '';
    if (!hasContent) {
      error = t(dict, 'tools.shareForm.errorEnterMessageOrFile');
      return;
    }
    error = '';
    resultUrl = '';
    shortUrl = '';
    showManualTransferHelp = false;
    resultHasTemporaryUpload = false;
    sendInstance = null;
    failedSendHosts = [];
    setProgress('', '');
    debugLog = [];

    pushDebug(`Start encrypt: mode=${deliveryMode}, file=${file ? file.name : 'none'}, payloadSize=${payloadSize} bytes`);
    attempted = true;
    resultRecipients = [];
    pendingForRecipients = forContacts;
    if (forContacts) {
      if (recipientProblem(protection, recipientCount)) {
        pushDebug('Validation failed: no recipients');
        await focusEncryptError();
        return;
      }
      if (!(await prepareRecipients())) {
        await focusEncryptError();
        return;
      }
    } else if (passwordProblem(password, passwordChecks, weakOk) || unlockProblem(unlockAt, unlockMs, deliveryMode, retention)) {
      pushDebug('Validation failed');
      await focusEncryptError();
      return;
    }
    const locking = !forContacts && deliveryMode !== 'local' && unlockAt !== '';

    step = 'processing';

    try {
      pendingLock = null;
      if (locking && unlockMs !== null) {
        setProgress(t(dict, 'tools.shareForm.progressLockingTitle'), t(dict, 'tools.shareForm.progressLockingDetail'));
        pendingLock = await lockTimeSecret(unlockMs).catch(() => { throw new Error(t(dict, 'tools.shareForm.options.lockFailed')); });
        pushDebug(`Time lock set to drand round ${pendingLock.lock.round}`);
      }
      if (deliveryMode === 'local') {
        await encryptLocal();
        showManualTransferHelp = true;
        step = 'confirm';
      } else if (deliveryMode === 'link') {
        await encryptInline();
        await goToResult();
      } else {
        await prepareUpload();
        await uploadToHosts(firstPartyHosts());
      }
    } catch (e: any) {
      error = e?.message || t(dict, 'tools.shareForm.errorEncryptionFailed');
      pushDebug(`Encrypt failed: ${error}`);
      await holdError();
      step = 'input';
      await focusEncryptError();
    }
  }

  // The passkey prompt has to be the first await after the click, so the key is opened before anything else runs.
  async function prepareRecipients(): Promise<boolean> {
    forgetIdentityKeys(pendingSigner);
    pendingSigner = null;
    const own = pickerOwn;
    if (own && signFile) {
      const unlocked = await unlockIdentity(own.kind === 'password' ? keyPassword : undefined);
      if ('error' in unlocked) {
        error = keyErrorText(dict, unlocked.error);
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

  async function holdError() {
    if (step === 'processing' && !matchMedia('(prefers-reduced-motion: reduce)').matches) await new Promise((resolve) => setTimeout(resolve, 1400));
  }

  const firstPartyHosts = () => pendingHosts.filter(h => h.id === 'eclk');
  const sendHosts = () => pendingHosts.filter(h => h.id === 'send');

  // Send is run by third parties, so it is only used after the sender agrees to a specific instance.
  async function uploadToHosts(hosts: HostInfo[]) {
    try {
      await uploadAndBuildLink(hosts);
      showManualTransferHelp = false;
      await goToResult();
      return;
    } catch (e: any) {
      error = e?.message || t(dict, 'tools.shareForm.errorEncryptionFailed');
      pushDebug(`Upload failed: ${error}`);
      await holdError();
    }

    const failedHost = hosts.some(h => h.id === 'send') ? sendInstance?.host : undefined;
    if (failedHost) failedSendHosts = [...failedSendHosts, failedHost];
    if (sendAllowed && sendHosts().length > 0 && await pickSendInstance()) {
      error = failedHost ? t(dict, 'tools.shareForm.fallback.failed').replace('{host}', failedHost) : '';
      step = 'fallback';
      await tick();
      sendButtonEl?.focus();
      return;
    }
    showManualTransferHelp = true;
    step = 'confirm';
  }

  async function pickSendInstance(): Promise<boolean> {
    sendInstance = null;
    try {
      const params = new URLSearchParams({ size: String(pendingUploadBytes?.length ?? 0), exclude: failedSendHosts.join(',') });
      const res = await fetch(`/api/send/upload?${params}`);
      const data = await res.json().catch(() => null) as any;
      if (res.ok && typeof data?.instance?.host === 'string') {
        sendInstance = { host: data.instance.host, country: data.instance.country };
        pushDebug(`Offering Send instance ${sendInstance.host}`);
        return true;
      }
      pushDebug(`No Send instance available: ${data?.error || `HTTP ${res.status}`}`);
    } catch {
      pushDebug('Send instance lookup failed');
    }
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
      pushDebug(`Zipping ${files.length} files client-side...`);
      setProgress(t(dict, 'tools.shareForm.progressPreparingTitle'), t(dict, 'tools.shareForm.progressZipDetail'));
      const buffer = await buildZip(files);
      const filename = zipName;
      pushDebug(`ZIP created: ${filename} (${buffer.byteLength} bytes)`);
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
    setProgress(t(dict, 'tools.shareForm.progressEncryptingTitle'), t(dict, 'tools.shareForm.progressEncryptingDetail'));
    pushDebug(`Local encrypt: ${filename} (${buffer.byteLength} bytes)`);

    const encrypted = await sealContent(buffer, filename);
    pushDebug(`Encrypted to ${encrypted.byteLength} bytes`);

    const blob = new Blob([encrypted], { type: 'application/octet-stream' });
    localFileName = neutralEncName();
    if (localFileUrl) URL.revokeObjectURL(localFileUrl);
    localFileUrl = URL.createObjectURL(blob);

    pendingHosts = [];
    pendingUploadBytes = null;
    pendingPayloadPassword = '';
    resultPassword = encryptionPassword;
    resultHasTemporaryUpload = false;
    pushDebug(`Local encrypted file ready for download`);
  }

  async function encryptInline() {
    const encryptionPassword = password;
    setProgress(t(dict, 'tools.shareForm.progressPreparingTitle'), t(dict, 'tools.shareForm.progressPreparingDetail'));
    let payload: any;
    if (files.length > 0) {
      const { buffer: bytes, filename } = await resolvePayload();
      const b64 = btoa(String.fromCharCode(...bytes));
      payload = { v: 2, mode: 'inline', kind: 'file', name: filename, type: 'application/octet-stream', data: b64 };
      pushDebug(`Inline payload prepared for ${filename} (${bytes.byteLength} bytes)`);
    } else {
      payload = { v: 2, mode: 'inline', kind: 'text', text: textInput.trim() };
      pushDebug(`Inline payload prepared for text (${textInput.trim().length} chars)`);
    }

    setProgress(t(dict, 'tools.shareForm.progressEncryptingTitle'), t(dict, 'tools.shareForm.progressEncryptingDetail'));
    const json = JSON.stringify(payload);
    const jsonBytes = new TextEncoder().encode(json);
    const compressed = await gzipBytes(jsonBytes);
    pushDebug(`Inline payload compressed from ${jsonBytes.byteLength} to ${compressed.byteLength} bytes`);
    // The gzip bytes go into the envelope directly; the old v1 path wrapped them in a base64 string first, which
    // cost a third of the fragment for nothing. The receiver tells the layouts apart by the gzip magic.
    const encrypted = await sealPassword(compressed, encryptionPassword, { timeSecret: pendingLock?.secret });
    const encoded = base64UrlEncode(encrypted);
    pushDebug(`Inline payload encrypted (${encrypted.byteLength} bytes, encoded length ${encoded.length})`);

    const fragment = formatShareFragment({ payload: encoded, lock: pendingLock?.lock });
    const urls = buildReceiveUrls(keyInLink ? formatShareFragment({ payload: encoded, lock: pendingLock?.lock, key: encodeShareKey(encryptionPassword) }) : fragment);
    resultKeyInLink = keyInLink;
    resultUrl = urls.direct;
    resultPassword = encryptionPassword;
    shortenableUrl = keyInLink ? '' : urls.shortenable;
    resultHasTemporaryUpload = false;
    resultExpires = undefined;
    resultBurn = false;
    resultUnlock = pendingLock ? roundTime(pendingLock.lock.round) : undefined;
    setDropFromFragment(fragment);
  }

  async function prepareUpload() {
    const encryptionPassword = pendingForRecipients ? '' : password;
    pendingUploadBytes = null;

    setProgress(t(dict, 'tools.shareForm.progressReadingTitle'), t(dict, 'tools.shareForm.progressReadingDetail'));
    const { buffer, filename } = files.length > 0
      ? await resolvePayload()
      : { buffer: new TextEncoder().encode(textInput.trim()), filename: 'message.txt' };
    pushDebug(`Read payload ${filename} (${buffer.byteLength} bytes)`);

    setProgress(t(dict, 'tools.shareForm.progressEncryptingTitle'), t(dict, 'tools.shareForm.progressEncryptingUploadDetail'));
    const encrypted = await sealContent(buffer, filename, pendingLock?.secret);
    pushDebug(`Encrypted (${encrypted.byteLength} bytes)`);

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
    pushDebug(`Encrypted file ready. Hosts: ${pendingHosts.map(h => h.name).join(', ')}`);
  }

  async function uploadAndBuildLink(hosts: HostInfo[]) {
    const encryptionPassword = pendingPayloadPassword || password;
    const usedStego = pendingUsedStego;
    transferMeter.reset();
    transferSnap = null;
    setProgress(t(dict, 'tools.shareForm.progressSendingTitle'), t(dict, 'tools.shareForm.progressSendingDetail'));
    const uploadUrls: string[] = [];
    let expires: number | undefined;
    let burned = false;
    const kept = pendingLock ? retentionForUnlock(retention, roundTime(pendingLock.lock.round)) ?? retention : retention;

    if (!pendingUploadBytes) throw new Error(t(dict, 'tools.shareForm.errorNoEncryptedData'));
    const uploadBytes = pendingUploadBytes;
    const uploadFilename = pendingUploadFilename;

    async function tryUploadHost(host: HostInfo): Promise<string | null> {
      try {
        pushDebug(`Uploading to ${host.name}`);
        transferMeter.reset();
        if (host.id === 'eclk') {
          const uploaded = await uploadFirstParty(uploadBytes, dict, {
            retention: kept,
            burn,
            onProgress: onTransferProgress,
            onWait: showServerBusy,
          });
          if (!uploaded) pushDebug('encrypt.click upload failed');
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
        const data = await res.json().catch(() => null) as any;
        const result = data?.results?.[0];
        if (!res.ok || !result?.url) {
          pushDebug(`Send network failed: ${result?.details?.join('; ') || data?.error || `HTTP ${res.status}`}`);
          return null;
        }
        return `${result.url}#${prepared.secretB64}`;
      } catch { return null; }
    }

    for (const host of hosts) {
      const url = await tryUploadHost(host);
      if (url) { uploadUrls.push(url); break; }
    }
    if (uploadUrls.length === 0) {
      throw new Error(t(dict, 'tools.shareForm.errorAllUploadHostsFailed'));
    }
    pendingUploadBytes = null;

    setProgress(t(dict, 'tools.shareForm.progressLinkTitle'), t(dict, 'tools.shareForm.progressFinalLinkDetail'));
    if (pendingForRecipients) {
      const listed = await gzipBytes(new TextEncoder().encode(JSON.stringify({ v: 3, mode: 'recipients', urls: uploadUrls, stego: usedStego })));
      const fragment = formatShareFragment({ payload: base64UrlEncode(listed), expires, recipients: true });
      const urls = buildReceiveUrls(fragment);
      resultKeyInLink = false;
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
    const urls = buildReceiveUrls(keyInLink ? formatShareFragment({ payload: encoded, expires, burn: burned, lock: pendingLock?.lock, key: encodeShareKey(encryptionPassword) }) : fragment);
    resultKeyInLink = keyInLink;
    resultUrl = urls.direct;
    resultPassword = encryptionPassword;
    shortenableUrl = keyInLink ? '' : urls.shortenable;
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
    shortening = false;
    shortenFailed = !shortUrl;
  }

  async function requestShortUrl(url: string): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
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
        pushDebug(`Shortener: HTTP ${res.status}`);
        if (res.ok && typeof data?.shorturl === 'string') {
          shortUrl = data.shorturl;
          return;
        }
      } catch (e: any) {
        pushDebug(`Shortener: ${e?.name === 'AbortError' ? 'timeout' : e?.message || 'failed'}`);
      } finally {
        clearTimeout(timer);
      }
    }
  }

  async function reset() {
    step = 'input';
    attempted = false;
    weakOk = false;
    resultPasswordVisible = false;
    qrOpen = false;
    textInput = '';
    files = [];
    useGeneratedPassphrase();
    resultUrl = '';
    shortUrl = '';
    shortenableUrl = '';
    shortenFailed = false;
    error = '';
    resultPassword = '';
    pendingPayloadPassword = '';
    showManualTransferHelp = false;
    resultHasTemporaryUpload = false;
    retention = DEFAULT_RETENTION;
    burn = false;
    deadMan = false;
    keyInLink = false;
    resultKeyInLink = false;
    resultExpires = undefined;
    resultBurn = false;
    unlockAt = '';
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
    qrSvg = '';
    debugLog = [];
    await tick();
    document.getElementById('share-text')?.focus();
  }

  onMount(() => {
    useGeneratedPassphrase();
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
  });
</script>
<div class="stack text-left">
  {#if step === 'input'}
    <form class="stack" method="dialog" novalidate on:submit|preventDefault={handleEncrypt} on:paste={handlePaste}>
      <p class="hint">{t(dict, 'tools.shareForm.transferClaim')}</p>

      <div class="grid gap-4 md:grid-cols-2">
        <div class="field field--fill">
          <label class="label" for="share-text">{t(dict, 'tools.shareForm.messageLabel')}</label>
          <textarea
            id="share-text"
            class="input"
            bind:value={textInput}
            placeholder={t(dict, 'tools.shareForm.messagePlaceholder')}
            spellcheck="false"
            autocomplete="off"
            autocapitalize="off"
            disabled={files.length > 0}
          ></textarea>
        </div>

        <div class="field field--fill">
          <span class="label" id="share-file-label">{t(dict, 'tools.shareForm.fileLabel')}</span>
          {#if files.length > 0}
            <div class="dropzone dropzone--active file-chip--enter" role="group" aria-labelledby="share-file-label">
              <Icon name="circle-check-big" size={20} class="text-accent" />
              <span class="dropzone__title max-w-full truncate">{files.length === 1 ? files[0].name : `${files.length} ${t(dict, 'tools.shareForm.confirm.files')}`}</span>
              <span class="font-mono tabular-nums">{#if files.length > 1}{t(dict, 'tools.shareForm.confirm.autoZipped')} · {/if}{formatSize(totalFileSize)}</span>
              <button type="button" class="btn-ghost btn-sm" on:click={clearFile}>{t(dict, 'tools.shareForm.remove')}</button>
            </div>
          {:else}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <label
              class="dropzone"
              class:dropzone--dragging={dragging}
              for="share-file"
              on:drop={handleDrop}
              on:dragover={handleDragOver}
              on:dragleave={handleDragLeave}
            >
              {#if appMode}
                <span class="dropzone__icon"><Icon name="plus" size={20} /></span>
                <span class="dropzone__title">{t(dict, 'app.files.choose')}</span>
                <span class="dropzone__hint">{t(dict, 'app.files.chooseHint')}</span>
              {:else}
                <Icon name="upload" size={20} />
                <span class="dropzone__title">{t(dict, 'tools.shareForm.confirm.dropPasteClick')}</span>
              {/if}
              <input id="share-file" type="file" multiple class="sr-only" aria-labelledby="share-file-label" bind:this={fileInputEl} on:change={handleFileChange} />
            </label>
          {/if}
        </div>
      </div>

      {#if hasContent}
        {#if isHuge}
          <div class="status status--warn">
            <div>
              <p class="status__title">{t(dict, 'tools.shareForm.largeNotice.title')}</p>
              <p>{t(dict, 'tools.shareForm.largeNotice.desc')}</p>
            </div>
          </div>
        {/if}
        <Tabs
          items={[{ id: 'password', label: t(dict, 'tools.shareForm.protection.password'), icon: 'key' }, { id: 'contacts', label: t(dict, 'tools.shareForm.protection.contacts'), icon: 'users' }]}
          bind:value={protection}
          label={t(dict, 'tools.shareForm.protection.label')}
          idBase="share-protection"
          variant="segmented"
        >
        {#if forContacts}
          <div class="rp-list">
            <RecipientPicker {dict} bind:selected={recipientIds} bind:includeSelf bind:sign={signFile} bind:keyPassword bind:contacts={pickerContacts} bind:own={pickerOwn} error={recipientError} />
          </div>
        {:else}
        <div class="field">
          <label class="label" for="share-pass">{t(dict, 'tools.shareForm.passwordLabel')}<span class="label__required" aria-hidden="true">*</span></label>
          <PassphraseField
            {dict}
            id="share-pass"
            bind:value={password}
            bind:revealed={passwordRevealed}
            placeholder={t(dict, 'tools.shareForm.passwordPlaceholder')}
            describedby={passwordError ? 'share-pass-error share-pass-rules share-pass-hint' : 'share-pass-rules share-pass-hint'}
            invalid={!!passwordError}
            required
            generate={generatePassphrase}
          />
          {#if passwordError}
            <p id="share-pass-error" class="field-error" role="alert">{passwordError}</p>
          {/if}
          <PasswordChecklist id="share-pass-rules" label={t(dict, 'common.passwordRules')} rules={passwordRules} {dict} invalid={!!passwordError} filled={!!password} bind:weakOk />
          <p id="share-pass-hint" class="hint">{t(dict, 'tools.shareForm.passwordHint')}</p>
        </div>
        {/if}
        </Tabs>

        <details class="more" bind:open={optionsOpen}>
          <summary>{t(dict, 'tools.shareForm.options.title')}</summary>
          <div class="more__body">
            <ShareOptions {dict} mode={deliveryMode} short={!isLarge} {burnUnavailable} {unlockError} recipients={forContacts} bind:retention bind:burn bind:keyInLink bind:deadMan bind:unlockAt {effectiveRetention} />
          </div>
        </details>

        <dl class="review" aria-label={t(dict, 'tools.shareForm.review.title')}>
          <div class="review__row">
            <dt>{t(dict, 'tools.shareForm.review.sending')}</dt>
            <dd class:review__value={files.length === 1}>{reviewWhat}</dd>
          </div>
          <div class="review__row">
            <dt>{t(dict, 'tools.shareForm.review.where')}</dt>
            <dd>{reviewWhere}</dd>
          </div>
          {#if forContacts}
            <div class="review__row">
              <dt>{t(dict, 'tools.shareForm.review.opens')}</dt>
              <dd>{[...pickerContacts.filter((c) => recipientIds.includes(c.id)).map((c) => c.name), ...(pickerOwn && includeSelf ? [t(dict, 'tools.shareForm.recipients.you')] : [])].join(', ') || '–'}</dd>
            </div>
          {/if}
          {#if deliveryMode === 'upload'}
            <div class="review__row">
              <dt>{t(dict, 'tools.shareForm.review.expires')}</dt>
              <dd>{t(dict, `tools.shareForm.options.retention${effectiveRetention ?? retention}`)}</dd>
            </div>
          {/if}
        </dl>
      {/if}

      {#if error}
        <p class="status status--error" role="alert">{error}</p>
      {/if}

      <button class="btn btn-block" type="submit" disabled={!hasContent} aria-describedby={hasContent ? undefined : 'share-empty-hint'}>{t(dict, 'tools.shareForm.encryptAndShare')}</button>
      {#if !hasContent}
        <p id="share-empty-hint" class="hint text-center">{t(dict, 'tools.shareForm.errorEnterMessageOrFile')}</p>
      {/if}
    </form>

  {:else if step === 'confirm'}
    <div class="stack">
      <div class="status status--warn">
        <div>
          <p class="status__title">{t(dict, 'tools.shareForm.confirm.title')}</p>
          <p>{t(dict, 'tools.shareForm.confirm.subtitle')}</p>
        </div>
      </div>
      <p class="hint">{t(dict, 'tools.shareForm.confirm.storageGuarantee')}</p>
      {#if error}
        <p class="status status--error" role="alert">{error}</p>
      {/if}
      {#if localFileUrl}
        <div class="hint grid gap-1.5">
          <p>{t(dict, 'tools.shareForm.confirm.manualUploadHint')}</p>
          <p class="flex flex-wrap gap-x-4 gap-y-1">
            <a href="https://github.com/timvisee/send-instances/blob/master/README.md#instances" target="_blank" rel="noopener noreferrer" class="text-accent underline">{t(dict, 'tools.shareForm.confirm.sendInstances')}</a>
            <a href="https://swisstransfer.com" target="_blank" rel="noopener noreferrer" class="text-accent underline">{t(dict, 'tools.shareForm.confirm.swissTransfer')}</a>
          </p>
          <p>{t(dict, 'tools.shareForm.confirm.recipientDecrypts')} <a href="/u" class="text-accent underline">{t(dict, 'tools.shareForm.confirm.decryptPath')}</a></p>
        </div>
      {/if}
      <div class="actions max-sm:flex-col max-sm:items-stretch">
        {#if localFileUrl}
          <a href={localFileUrl} download={localFileName} class="btn max-w-full min-w-0"><Icon name="download" /><span class="min-w-0 truncate">{t(dict, 'tools.shareForm.confirm.downloadBtn')} · {localFileName}</span></a>
        {/if}
        {#if showManualTransferHelp && pendingHosts.length > 0}
          <button class="btn-secondary" type="button" on:click={confirmUpload}>{t(dict, 'tools.shareForm.confirm.retryUploadBtn')}</button>
        {/if}
        <button type="button" class="btn-ghost" on:click={() => step = 'input'}>{t(dict, 'tools.shareForm.confirm.back')}</button>
      </div>
    </div>

  {:else if step === 'fallback'}
    <div class="stack">
      <div class="status status--warn">
        <div>
          <p class="status__title">{t(dict, 'tools.shareForm.fallback.title')}</p>
          <p>{fallbackBody[0]}{#if sendInstance}<a href="https://{sendInstance.host}" target="_blank" rel="noopener noreferrer" class="font-semibold underline">{sendInstance.host}</a>{#if sendInstance.country}{' '}({countryName(sendInstance.country)}){/if}{/if}{fallbackBody[1] ?? ''}</p>
        </div>
      </div>
      {#if error}
        <p class="status status--error" role="alert">{error}</p>
      {/if}
      <p class="hint">{t(dict, 'tools.shareForm.fallback.availability')}</p>
      <div class="actions max-sm:flex-col max-sm:items-stretch">
        <button class="btn" type="button" bind:this={sendButtonEl} on:click={uploadToSend}>{t(dict, 'tools.shareForm.fallback.uploadBtn')}</button>
        {#if localFileUrl}
          <a href={localFileUrl} download={localFileName} class="btn-secondary max-w-full min-w-0"><Icon name="download" /><span class="min-w-0 truncate">{t(dict, 'tools.shareForm.confirm.downloadBtn')} · {localFileName}</span></a>
        {/if}
        <button type="button" class="btn-ghost" on:click={() => step = 'input'}>{t(dict, 'tools.shareForm.fallback.cancelBtn')}</button>
      </div>
    </div>

  {:else if step === 'processing'}
    <div class="stack">
      <ProgressPulse
        title={progressTitle || t(dict, 'tools.shareForm.progressDefaultTitle')}
        detail={progressDetail || t(dict, 'tools.shareForm.progressDefaultDetail')}
        ratio={transferBar}
        transferLine={transferLine}
        state={error ? 'error' : orbDone ? 'success' : 'loading'}
      />
      {#if error}
        <p class="status status--error" role="alert">{error}</p>
      {/if}
    </div>

  {:else if step === 'result'}
    <div class="stack">
      <p class="share-result__ready" role="status"><Icon name="check" size={20} />{t(dict, 'tools.shareForm.result.readyTitle')}</p>

      {#if shareUrl}
        <div class="field">
          <div class="output-head">
            <label class="label" for="share-result-link">{shortUrl ? t(dict, 'tools.shareForm.shareThisLink') : t(dict, 'tools.shareForm.encryptedLink')}</label>
            <CopyButton text={shareUrl} label={t(dict, 'common.copy')} copiedLabel={t(dict, 'common.copied')} errorLabel={t(dict, 'common.uploadChallenge.retry')} />
          </div>
          <div class="share-seal">
            <input id="share-result-link" class="input input--mono" class:share-seal__input--busy={!!sealText} type="text" readonly value={shareUrl} aria-describedby={resultHasTemporaryUpload ? 'share-result-storage' : undefined} />
            {#if sealText}<span class="share-seal__text" aria-hidden="true">{sealText}</span>{/if}
          </div>
          {#if resultHasTemporaryUpload}
            <p id="share-result-storage" class="hint">{t(dict, 'tools.shareForm.result.storageNote')}</p>
          {/if}
        </div>
        <ShareLinkFacts {dict} {locale} expires={resultExpires} burn={resultBurn} unlock={resultUnlock} />
        {#if deadMan && resultUnlock}
          <p class="status status--warn">{t(dict, 'tools.shareForm.options.deadManResult').replace('{time}', new Date(resultUnlock).toLocaleString(locale))}</p>
        {/if}
      {/if}

      {#if resultRecipients.length}
        <dl class="review">
          <div class="review__row">
            <dt>{t(dict, 'tools.shareForm.review.opens')}</dt>
            <dd>{resultRecipients.join(', ')}</dd>
          </div>
        </dl>
        <p class="hint">{t(dict, 'tools.shareForm.result.recipientsNote')}</p>
      {:else if resultKeyInLink}
        <p class="status status--warn">{t(dict, 'tools.shareForm.result.keyInLinkNote')}</p>
      {:else}
      <div class="field">
        <div class="output-head">
          <label class="label" for="share-result-pass">{t(dict, 'tools.shareForm.passwordLabel')}</label>
          <CopyButton text={resultPass} label={t(dict, 'common.copy')} copiedLabel={t(dict, 'common.copied')} errorLabel={t(dict, 'common.uploadChallenge.retry')} />
        </div>
        <div class="passphrase">
          <input id="share-result-pass" class="input" type={resultPasswordVisible ? 'text' : 'password'} readonly value={resultPass} aria-describedby="share-result-pass-note" />
          <button
            type="button"
            class="btn-ghost btn-sm btn-icon"
            on:click={() => { resultPasswordVisible = !resultPasswordVisible; }}
            aria-label={t(dict, 'common.showPassword')}
            aria-pressed={resultPasswordVisible}
            aria-controls="share-result-pass"
            title={t(dict, resultPasswordVisible ? 'common.hidePassword' : 'common.showPassword')}
          >
            <Icon name={resultPasswordVisible ? 'eye-off' : 'eye'} />
          </button>
        </div>
        <p id="share-result-pass-note" class="status status--warn">{t(dict, 'tools.shareForm.passwordWarning')}</p>
      </div>
      {/if}

      <div class="actions max-sm:flex-col max-sm:items-stretch">
        <CopyButton
          text={resultBlurb}
          label={t(dict, 'tools.shareForm.result.copyAll')}
          copiedLabel={t(dict, 'common.copied')}
          errorLabel={t(dict, 'common.uploadChallenge.retry')}
          variant="primary"
        />
        <ShareLinkButton url={shareUrl} label={t(dict, 'common.shareLink')} doneLabel={t(dict, 'common.shared')} errorLabel={t(dict, 'common.uploadChallenge.retry')} />
        {#if qrSvg && shareUrl}
          <button type="button" class="btn-secondary" aria-expanded={qrOpen} aria-controls="share-qr" on:click={() => (qrOpen = !qrOpen)}>
            <Icon name="qr-code" />
            {qrOpen ? t(dict, 'tools.shareForm.hideQr') : t(dict, 'tools.shareForm.showQr')}
          </button>
        {/if}
        <button type="button" class="btn-ghost sm:ml-auto" on:click={reset}>{t(dict, 'tools.shareForm.encryptAnother')}</button>
      </div>
      {#if qrOpen && qrSvg}
        <div class="share-qr" id="share-qr" role="img" aria-label={t(dict, 'tools.shareForm.qrAlt')}>{@html qrSvg}</div>
      {/if}

      <details class="more">
        <summary>{t(dict, 'tools.shareForm.result.moreTitle')}</summary>
        <div class="more__body">
          <div class="grid gap-2 text-sm leading-snug">
            <p class="font-semibold text-text">{t(dict, 'tools.shareForm.result.tellTitle')}</p>
            <ol class="list-decimal space-y-1 pl-5 text-muted">
              <li>{t(dict, 'tools.shareForm.result.tell.1')}</li>
              <li>{t(dict, 'tools.shareForm.result.tell.2')}</li>
              <li>{t(dict, 'tools.shareForm.result.tell.3')}</li>
            </ol>
          </div>
          {#if shortUrl}
            <div class="field">
              <div class="output-head">
                <label class="label" for="share-result-full">{t(dict, 'tools.shareForm.fullLink')}</label>
                <CopyButton text={resultUrl} label={t(dict, 'common.copy')} copiedLabel={t(dict, 'common.copied')} errorLabel={t(dict, 'common.uploadChallenge.retry')} />
              </div>
              <input id="share-result-full" class="input input--mono" type="text" readonly value={resultUrl} />
            </div>
          {/if}
          {#if dropUrl}
            <div class="field">
              <a href={dropUrl} download={dropName} class="btn-secondary justify-self-start" aria-describedby="share-drop-hint"><Icon name="download" />{t(dict, 'tools.shareForm.offlineDropDownload')}</a>
              <p id="share-drop-hint" class="hint">{t(dict, 'tools.shareForm.offlineDropHint')}</p>
            </div>
          {/if}
          {#if shortenFailed && shortenableUrl && !shortUrl}
            <div class="field">
              <button type="button" class="btn-secondary justify-self-start" aria-busy={shortening} aria-describedby="share-shorten-status" on:click={shortenLink}>{t(dict, 'tools.shareForm.shortenLink')}</button>
              <p id="share-shorten-status" class="hint" role="status">{shortening ? '' : t(dict, 'tools.shareForm.shortenFailed')}</p>
            </div>
          {/if}
        </div>
      </details>
    </div>
  {/if}
</div>
