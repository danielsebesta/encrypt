<script lang="ts">
  import { pixelReveal, refuse } from '../../lib/motion';
  import { readLimited } from '../../lib/httpLimits';
  import Icon from '../Icon.svelte';
  import { onMount, onDestroy, tick } from 'svelte';
  import { openPassword } from '../../lib/passwordEnvelope';
  import { decryptData } from '../../lib/fileCrypto';
  import { decryptForRecipient, isRecipientEnvelope } from '../../lib/fileCrypto';
  import { NotForThisKey } from '../../lib/recipientEnvelope';
  import { dropIdentityCache, identityState, unlockIdentity, warmIdentity, type IdentityState } from '../../lib/identityVault';
  import { getWipeEpoch, watchDeviceWipe, wipedSince } from '../../lib/appWipe';
  import { findContact, type Contact } from '../../lib/contacts';
  import { cardToText, fingerprint, sameKeys, type Card } from '../../lib/identity';
  import { keyErrorText } from '../keys/keysUi';
  import { canSniffStego, extractStego, STEGO_SNIFF_BYTES } from '../../lib/pngSteganography';
  import { decryptSendBlob, downloadFirstSource, downloadSources } from '../../lib/sendClient';
  import {
    TransferMeter,
    formatTransferLine,
    transferRatio,
    type TransferSnapshot,
  } from '../../lib/transferProgress';
  import CopyButton from '../CopyButton.svelte';
  import QrScanner from '../QrScanner.svelte';
  import ProgressPulse from '../ProgressPulse.svelte';
  import { t } from '../../lib/t';
  import { burnFrame, playFrames, scrambleTail } from '../../lib/scramble';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import { haptic } from '../../lib/haptics';
  import ShareLinkFacts from '../share/ShareLinkFacts.svelte';
  import { isCapsuleFragment, parseShareFragment, receiveFragment, splitShareKey, viewOnceMarker, type ShareLink } from '../../lib/shareLink';
  import { parseShareDrop } from '../../lib/shareDrop';
  import { loadSharePassword } from '../../lib/sharePasswordVault';
  import { roundTime, unlockTimeSecret } from '../../lib/timelock';
  import { classifyQrText, isReceivePath, receivePayload } from '../../lib/qrScan';

  class Notice extends Error {}

  export let locale = 'en';
  export let dict: Record<string, string>;

  let password = '';
  let error = '';
  let loading = false;
  let progressTitle = '';
  let progressDetail = '';
  let transferSnap: TransferSnapshot | null = null;
  const transferMeter = new TransferMeter();
  let debugLog: string[] = [];
  $: transferLine = transferSnap ? formatTransferLine(dict, t, transferSnap) : '';
  $: transferBar = transferRatio(transferSnap);

  let hashPayload = '';
  let hasHash = false;
  let linkCarriedKey = false;
  $: shareLink = hashPayload ? parseShareFragment(hashPayload) : null;
  $: unlockTime = shareLink?.lock ? roundTime(shareLink.lock.round) : undefined;

  function lockedMessage(unlock: number): string {
    let time: string;
    try { time = new Date(unlock).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }); } catch { time = new Date(unlock).toLocaleString(); }
    return t(dict, 'shareLink.lockedUntil').replace('{time}', time);
  }

  let openedText = '';
  let openedFileName = '';
  let openedFileUrl = '';
  let openedFileMime = '';
  let openedCodeHtml = '';
  let openedCodeLanguage = '';
  let openedCsvRows: string[][] = [];
  let openedZipEntries: { name: string; size: number; compressed: number; isDir: boolean }[] = [];
  let openedEnvEntries: { key: string; value: string; visible: boolean; isComment: boolean }[] = [];

  type ZipTreeNode = { label: string; depth: number; isDir: boolean; size: number };
  type ZipFolder = Map<string, ZipFolder>;
  let zipTree: ZipTreeNode[] = [];

  const ZIP_ENTRY_LIMIT = 1000;
  const ZIP_NAME_LIMIT = 1024;
  const ZIP_DEPTH_LIMIT = 32;
  const ZIP_NODE_LIMIT = 2000;

  function buildZipTree(entries: typeof openedZipEntries): { nodes: ZipTreeNode[]; truncated: boolean } {
    const root: ZipFolder = new Map();
    const nodes: ZipTreeNode[] = [];
    let truncated = false;
    const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
    for (const e of sorted) {
      const parts = e.name.replace(/\/$/, '').split('/', ZIP_DEPTH_LIMIT + 1);
      if (parts.length > ZIP_DEPTH_LIMIT) {
        truncated = true;
        continue;
      }
      let folder = root;
      for (let depth = 0; depth < parts.length; depth++) {
        const isDir = e.isDir || depth < parts.length - 1;
        let child = isDir ? folder.get(parts[depth]) : undefined;
        if (!child) {
          if (nodes.length === ZIP_NODE_LIMIT) return { nodes, truncated: true };
          nodes.push({ label: parts[depth], depth, isDir, size: isDir ? 0 : e.size });
          if (isDir) folder.set(parts[depth], child = new Map());
        }
        if (child) folder = child;
      }
    }
    return { nodes, truncated };
  }
  let previewTruncated = false;

  type PreviewType = 'none' | 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'code' | 'csv' | 'zip' | 'env';
  let previewType: PreviewType = 'none';

  const TEXT_PREVIEW_LIMIT = 200_000;
  const CSV_ROW_LIMIT = 40;
  const CSV_COL_LIMIT = 12;

  function mimeFromName(name: string): string {
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    const map: Record<string, string> = {
      png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
      webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon',
      mp4: 'video/mp4', webm: 'video/webm', ogg: 'video/ogg', mov: 'video/quicktime',
      mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', aac: 'audio/aac',
      m4a: 'audio/mp4', opus: 'audio/opus',
      pdf: 'application/pdf',
    };
    return map[ext] || 'application/octet-stream';
  }

  function detectPreview(mime: string, name: string): PreviewType {
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('audio/')) return 'audio';
    if (mime === 'application/pdf') return 'pdf';
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    if (ext === 'zip' || ext === 'cbz' || mime === 'application/zip') return 'zip';
    return 'none';
  }

  function parseZipDirectory(bytes: Uint8Array): { entries: typeof openedZipEntries; truncated: boolean } {
    const entries: typeof openedZipEntries = [];
    let truncated = false;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocdOffset = -1;
    const searchStart = Math.max(0, bytes.length - 65557);
    for (let i = bytes.length - 22; i >= searchStart; i--) {
      if (view.getUint32(i, true) === 0x06054b50) { eocdOffset = i; break; }
    }
    if (eocdOffset === -1) return { entries, truncated };

    const cdOffset = view.getUint32(eocdOffset + 16, true);
    const cdCount = view.getUint16(eocdOffset + 10, true);
    let pos = cdOffset;

    for (let i = 0; i < cdCount && pos + 46 <= bytes.length; i++) {
      if (view.getUint32(pos, true) !== 0x02014b50) break;
      if (entries.length === ZIP_ENTRY_LIMIT) {
        truncated = true;
        break;
      }
      const compressed = view.getUint32(pos + 20, true);
      const size = view.getUint32(pos + 24, true);
      const nameLen = view.getUint16(pos + 28, true);
      const extraLen = view.getUint16(pos + 30, true);
      const commentLen = view.getUint16(pos + 32, true);
      if (nameLen > ZIP_NAME_LIMIT) {
        truncated = true;
      } else {
        const name = new TextDecoder().decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
        entries.push({ name, size, compressed, isDir: name.endsWith('/') });
      }
      pos += 46 + nameLen + extraLen + commentLen;
    }
    return { entries, truncated };
  }

  function extensionFromName(name: string): string {
    const lower = name.toLowerCase();
    if (lower === 'dockerfile') return 'dockerfile';
    if (lower === '.gitignore') return 'gitignore';
    if (lower === '.env') return 'env';
    if (lower.endsWith('.d.ts')) return 'ts';
    return lower.split('.').pop() ?? '';
  }

  const codeLanguageMap: Record<string, string> = {
    js: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    ts: 'typescript',
    jsx: 'jsx',
    tsx: 'tsx',
    py: 'python',
    php: 'php',
    html: 'html',
    htm: 'html',
    xml: 'xml',
    svg: 'xml',
    json: 'json',
    css: 'css',
    scss: 'css',
    sass: 'css',
    less: 'css',
    sh: 'bash',
    bash: 'bash',
    zsh: 'bash',
    sql: 'sql',
    yml: 'yaml',
    yaml: 'yaml',
    toml: 'toml',
    ini: 'ini',
    conf: 'ini',
    env: 'ini',
    md: 'markdown',
    java: 'java',
    c: 'c',
    h: 'c',
    cpp: 'cpp',
    cxx: 'cpp',
    hpp: 'cpp',
    cc: 'cpp',
    cs: 'csharp',
    go: 'go',
    rs: 'rust',
    rb: 'ruby',
    ps1: 'powershell',
    bat: 'batch',
    cmd: 'batch',
    dockerfile: 'dockerfile',
    gitignore: 'text',
    properties: 'ini',
    cfg: 'ini',
    tsv: 'csv',
    txt: 'text',
  };

  const codeExtensions = new Set(Object.keys(codeLanguageMap));
  const plainTextExtensions = new Set(['txt', 'log', 'md', 'rst', 'gitignore']);

  function isProbablyText(bytes: Uint8Array): boolean {
    const sample = bytes.slice(0, Math.min(bytes.length, 2000));
    let suspicious = 0;
    for (const byte of sample) {
      if (byte === 9 || byte === 10 || byte === 13) continue;
      if (byte < 32) suspicious++;
    }
    return suspicious < sample.length * 0.05;
  }

  function escapeHtml(input: string): string {
    return input
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  type Syntax = {
    line?: string[];
    blocks?: [string, string][];
    quotes: string;
    patterns: RegExp[];
    words?: Set<string>;
    anyCase?: boolean;
  };

  const words = (list: string) => new Set(list.split(' '));
  const DECIMAL = /\d+(?:\.\d+)?\b/y;
  const VARIABLE = /\$\w+/y;

  const syntaxes: Record<string, Syntax> = {
    markup: { blocks: [['<!--', '-->']], quotes: '"\'', patterns: [] },
    json: { quotes: '"', patterns: [/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?\b/iy], words: words('true false null'), anyCase: true },
    python: {
      line: ['#'], blocks: [['"""', '"""'], ["'''", "'''"]], quotes: '"\'', patterns: [DECIMAL],
      words: words('False None True and as assert async await break class continue def del elif else except finally for from if import in is lambda not or pass raise return try while with yield'),
    },
    php: {
      line: ['//', '#'], blocks: [['/*', '*/']], quotes: '"\'', patterns: [VARIABLE, DECIMAL],
      words: words('abstract array as break case catch class const continue declare default do echo else elseif extends final for foreach function if implements include instanceof interface namespace new private protected public require return static switch throw trait try use var while'),
    },
    sql: {
      line: ['--'], blocks: [['/*', '*/']], quotes: '"\'', patterns: [DECIMAL], anyCase: true,
      words: words('select from where join left right inner outer insert into update delete create alter drop table index order group by having limit offset and or not null values set as on union distinct'),
    },
    css: { blocks: [['/*', '*/']], quotes: '"\'', patterns: [/#[0-9a-fA-F]{3,8}\b/y, /\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|s|ms)?\b/y] },
    bash: {
      line: ['#'], quotes: '"\'', patterns: [VARIABLE, DECIMAL],
      words: words('if then else elif fi for do done case esac while function in echo export local readonly'),
    },
    general: {
      line: ['//', '#'], blocks: [['/*', '*/']], quotes: '"\'`', patterns: [DECIMAL],
      words: words('async await break case catch class const continue default delete do else enum export extends false finally for from function if implements import in interface let new null private protected public return static super switch this throw true try type typeof var void while'),
    },
  };

  function stickyEnd(pattern: RegExp, text: string, at: number): number {
    pattern.lastIndex = at;
    return pattern.test(text) ? pattern.lastIndex : 0;
  }

  function cssNameEnd(text: string, at: number): number {
    if (!/[.#A-Za-z_-]/.test(text[at])) return 0;
    let before = at - 1;
    while (before >= 0 && /\s/.test(text[before])) before--;
    const anchor = before < 0 ? '' : text[before];
    const inRule = anchor === '{' || anchor === ';';
    if (!inRule && anchor !== '}' && at > 0 && text[at - 1] !== '\n') return 0;
    const followedBy = (end: number, char: string) => {
      while (end < text.length && /\s/.test(text[end])) end++;
      return text[end] === char;
    };
    const selector = stickyEnd(/[.#]?[A-Za-z_-][\w-]*/y, text, at);
    if (selector && followedBy(selector, '{')) return selector;
    const property = inRule ? stickyEnd(/[A-Za-z-]+/y, text, at) : 0;
    return property && followedBy(property, ':') ? property : 0;
  }

  // Preview text is sender-controlled, so every scan is linear: a delimiter found to be unclosed is never searched again.
  function tokenEnd(text: string, at: number, family: string, unclosed: Set<string>): number {
    const syntax = syntaxes[family];
    if (syntax.line?.some((opener) => text.startsWith(opener, at))) {
      const newline = text.indexOf('\n', at);
      return newline < 0 ? text.length : newline;
    }
    for (const [open, close] of syntax.blocks ?? []) {
      if (unclosed.has(open) || !text.startsWith(open, at)) continue;
      const end = text.indexOf(close, at + open.length);
      if (end >= 0) return end + close.length;
      unclosed.add(open);
    }
    const tagName = family === 'markup' && !unclosed.has('<') ? stickyEnd(/<\/?[A-Za-z]/y, text, at) : 0;
    if (tagName) {
      const end = text.indexOf('>', tagName);
      if (end >= 0) return end + 1;
      unclosed.add('<');
    }
    const quote = text[at];
    if (syntax.quotes.includes(quote) && !unclosed.has(quote)) {
      for (let i = at + 1; i < text.length; i++) {
        if (text[i] === '\\') i++;
        else if (text[i] === quote) return i + 1;
      }
      unclosed.add(quote);
    }
    for (const pattern of syntax.patterns) {
      const end = stickyEnd(pattern, text, at);
      if (end) return end;
    }
    if (family === 'css') return cssNameEnd(text, at);
    const end = syntax.words ? stickyEnd(/\w+/y, text, at) : 0;
    if (!end) return 0;
    const word = text.slice(at, end);
    return syntax.words?.has(syntax.anyCase ? word.toLowerCase() : word) ? end : 0;
  }

  function tokenizeAndHighlight(text: string, language: string): string {
    const family =
      language === 'html' || language === 'xml' ? 'markup' :
      language === 'json' ? 'json' :
      language === 'python' ? 'python' :
      language === 'php' ? 'php' :
      language === 'sql' ? 'sql' :
      language === 'css' ? 'css' :
      language === 'bash' ? 'bash' :
      'general';

    const unclosed = new Set<string>();
    let out = '';
    let lastIndex = 0;

    for (let at = 0; at < text.length;) {
      const end = tokenEnd(text, at, family, unclosed);
      if (!end) {
        at = stickyEnd(/\w+/y, text, at) || at + 1;
        continue;
      }
      const token = text.slice(at, end);
      out += escapeHtml(text.slice(lastIndex, at));

      let cls = 'decrypt-code-token';
      if (token.startsWith('//') || token.startsWith('#') || token.startsWith('/*') || token.startsWith('--') || token.startsWith('<!--')) cls = 'decrypt-code-comment';
      else if (token.startsWith('"') || token.startsWith("'") || token.startsWith('`')) cls = 'decrypt-code-string';
      else if (family === 'markup' && (token.startsWith('<') || token.startsWith('</'))) cls = 'decrypt-code-tag';
      else if ((family === 'json' && /^(true|false|null)$/i.test(token)) || /^[A-Za-z_$]/.test(token)) cls = 'decrypt-code-keyword';
      else if (/^-?\d/.test(token) || /^#[0-9a-fA-F]{3,8}\b/.test(token)) cls = 'decrypt-code-number';

      out += `<span class="${cls}">${escapeHtml(token)}</span>`;
      at = lastIndex = end;
    }

    out += escapeHtml(text.slice(lastIndex));
    return out;
  }

  function parseDelimited(text: string, delimiter: ',' | '\t'): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const next = text[i + 1];

      if (ch === '"') {
        if (inQuotes && next === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delimiter && !inQuotes) {
        row.push(cell);
        cell = '';
      } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
        if (ch === '\r' && next === '\n') i++;
        row.push(cell);
        rows.push(row);
        row = [];
        cell = '';
      } else {
        cell += ch;
      }
    }

    if (cell.length || row.length) {
      row.push(cell);
      rows.push(row);
    }

    return rows.slice(0, CSV_ROW_LIMIT).map((r) => r.slice(0, CSV_COL_LIMIT));
  }

  function resetOpenResult() {
    stopReveal();
    openedText = '';
    openedFileName = '';
    openedFileMime = '';
    openedCodeHtml = '';
    openedCodeLanguage = '';
    openedCsvRows = [];
    openedZipEntries = [];
    zipTree = [];
    openedEnvEntries = [];
    previewTruncated = false;
    previewType = 'none';
    if (openedFileUrl) {
      URL.revokeObjectURL(openedFileUrl);
      openedFileUrl = '';
    }
  }

  let revealText = '';
  let revealOn = false;
  let cancelReveal = () => {};

  function stopReveal() {
    cancelReveal();
    revealOn = false;
    revealText = '';
  }

  function startReveal(text: string) {
    stopReveal();
    if (typeof window === 'undefined' || window.matchMedia('(prefers-reduced-motion: reduce)').matches || text.length > 2000) return;
    const cap = Math.min(text.length, 400);
    revealOn = true;
    cancelReveal = playFrames(320, (progress) => { revealText = scrambleTail(text, Math.floor(progress * cap), cap); }, stopReveal);
  }

  $: revealSource = openedFileName ? '' : openedText;
  $: if (revealSource) startReveal(revealSource);
  else stopReveal();

  const JSON_TOKEN = /"[^"\\]*(?:\\.[^"\\]*)*"?|[{}[\],:]|[^\s"{}[\],:]+/gs;
  const JSON_VALUE = /^(?:"|-?\d[\d.eE+-]*$|(?:true|false|null)$)/;

  /**
   * Indents JSON as it is read and stops at the preview limit: indenting a deep document in full can take gigabytes.
   * Throws on text that is not one JSON document, where dropping the space between tokens would change what it says.
   */
  function indentJson(text: string): { pretty: string; truncated: boolean } {
    let pretty = '';
    let depth = 0;
    let previous = '';
    for (const { 0: token, index } of text.matchAll(JSON_TOKEN)) {
      const closes = token === '}' || token === ']';
      if (!closes && token !== ',' && token !== ':') {
        const cutOff = index + token.length === text.length;
        if (!['', '{', '[', ',', ':'].includes(previous) || (token !== '{' && token !== '[' && !cutOff && !JSON_VALUE.test(token))) throw new SyntaxError('Not a JSON document');
      }
      const opened = previous === '{' || previous === '[';
      if (closes) depth = Math.max(0, depth - 1);
      if (closes ? !opened : opened || previous === ',') pretty += `\n${'  '.repeat(depth)}`;
      pretty += token === ':' ? ': ' : token;
      if (pretty.length > TEXT_PREVIEW_LIMIT) return { pretty: pretty.slice(0, TEXT_PREVIEW_LIMIT), truncated: true };
      if (token === '{' || token === '[') depth++;
      previous = token;
    }
    return { pretty, truncated: false };
  }

  function prepareTextualPreview(bytes: Uint8Array, name: string): boolean {
    const ext = extensionFromName(name);
    const isTextFile = plainTextExtensions.has(ext) || codeExtensions.has(ext) || ext === 'csv' || isProbablyText(bytes);
    if (!isTextFile) return false;

    const rawText = new TextDecoder().decode(bytes);
    const normalized = rawText.replace(/\u0000/g, '');
    previewTruncated = normalized.length > TEXT_PREVIEW_LIMIT;
    const previewText = previewTruncated ? normalized.slice(0, TEXT_PREVIEW_LIMIT) : normalized;

    if (ext === 'csv' || ext === 'tsv') {
      openedCsvRows = parseDelimited(previewText, ext === 'tsv' ? '\t' : ',');
      previewType = 'csv';
      pushDebug(`Prepared ${ext.toUpperCase()} preview (${openedCsvRows.length} rows shown)`);
      return true;
    }

    if (ext === 'json') {
      try {
        if (!previewTruncated) JSON.parse(previewText);
        const { pretty, truncated } = indentJson(previewText);
        openedCodeLanguage = 'json';
        openedCodeHtml = tokenizeAndHighlight(pretty, 'json');
        previewTruncated ||= truncated;
        previewType = 'code';
        pushDebug(`Prepared JSON code preview (${pretty.length} chars shown)`);
        return true;
      } catch {
      }
    }

    if (ext === 'env' || name === '.env' || name.startsWith('.env.')) {
      openedEnvEntries = parseEnvFile(previewText);
      previewType = 'env';
      pushDebug(`Prepared .env preview (${openedEnvEntries.length} entries)`);
      return true;
    }

    if (codeExtensions.has(ext) && ext !== 'txt' && ext !== 'log' && ext !== 'gitignore') {
      openedCodeLanguage = codeLanguageMap[ext] || 'text';
      openedCodeHtml = tokenizeAndHighlight(previewText, openedCodeLanguage);
      previewType = 'code';
      pushDebug(`Prepared code preview (${openedCodeLanguage}, ${previewText.length} chars shown)`);
      return true;
    }

    openedText = previewText;
    previewType = 'text';
    pushDebug(`Prepared text preview (${previewText.length} chars shown)`);
    return true;
  }

  function parseEnvFile(text: string): typeof openedEnvEntries {
    return text.split('\n').map(line => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) {
        return { key: trimmed, value: '', visible: true, isComment: true };
      }
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) {
        return { key: trimmed, value: '', visible: true, isComment: true };
      }
      const key = trimmed.slice(0, eqIdx).trim();
      let value = trimmed.slice(eqIdx + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      return { key, value, visible: false, isComment: false };
    }).filter(e => e.key !== '' || e.isComment);
  }

  function loadMedia(node: HTMLMediaElement, src: string) {
    node.src = src;
    node.load();
    return {
      update(newSrc: string) {
        node.src = newSrc;
        node.load();
      }
    };
  }

  let stegoFile: File | null = null;
  let encryptedFile: File | null = null;
  type EntryMode = 'pick' | 'link' | 'scan' | 'file';
  let entryMode: EntryMode = 'pick';
  let linkDraft = '';
  let linkError = '';
  let burnedNotice = '';
  let burnText = '';
  $: opened = !!(openedText || openedFileName);
  $: if (opened) haptic('success');
  let cancelBurn = () => {};
  $: playBurn(burnedNotice);

  const BURN_MS = 350;
  const BURN_CHARS = 48;

  function playBurn(notice: string) {
    cancelBurn();
    burnText = '';
    if (!notice || typeof window === 'undefined' || prefersReducedMotion()) return;
    const link = `${location.host}/u#${hashPayload}`.slice(0, BURN_CHARS);
    cancelBurn = playFrames(BURN_MS, (progress) => { burnText = burnFrame(link, progress); }, () => { burnText = ''; });
  }
  let passkeyLoading = false;
  let pickFileDragging = false;
  let pickLinkEntry: HTMLButtonElement | undefined;
  let viewBackButton: HTMLButtonElement | undefined;

  $: hasPayloadSource = hasHash || !!encryptedFile || !!stegoFile;

  let keyFile = false;
  let keyState: IdentityState | null = null;
  let keyPassword = '';
  let activeKemSecret: Uint8Array | null = null;
  let senderChecked = false;
  let openedSender: { card: Card; print: string; contact: Contact | null; own: boolean } | null = null;
  $: needsKey = hasHash ? shareLink?.recipients === true : keyFile;
  $: keyReady = keyState?.state === 'ready' ? keyState : null;
  $: void sniffKeyFile(encryptedFile ?? stegoFile);

  function dropKeys() {
    dropIdentityCache();
    keyState = null;
    keyPassword = '';
    openedSender = null;
    activeKemSecret?.fill(0);
    activeKemSecret = null;
  }

  async function loadKeyState() {
    const epoch = getWipeEpoch();
    await warmIdentity();
    const state = await identityState();
    if (!wipedSince(epoch)) keyState = state;
  }

  onMount(() => {
    const stopWatching = watchDeviceWipe(dropKeys);
    void loadKeyState();
    return stopWatching;
  });

  async function sniffKeyFile(file: File | null) {
    keyFile = false;
    if (!file) return;
    try {
      const head = new Uint8Array(await file.slice(0, STEGO_SNIFF_BYTES).arrayBuffer());
      if (isRecipientEnvelope(head)) {
        if (file === (encryptedFile ?? stegoFile)) keyFile = true;
        return;
      }
      if (!canSniffStego(head, file.size)) return;
      const extracted = await extractStego(new Uint8Array(await file.arrayBuffer()));
      if (extracted && isRecipientEnvelope(extracted) && file === (encryptedFile ?? stegoFile)) keyFile = true;
    } catch {}
  }

  async function showSender(sender: Card | null) {
    senderChecked = true;
    if (!sender) {
      openedSender = null;
      return;
    }
    const own = keyReady ? sameKeys(sender, keyReady.card) : false;
    openedSender = { card: sender, print: await fingerprint(sender), contact: own ? null : await findContact(sender), own };
  }

  async function openEncrypted(encrypted: Uint8Array, timeSecret?: Uint8Array): Promise<{ data: Uint8Array; name: string }> {
    if (!isRecipientEnvelope(encrypted)) return decryptData(encrypted, password, timeSecret);
    if (!activeKemSecret) throw new Notice(t(dict, 'tools.decryptForm.key.needsKey'));
    try {
      const opened = await decryptForRecipient(encrypted, activeKemSecret);
      await showSender(opened.sender);
      return opened;
    } catch (e) {
      if (e instanceof NotForThisKey) throw new Notice(t(dict, 'tools.decryptForm.key.notForYou'));
      throw e;
    }
  }
  $: passwordError = [
    t(dict, 'tools.decryptForm.errorPasswordRequired'),
    t(dict, 'tools.decryptForm.errorDecryptFailed'),
    t(dict, 'tools.decryptForm.passkeyMiss'),
  ].includes(error) ? error : '';
  $: resultAnnouncement = [
    openedText && !openedFileName ? t(dict, 'tools.decryptForm.progressReadyText') : '',
    openedFileName ? t(dict, 'tools.decryptForm.progressReadyFile') : '',
    burnedNotice,
  ].filter(Boolean).join(' ');

  function setProgress(title: string, detail = '') {
    progressTitle = title;
    progressDetail = detail;
    if (!title) {
      transferSnap = null;
      transferMeter.reset();
    }
  }

  function onTransferProgress(loaded: number, total: number) {
    transferSnap = transferMeter.report(loaded, total);
  }

  onDestroy(() => {
    cancelBurn();
    transferMeter.dispose();
    stopReveal();
  });

  function pushDebug(message: string) {
    const line = `[${new Date().toLocaleTimeString('en-GB', { hour12: false })}] ${message}`;
    debugLog = [...debugLog, line];
  }

  function base64UrlDecode(input: string): Uint8Array {
    const b64 = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  async function gunzipBytes(input: Uint8Array): Promise<Uint8Array> {
    const stream = new Blob([input]).stream().pipeThrough(new DecompressionStream('gzip'));
    return readLimited(new Response(stream), 64 * 1024 * 1024);
  }

  function safeDecode(value: string): string {
    try { return decodeURIComponent(value); } catch { return value; }
  }

  function showFragment(fragment: string) {
    history.replaceState(null, '', `${window.location.pathname}#${encodeURIComponent(fragment)}`);
  }

  function forgetShare() {
    hashPayload = '';
    hasHash = false;
    password = '';
    keyPassword = '';
    linkCarriedKey = false;
  }

  function resetReceiveState() {
    resetOpenResult();
    setProgress('', '');
    forgetShare();
    error = '';
    burnedNotice = '';
    linkDraft = '';
    linkError = '';
    encryptedFile = null;
    stegoFile = null;
    entryMode = 'pick';
    senderChecked = false;
    openedSender = null;
  }

  function installFragment(fragment: string, rewrite = false) {
    const share = splitShareKey(fragment);
    hashPayload = share.fragment;
    hasHash = true;
    if (share.password !== null) {
      password = share.password;
      linkCarriedKey = true;
    }
    if (rewrite || share.fragment !== fragment) showFragment(share.fragment);
  }

  onMount(() => {
    if (typeof window === 'undefined') return;
    const hash = window.location.hash || '';
    if (isCapsuleFragment(hash.slice(1))) {
      window.location.replace(`/tools/time-capsule${hash}`);
      return;
    }
    pushDebug(`Page opened: path=${window.location.pathname}, hashLength=${hash.length}`);
    const queryPayload = new URLSearchParams(window.location.search).get('p');
    if (hash.length > 1) {
      installFragment(receiveFragment(safeDecode(hash), queryPayload && safeDecode(queryPayload)), queryPayload !== null);
      pushDebug(`Hash payload detected (${hashPayload.length} chars)`);
    } else if (queryPayload) {
      installFragment(safeDecode(queryPayload), true);
      pushDebug(`Query payload normalized to hash (${hashPayload.length} chars)`);
    } else {
      pushDebug('No encrypted payload found in URL on initial load');
    }
  });

  function openLinkFromHash() {
    const hash = window.location.hash;
    if (isCapsuleFragment(hash.slice(1))) {
      window.location.replace(`/tools/time-capsule${hash}`);
      return;
    }
    if (hash.length <= 1) return;
    let next: string;
    try { next = decodeURIComponent(hash.slice(1)); } catch { return; }
    if (loading) {
      const { fragment } = splitShareKey(next);
      if (fragment !== next) showFragment(fragment);
      return;
    }
    if (next === hashPayload) return;
    resetReceiveState();
    installFragment(next);
    pushDebug(`Hash payload replaced (${hashPayload.length} chars)`);
  }

  onMount(() => {
    window.addEventListener('hashchange', openLinkFromHash);
    const launchQueue = (window as { launchQueue?: { setConsumer(consumer: (params: { files?: readonly FileSystemFileHandle[] }) => void): void } }).launchQueue;
    launchQueue?.setConsumer(async ({ files }) => {
      const handle = files?.[0];
      if (handle) await acceptDroppedPickFile(await handle.getFile());
    });
    return () => window.removeEventListener('hashchange', openLinkFromHash);
  });

  function selectFile(file: File | null, slot: 'encrypted' | 'stego') {
    resetReceiveState();
    if (window.location.hash) history.replaceState(null, '', window.location.pathname);
    if (slot === 'stego') stegoFile = file;
    else encryptedFile = file;
    entryMode = 'file';
  }

  function handleStegoFile(e: Event) {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (file && !loading) selectFile(file, 'stego');
  }

  async function tryLoadShareDrop(file: File): Promise<boolean> {
    if (!file.name.endsWith('.json') && file.type !== 'application/json') return false;
    try {
      const text = await file.text();
      const drop = parseShareDrop(text);
      if ('error' in drop) return false;
      resetReceiveState();
      installFragment(drop.fragment, true);
      pushDebug(`Offline drop file loaded (${drop.fragment.length} chars)`);
      return true;
    } catch {
      return false;
    }
  }

  async function handleEncryptedFile(e: Event) {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file || loading) return;
    if (!(await tryLoadShareDrop(file))) selectFile(file, 'encrypted');
  }

  function isLikelyImageFile(file: File): boolean {
    if (file.type.startsWith('image/')) return true;
    return /\.(png|jpe?g|gif|webp|bmp|ico)$/i.test(file.name);
  }

  async function acceptDroppedPickFile(file: File) {
    if (loading || await tryLoadShareDrop(file)) return;
    selectFile(file, isLikelyImageFile(file) ? 'stego' : 'encrypted');
  }

  function handlePickFileDragOver(e: DragEvent) {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    pickFileDragging = true;
  }

  function handlePickFileDragLeave() {
    pickFileDragging = false;
  }

  function handlePickFileDrop(e: DragEvent) {
    e.preventDefault();
    pickFileDragging = false;
    const file = e.dataTransfer?.files?.[0];
    if (file) void acceptDroppedPickFile(file);
  }

  function acceptFragment(fragment: string) {
    const decoded = safeDecode(fragment);
    if (!parseShareFragment(decoded)) return false;
    resetReceiveState();
    installFragment(decoded, true);
    pushDebug(`Manual link accepted (${decoded.length} chars)`);
    return true;
  }

  function applyLinkDraft() {
    linkError = '';
    const raw = linkDraft.trim();
    if (!raw) {
      linkError = t(dict, 'tools.decryptForm.empty.linkInvalid');
      return;
    }
    const stripped = raw.replace(/^#/, '');
    const target = classifyQrText(raw, window.location);
    if (target.kind === 'receive') {
      const hash = target.href.includes('#') ? target.href.slice(target.href.indexOf('#') + 1) : '';
      if (acceptFragment(hash)) return;
    }
    if (target.kind === 'link') {
      try {
        const url = new URL(target.url);
        if (isReceivePath(url.pathname)) {
          const payload = receivePayload(url);
          if (payload && acceptFragment(payload)) return;
        }
      } catch {}
    }
    if (acceptFragment(stripped)) return;
    linkError = t(dict, 'tools.decryptForm.empty.linkInvalid');
  }

  function focusEntryView(mode: EntryMode) {
    if (mode === 'link') document.getElementById('decrypt-link')?.focus();
    else if (mode === 'pick') pickLinkEntry?.focus();
    else viewBackButton?.focus();
  }

  async function chooseEntry(mode: EntryMode) {
    entryMode = mode;
    linkError = '';
    if (mode !== 'link') linkDraft = '';
    await tick();
    focusEntryView(mode);
  }

  async function backToPick() {
    entryMode = 'pick';
    linkError = '';
    linkDraft = '';
    await tick();
    focusEntryView('pick');
  }

  async function fillPasswordFromPasskey() {
    if (!hashPayload || passkeyLoading) return;
    const requested = hashPayload;
    passkeyLoading = true;
    error = '';
    let value: string | null = null;
    try { value = await loadSharePassword(requested); } catch {}
    passkeyLoading = false;
    if (hashPayload !== requested) return;
    if (value) password = value;
    else error = t(dict, 'tools.decryptForm.passkeyMiss');
  }

  async function markViewOnceConsumed(fragment: string) {
    const marker = await viewOnceMarker(fragment);
    try { if (marker) sessionStorage.setItem(marker, '1'); } catch {}
    try { history.replaceState(null, '', window.location.pathname); } catch {}
    forgetShare();
  }

  async function alreadyBurned(fragment: string): Promise<boolean> {
    const marker = await viewOnceMarker(fragment);
    try { return !!marker && sessionStorage.getItem(marker) === '1'; } catch { return false; }
  }

  async function handleDecrypt() {
    if (loading) return;
    error = '';
    resetOpenResult();
    setProgress('', '');
    debugLog = [];

    pushDebug(`Decrypt requested: hasHash=${hasHash}, hashLength=${hashPayload.length}, stegoFile=${stegoFile ? `${stegoFile.name} (${stegoFile.size} bytes)` : 'none'}`);
    senderChecked = false;
    openedSender = null;
    if (hasHash && unlockTime !== undefined && unlockTime > Date.now()) {
      error = lockedMessage(unlockTime);
      return;
    }
    if (needsKey) {
      if (!keyReady) {
        error = t(dict, 'tools.decryptForm.key.noKey');
        return;
      }
      const unlocked = await unlockIdentity(keyReady.kind === 'password' ? keyPassword : undefined);
      if ('error' in unlocked) {
        error = keyErrorText(dict, unlocked.error);
        return;
      }
      unlocked.identity.pqSecret.fill(0);
      activeKemSecret = unlocked.identity.kemSecret;
    } else if (!password) {
      error = t(dict, 'tools.decryptForm.errorPasswordRequired');
      pushDebug('Validation failed: missing password');
      return;
    }

    loading = true;
    try {
      if (encryptedFile && !hasHash) {
        pushDebug('Using encrypted file as source');
        await decryptFromEncryptedFile();
      } else if (stegoFile && !hasHash) {
        pushDebug('Using stego image as source');
        await decryptFromStego();
      } else if (hashPayload) {
        pushDebug('Using URL payload as source');
        await decryptFromHash();
      } else {
        error = t(dict, 'tools.decryptForm.errorNoData');
        pushDebug('Validation failed: no payload source available');
      }
    } catch (e: any) {
      console.error('Decrypt error', e);
      error = e instanceof Notice ? e.message : t(dict, 'tools.decryptForm.errorDecryptFailed');
      if (!(e instanceof Notice)) void tick().then(() => refuse(document.getElementById('decrypt-pass')));
      pushDebug(`Decrypt failed: ${e?.message || 'unknown error'}`);
    } finally {
      activeKemSecret?.fill(0);
      activeKemSecret = null;
      if (keyPassword) keyPassword = '';
      loading = false;
    }
  }

  async function decryptFromStego() {
    setProgress(t(dict, 'tools.decryptForm.progressReadingTitle'), t(dict, 'tools.decryptForm.progressReadingDetail'));
    const buffer = new Uint8Array(await stegoFile!.arrayBuffer());
    pushDebug(`Stego image loaded (${buffer.byteLength} bytes)`);
    const extracted = await extractStego(buffer);
    if (!extracted) {
      pushDebug('Stego extraction returned no hidden data');
      throw new Error(t(dict, 'tools.decryptForm.errorNoHiddenData'));
    }
    pushDebug(`Stego extraction succeeded (${extracted.byteLength} bytes)`);

    const text = new TextDecoder().decode(extracted);

    if (text.startsWith('http')) {
      setProgress(t(dict, 'tools.decryptForm.progressFollowingTitle'), t(dict, 'tools.decryptForm.progressFollowingDetail'));
      const url = new URL(text);
      const innerHash = url.hash.slice(1);
      pushDebug(`Stego payload contained URL ${url.origin}${url.pathname}, hashLength=${innerHash.length}`);
      if (innerHash) {
        const inner = splitShareKey(decodeURIComponent(innerHash));
        hashPayload = inner.fragment;
        if (inner.password !== null) password = inner.password;
        pushDebug(`Inner hash payload accepted (${hashPayload.length} chars)`);
        await decryptFromHash();
      } else {
        pushDebug('Stego URL had no encrypted hash payload');
        throw new Error(t(dict, 'tools.decryptForm.errorNoEncryptedPayload'));
      }
    } else {
      pushDebug('Stego payload was not a supported URL');
      throw new Error(t(dict, 'tools.decryptForm.errorUnexpectedStego'));
    }
  }

  async function decryptFromEncryptedFile() {
    setProgress(t(dict, 'tools.decryptForm.progressDecryptingTitle'), t(dict, 'tools.decryptForm.progressDecryptingDetail'));
    const buffer = new Uint8Array(await encryptedFile!.arrayBuffer());
    pushDebug(`Encrypted file loaded (${buffer.byteLength} bytes, name=${encryptedFile!.name})`);

    try {
      const { data: decryptedData, name } = await openEncrypted(buffer);
      pushDebug(`Decrypted successfully (${decryptedData.byteLength} bytes, original name=${name})`);
      presentFile(decryptedData, name);
      return;
    } catch (e: any) {
      if (e instanceof Notice) throw e;
      pushDebug(`decryptData failed: ${e?.message || 'unknown'}, trying stego extraction...`);
    }

    try {
      const extracted = await extractStego(buffer);
      if (extracted) {
        pushDebug(`Stego extraction succeeded (${extracted.byteLength} bytes), decrypting inner payload...`);
        const { data: decryptedData, name } = await openEncrypted(extracted);
        pushDebug(`Inner payload decrypted (${decryptedData.byteLength} bytes, name=${name})`);
        presentFile(decryptedData, name);
        return;
      }
    } catch (e: any) {
      if (e instanceof Notice) throw e;
      pushDebug(`Stego+decrypt failed: ${e?.message || 'unknown'}`);
    }

    throw new Error(t(dict, 'tools.decryptForm.errorDecryptFailed'));
  }

  async function decryptFromHash() {
    setProgress(t(dict, 'tools.decryptForm.progressDecryptingTitle'), t(dict, 'tools.decryptForm.progressDecryptingDetail'));
    pushDebug(`Decoding hash payload (${hashPayload.length} chars)`);
    if (await alreadyBurned(hashPayload)) {
      throw new Notice(t(dict, 'tools.decryptForm.viewOnceGone'));
    }
    const link: ShareLink | null = parseShareFragment(hashPayload);
    if (!link) throw new Error(t(dict, 'tools.decryptForm.errorUnsupportedVersion'));
    const bytes = base64UrlDecode(link.payload);
    if (link.recipients) {
      const listed = JSON.parse(new TextDecoder().decode(await gunzipBytes(bytes))) as any;
      if (listed?.v !== 3 || listed.mode !== 'recipients') throw new Error(t(dict, 'tools.decryptForm.errorUnsupportedVersion'));
      await openUploadedShare(listed);
      return;
    }
    let timeSecret: Uint8Array | undefined;
    if (link.lock) {
      const unlock = roundTime(link.lock.round);
      if (unlock > Date.now()) throw new Notice(lockedMessage(unlock));
      setProgress(t(dict, 'tools.decryptForm.progressBeaconTitle'), t(dict, 'tools.decryptForm.progressBeaconDetail'));
      try {
        timeSecret = await unlockTimeSecret(link.lock);
      } catch (e: any) {
        pushDebug(`Time lock failed: ${e?.message || 'unknown'}`);
        throw new Notice(t(dict, 'shareLink.beaconFailed'));
      }
      pushDebug(`Time lock for round ${link.lock.round} opened`);
    }
    pushDebug(`Decoded outer payload to ${bytes.byteLength} bytes`);
    const openedBytes = await openPassword(bytes, password, timeSecret);
    // v2 links seal the gzip bytes directly; the v1 path wrapped them in a base64 string first. The gzip magic
    // tells the two apart, so older links keep opening unchanged.
    let compressed: Uint8Array;
    if (openedBytes.length >= 2 && openedBytes[0] === 0x1f && openedBytes[1] === 0x8b) {
      compressed = openedBytes;
      pushDebug(`Outer payload holds ${compressed.byteLength} gzip bytes`);
    } else {
      const compressedB64 = new TextDecoder().decode(openedBytes);
      pushDebug(`Outer payload decrypted to base64 string (${compressedB64.length} chars)`);
      compressed = Uint8Array.from(atob(compressedB64), c => c.charCodeAt(0));
      pushDebug(`Outer payload base64-decoded to ${compressed.byteLength} bytes`);
    }

    const decompressed = await gunzipBytes(compressed);
    pushDebug(`Outer payload gunzipped to ${decompressed.byteLength} bytes`);

    const data = JSON.parse(new TextDecoder().decode(decompressed)) as any;
    pushDebug(`Outer payload parsed: mode=${data.mode || 'unknown'}, version=${data.v ?? 'unknown'}`);

    if (data.v !== 1 && data.v !== 2) {
      throw new Error(t(dict, 'tools.decryptForm.errorUnsupportedVersion'));
    }

    if (data.mode === 'inline') {
      await handleInlinePayload(data);
      if (data.once === true || link.burn) {
        await markViewOnceConsumed(hashPayload);
        burnedNotice = t(dict, 'tools.decryptForm.viewOnceBurned');
      }
    } else if (data.mode === 'upload') {
      await openUploadedShare(data, timeSecret, link.burn === true);
      if (link.burn) {
        await markViewOnceConsumed(hashPayload);
        burnedNotice = t(dict, 'tools.decryptForm.burnOpened');
      }
    } else {
      throw new Error(t(dict, 'tools.decryptForm.errorUnknownMode'));
    }
  }

  function presentFile(bytes: Uint8Array, name: string) {
    openedFileName = name;
    const mime = mimeFromName(name);
    openedFileMime = mime;
    previewType = detectPreview(mime, name);

    const copy = new Uint8Array(bytes);
    const blob = new Blob([copy], { type: mime });
    openedFileUrl = URL.createObjectURL(blob);

    if (previewType === 'zip') {
      const listing = parseZipDirectory(bytes);
      const tree = buildZipTree(listing.entries);
      openedZipEntries = listing.entries;
      zipTree = tree.nodes;
      previewTruncated = listing.truncated || tree.truncated;
      pushDebug(`ZIP archive: ${openedZipEntries.length} entries parsed`);
    } else if (previewType === 'none') {
      prepareTextualPreview(bytes, name);
    }

    pushDebug(`Prepared output file ${name} (${bytes.byteLength} bytes, mime=${mime}, preview=${previewType})`);
    setProgress(t(dict, 'tools.decryptForm.progressReadyTitle'), t(dict, 'tools.decryptForm.progressReadyFile'));
  }

  async function handleInlinePayload(data: any) {
    if (data.kind === 'text') {
      pushDebug(`Inline text payload opened (${(data.text || '').length} chars)`);
      setProgress(t(dict, 'tools.decryptForm.progressReadyTitle'), t(dict, 'tools.decryptForm.progressReadyText'));
      openedText = data.text || '';
    } else if (data.kind === 'file' && data.data) {
      const binary = atob(data.data);
      const buf = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) buf[i] = binary.charCodeAt(i);
      pushDebug(`Inline file payload opened (${buf.byteLength} bytes, name=${data.name || 'download'})`);
      presentFile(buf, data.name || 'download');
    } else {
      throw new Error(t(dict, 'tools.decryptForm.errorUnsupportedInline'));
    }
  }

  async function openUploadedShare(data: any, timeSecret?: Uint8Array, burn = false) {
    const urls = downloadSources(data.urls);
    const isStego: boolean = data.stego ?? false;
    pushDebug(`Upload payload opened: sources=${urls.length}, stego=${isStego}`);

    if (urls.length === 0) throw new Error(t(dict, 'tools.decryptForm.errorNoDownloadUrls'));

    const source = await downloadFirstSource(urls, {
      onSource: (url) => {
        transferMeter.reset();
        transferSnap = null;
        setProgress(t(dict, 'tools.decryptForm.progressFetchingTitle'), t(dict, 'tools.decryptForm.progressFetchingDetail'));
        pushDebug(`Trying download source ${url}`);
      },
      onResponse: (status, url) => {
        pushDebug(`Proxy fetch response HTTP ${status} for ${url}`);
        if (burn && status === 404) throw new Notice(t(dict, 'tools.decryptForm.burnGone'));
      },
      onProgress: onTransferProgress,
      onFailure: (url, reason) => pushDebug(`Source ${url} failed: ${reason}`),
    });
    if (!source) throw new Error(t(dict, 'tools.decryptForm.errorAllSourcesFailed'));
    pushDebug(`Downloaded blob (${source.bytes.byteLength} bytes)`);

    let fileBytes = source.bytes;
    if (source.sendEncrypted) {
      pushDebug('Decrypting Send ECE layer client-side...');
      fileBytes = await decryptSendBlob(fileBytes, source.url, pushDebug);
    }

    setProgress(t(dict, 'tools.decryptForm.progressDownloadedTitle'), t(dict, 'tools.decryptForm.progressDownloadedDetail'));

    let encrypted = fileBytes;
    if (isStego) {
      setProgress(t(dict, 'tools.decryptForm.progressExtractingTitle'), t(dict, 'tools.decryptForm.progressExtractingDetail'));
      const extracted = await extractStego(fileBytes);
      if (!extracted) throw new Error(t(dict, 'tools.decryptForm.errorNoHiddenData'));
      encrypted = extracted;
      pushDebug(`Extracted encrypted payload from image (${encrypted.byteLength} bytes)`);
    } else {
      pushDebug(`Using raw encrypted payload (${encrypted.byteLength} bytes)`);
    }

    const { data: decryptedData, name } = await openEncrypted(encrypted, timeSecret);
    pushDebug(`Inner payload decrypted successfully (${decryptedData.byteLength} bytes, name=${name})`);

    if (name.endsWith('.txt') && decryptedData.length < 100_000) {
      const text = new TextDecoder().decode(decryptedData);
      const isPrintable = !/[\x00-\x08\x0E-\x1F]/.test(text.slice(0, 200));
      if (isPrintable) {
        openedText = text;
        pushDebug(`Printable text result detected (${text.length} chars)`);
        setProgress(t(dict, 'tools.decryptForm.progressReadyTitle'), t(dict, 'tools.decryptForm.progressReadyText'));
        return;
      }
    }

    presentFile(decryptedData, name);
  }

  function downloadFile() {
    if (!openedFileUrl || !openedFileName) return;
    const a = document.createElement('a');
    a.href = openedFileUrl;
    a.download = openedFileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
</script>
<div class="stack text-left">
  {#if hasHash}
    <p class="status status--ok">{t(dict, shareLink?.recipients ? 'tools.decryptForm.key.payloadFound' : linkCarriedKey ? 'tools.decryptForm.payloadFoundKey' : 'tools.decryptForm.payloadFound')}</p>
    {#if shareLink}
      <ShareLinkFacts {dict} {locale} expires={shareLink.expires} burn={shareLink.burn} unlock={unlockTime} />
    {/if}
  {:else if entryMode === 'pick'}
    <p class="label" id="decrypt-entry-label">{t(dict, 'tools.decryptForm.empty.title')}</p>
    <div class="decrypt-entry" role="group" aria-labelledby="decrypt-entry-label">
      <button type="button" class="dropzone" bind:this={pickLinkEntry} on:click={() => chooseEntry('link')}>
        <Icon name="link" size={20} />
        <span class="dropzone__title">{t(dict, 'tools.decryptForm.empty.linkTitle')}</span>
        <span>{t(dict, 'tools.decryptForm.empty.linkHint')}</span>
      </button>
      <button type="button" class="dropzone" on:click={() => chooseEntry('scan')}>
        <Icon name="scan" size={20} />
        <span class="dropzone__title">{t(dict, 'tools.decryptForm.empty.scanTitle')}</span>
        <span>{t(dict, 'tools.decryptForm.empty.scanHint')}</span>
      </button>
      <button
        type="button"
        class="dropzone"
        class:dropzone--dragging={pickFileDragging}
        on:click={() => chooseEntry('file')}
        on:dragover={handlePickFileDragOver}
        on:dragleave={handlePickFileDragLeave}
        on:drop={handlePickFileDrop}
      >
        <Icon name="file" size={20} />
        <span class="dropzone__title">{t(dict, 'tools.decryptForm.empty.fileTitle')}</span>
        <span>{t(dict, 'tools.decryptForm.empty.fileHint')}</span>
      </button>
    </div>
  {:else if entryMode === 'link'}
    <button type="button" class="btn-ghost btn-sm flush-start justify-self-start" on:click={backToPick}><Icon name="chevron-left" />{t(dict, 'common.back')}</button>
    <form class="stack" on:submit|preventDefault={applyLinkDraft}>
      <div class="field">
        <label class="label" for="decrypt-link">{t(dict, 'tools.decryptForm.empty.linkLabel')}<span class="label__required" aria-hidden="true">*</span></label>
        <input
          id="decrypt-link"
          class="input input--mono"
          type="text"
          bind:value={linkDraft}
          placeholder={t(dict, 'tools.decryptForm.empty.linkPlaceholder')}
          autocomplete="off"
          spellcheck="false"
          aria-required="true"
          aria-invalid={linkError ? 'true' : undefined}
          aria-describedby={linkError ? 'decrypt-link-error' : undefined}
          aria-errormessage={linkError ? 'decrypt-link-error' : undefined}
          on:input={() => { linkError = ''; }}
        />
        {#if linkError}
          <p id="decrypt-link-error" class="field-error" role="alert">{linkError}</p>
        {/if}
      </div>
      <button type="submit" class="btn btn-block">{t(dict, 'tools.decryptForm.empty.linkApply')}</button>
    </form>
  {:else if entryMode === 'scan'}
    <button type="button" class="btn-ghost btn-sm flush-start justify-self-start" bind:this={viewBackButton} on:click={backToPick}><Icon name="chevron-left" />{t(dict, 'common.back')}</button>
    <QrScanner {dict} />
  {:else}
    <button type="button" class="btn-ghost btn-sm flush-start justify-self-start" bind:this={viewBackButton} disabled={loading} on:click={() => { resetReceiveState(); backToPick(); }}><Icon name="chevron-left" />{t(dict, 'common.back')}</button>
    <div class="grid gap-3 *:min-w-0 sm:grid-cols-2">
      {#if encryptedFile}
        <div class="dropzone dropzone--active">
          <Icon name="circle-check-big" size={20} class="text-accent" />
          <span class="dropzone__title max-w-full truncate">{encryptedFile.name}</span>
          <span class="font-mono tabular-nums">{encryptedFile.size < 1024 * 1024 ? `${(encryptedFile.size / 1024).toFixed(1)} KB` : `${(encryptedFile.size / (1024 * 1024)).toFixed(1)} MB`}</span>
          <button type="button" class="btn-ghost btn-sm" disabled={loading} on:click={() => selectFile(null, 'encrypted')}>{t(dict, 'tools.decryptForm.upload.remove')}</button>
        </div>
      {:else}
        <label class="dropzone" for="decrypt-enc">
          <Icon name="lock" size={20} />
          <span class="dropzone__title">{t(dict, 'tools.decryptForm.upload.encryptedFile')}</span>
          <span>{t(dict, 'tools.decryptForm.upload.encFileHint')}</span>
          <input id="decrypt-enc" type="file" class="sr-only" on:change={handleEncryptedFile} />
        </label>
      {/if}
      {#if stegoFile}
        <div class="dropzone dropzone--active">
          <Icon name="circle-check-big" size={20} class="text-accent" />
          <span class="dropzone__title max-w-full truncate">{stegoFile.name}</span>
          <button type="button" class="btn-ghost btn-sm" disabled={loading} on:click={() => selectFile(null, 'stego')}>{t(dict, 'tools.decryptForm.upload.remove')}</button>
        </div>
      {:else}
        <label class="dropzone" for="decrypt-stego">
          <Icon name="image" size={20} />
          <span class="dropzone__title">{t(dict, 'tools.decryptForm.upload.stegoImage')}</span>
          <span>{t(dict, 'tools.decryptForm.upload.stegoHint')}</span>
          <input id="decrypt-stego" type="file" accept="image/*" class="sr-only" on:change={handleStegoFile} />
        </label>
      {/if}
    </div>
  {/if}

  {#if burnedNotice}
    <p class="status status--warn burn-notice">
      <Icon name="flame" />
      <span class:burn-notice__text--waiting={!!burnText}>{burnedNotice}</span>
      {#if burnText}<span class="burn-notice__link" aria-hidden="true">{burnText}</span>{/if}
    </p>
  {/if}
  <p class="sr-only" role="status">{resultAnnouncement}</p>

  {#if hasPayloadSource}
    <form class="stack" on:submit|preventDefault={handleDecrypt}>
      {#if needsKey}
        {#if !hasHash}
          <p class="status status--ok">{t(dict, 'tools.decryptForm.key.fileFound')}</p>
        {/if}
        {#if keyState && !keyReady}
          <p class="status status--warn">{t(dict, 'tools.decryptForm.key.noKey')}</p>
          <a href="/keys" class="btn-link justify-self-start"><Icon name="user-key" />{t(dict, 'tools.decryptForm.key.manage')}</a>
        {:else if keyReady?.kind === 'password'}
          <div class="field">
            <label class="label" for="decrypt-key-pass">{t(dict, 'keys.me.passwordLabel')}<span class="label__required" aria-hidden="true">*</span></label>
            <input id="decrypt-key-pass" type="password" class="input" bind:value={keyPassword} autocomplete="off" aria-required="true" />
          </div>
        {/if}
        <button class="btn btn-block" type="submit" aria-busy={loading} disabled={!keyReady}><Icon name="key" />{t(dict, 'tools.decryptForm.key.unlock')}</button>
      {:else if linkCarriedKey && !passwordError}
        <button class="btn btn-block" type="submit" aria-busy={loading}><Icon name="lock-keyhole-open" />{t(dict, 'tools.decryptForm.open')}</button>
      {:else}
      <div class="field">
        <label class="label" for="decrypt-pass">{t(dict, 'tools.decryptForm.passwordLabel')}<span class="label__required" aria-hidden="true">*</span></label>
        <input
          id="decrypt-pass"
          type="password"
          class="input"
          bind:value={password}
          autocomplete="off"
          data-lpignore="true"
          data-1p-ignore
          data-bwignore="true"
          placeholder={t(dict, 'tools.decryptForm.passwordPlaceholder')}
          aria-required="true"
          aria-invalid={passwordError ? 'true' : undefined}
          aria-describedby={passwordError ? 'decrypt-pass-error' : undefined}
          aria-errormessage={passwordError ? 'decrypt-pass-error' : undefined}
          on:input={() => { if (passwordError) error = ''; }}
        />
        {#if passwordError}
          <p id="decrypt-pass-error" class="field-error" role="alert">{passwordError}</p>
        {/if}
        {#if hasHash}
          <button type="button" class="btn-ghost btn-sm flush-start justify-self-start" aria-busy={passkeyLoading} disabled={loading} on:click={fillPasswordFromPasskey}><Icon name="key" />{t(dict, 'tools.decryptForm.passkeyUnlock')}</button>
        {/if}
      </div>

      <button class="btn btn-block" type="submit" aria-busy={loading}>{t(dict, 'tools.decryptForm.decrypt')}</button>
      {/if}
    </form>
  {/if}

  {#if loading}
    <ProgressPulse
      title={progressTitle || t(dict, 'tools.decryptForm.progressDefaultTitle')}
      detail={progressDetail || t(dict, 'tools.decryptForm.progressDefaultDetail')}
      compact={true}
      ratio={transferBar}
      transferLine={transferLine}
    />
  {/if}
  {#if error && !passwordError}
    <p class="status status--error" role="alert">{error}</p>
  {/if}

  {#if senderChecked && (openedText || openedFileName)}
    {#if !openedSender}
      <p class="status">{t(dict, 'tools.decryptForm.key.unsigned')}</p>
    {:else if openedSender.own}
      <p class="status status--ok">{t(dict, 'tools.decryptForm.key.fromYou')}</p>
    {:else if openedSender.contact}
      <p class="status {openedSender.contact.verified ? 'status--ok' : 'status--warn'}">{t(dict, openedSender.contact.verified ? 'tools.decryptForm.key.fromContact' : 'tools.decryptForm.key.fromUnverified').replace('{name}', openedSender.contact.name)}</p>
    {:else}
      <div class="status status--warn">
        <div>
          <p class="status__title">{t(dict, 'tools.decryptForm.key.fromUnknown').replace('{name}', openedSender.card.name || '–')}</p>
          <p>{t(dict, 'keys.fingerprint')}: <span class="font-mono tabular-nums">{openedSender.print}</span></p>
        </div>
      </div>
      <a href="/keys#{cardToText(openedSender.card)}" class="btn-link justify-self-start" target="_blank" rel="noopener"><Icon name="user-key" />{t(dict, 'tools.decryptForm.key.addSender')}</a>
    {/if}
  {/if}

  {#if openedText && !openedFileName}
    <div class="field">
      <div class="output-head">
        <span class="label">{t(dict, 'tools.decryptForm.decryptedMessage')}</span>
        <CopyButton text={openedText} label={t(dict, 'common.copy')} copiedLabel={t(dict, 'common.copied')} />
      </div>
      <div class="output output--ok decrypt-reveal">{openedText}{#if revealOn}<span class="decrypt-reveal-veil" aria-hidden="true">{revealText}</span>{/if}</div>
      {#if previewTruncated}
        <p class="hint">{t(dict, 'tools.decryptForm.previewTruncated')}</p>
      {/if}
    </div>
  {/if}

  {#if openedFileName}
    <div class="stack">
      <p class="status status--ok">{t(dict, 'tools.decryptForm.fileDecrypted')} {openedFileName}</p>
      {#if previewType === 'image'}
        <img src={openedFileUrl} alt={openedFileName} use:pixelReveal class="max-w-full rounded-lg border border-line-soft" />
      {:else if previewType === 'video' && openedFileUrl}
        {#key openedFileUrl}
          <video controls class="max-w-full rounded-lg border border-line-soft" use:loadMedia={openedFileUrl}></video>
        {/key}
      {:else if previewType === 'audio' && openedFileUrl}
        {#key openedFileUrl}
          <audio controls class="w-full" use:loadMedia={openedFileUrl}></audio>
        {/key}
      {:else if previewType === 'pdf'}
        <iframe sandbox="" src={openedFileUrl} title={openedFileName} class="h-[70vh] w-full rounded-lg border border-line-soft"></iframe>
      {:else if previewType === 'zip' && zipTree.length > 0}
        <div class="decrypt-preview">
          <div class="decrypt-preview__head">
            <Icon name="folder" />
            <span>{openedZipEntries.filter(e => !e.isDir).length} {t(dict, 'tools.decryptForm.upload.files')}</span>
          </div>
          <ul class="decrypt-preview__body m-0 list-none p-0 font-mono text-sm">
            {#each zipTree as node}
              <li class="flex items-center gap-1.5 py-1 pr-3" style="padding-left: {12 + node.depth * 16}px">
                {#if node.isDir}
                  <Icon name="folder" class="shrink-0 text-warn" />
                  <span class="font-semibold text-text">{node.label}</span>
                {:else}
                  <Icon name="file" class="shrink-0 text-muted" />
                  <span class="flex-1 truncate text-text">{node.label}</span>
                  <span class="shrink-0 text-xs text-muted tabular-nums">{node.size < 1024 ? `${node.size} B` : node.size < 1048576 ? `${(node.size / 1024).toFixed(1)} KB` : `${(node.size / 1048576).toFixed(1)} MB`}</span>
                {/if}
              </li>
            {/each}
          </ul>
        </div>
        {#if previewTruncated}
          <p class="hint">{t(dict, 'tools.decryptForm.previewTruncated')}</p>
        {/if}
      {:else if previewType === 'env' && openedEnvEntries.length > 0}
        <div class="decrypt-preview">
          <div class="decrypt-preview__head">
            <Icon name="lock" class="text-warn" />
            <span>{t(dict, 'tools.decryptForm.upload.envHeader')}</span>
          </div>
          <div class="decrypt-preview__body font-mono text-sm">
            {#each openedEnvEntries as entry, i}
              {#if entry.isComment}
                <div class="px-4 py-1 text-muted">{entry.key}</div>
              {:else}
                <div class="flex items-center">
                  <span class="shrink-0 px-4 py-1.5 font-semibold text-accent">{entry.key}</span>
                  <span class="text-muted">=</span>
                  {#if entry.visible}
                    <span class="flex-1 break-all px-2 py-1.5 text-text">{entry.value}</span>
                  {:else}
                    <span class="flex-1 px-2 py-1.5 text-muted">••••••••</span>
                  {/if}
                  <button
                    type="button"
                    class="btn-ghost btn-sm btn-icon shrink-0"
                    on:click={() => { openedEnvEntries[i].visible = !openedEnvEntries[i].visible; openedEnvEntries = openedEnvEntries; }}
                    aria-label={`${t(dict, 'tools.decryptForm.showSecret')}: ${entry.key}`}
                    aria-pressed={entry.visible}
                    title={t(dict, entry.visible ? 'tools.decryptForm.hideSecret' : 'tools.decryptForm.showSecret')}
                  >
                    <Icon name={entry.visible ? 'eye-off' : 'eye'} />
                  </button>
                </div>
              {/if}
            {/each}
          </div>
        </div>
      {:else if previewType === 'csv'}
        <div class="decrypt-preview">
          <div class="decrypt-preview__body">
            <table class="min-w-full text-sm">
              {#if openedCsvRows.length}
                <thead>
                  <tr class="bg-surface-2">
                    {#each openedCsvRows[0] as cell}
                      <th scope="col" class="max-w-[240px] whitespace-pre-wrap break-words px-3 py-2 text-left align-top font-mono font-semibold text-text">{cell}</th>
                    {/each}
                  </tr>
                </thead>
              {/if}
              <tbody>
                {#each openedCsvRows.slice(1) as row}
                  <tr class="border-t border-line-soft">
                    {#each row as cell}
                      <td class="max-w-[240px] whitespace-pre-wrap break-words px-3 py-2 align-top font-mono text-text">{cell}</td>
                    {/each}
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </div>
        {#if previewTruncated}
          <p class="hint">{t(dict, 'tools.decryptForm.previewTruncated')}</p>
        {/if}
      {:else if previewType === 'code'}
        <div class="decrypt-preview">
          <div class="decrypt-preview__head justify-between">
            <span>{t(dict, 'tools.decryptForm.previewCode')}</span>
            <span class="font-mono">{openedCodeLanguage}</span>
          </div>
          <pre class="decrypt-preview__body m-0 whitespace-pre-wrap break-words p-4 font-mono text-sm leading-6 text-text"><code class="decrypt-code" data-language={openedCodeLanguage}>{@html openedCodeHtml}</code></pre>
        </div>
        {#if previewTruncated}
          <p class="hint">{t(dict, 'tools.decryptForm.previewTruncated')}</p>
        {/if}
      {:else if previewType === 'text'}
        <div class="output output--scroll max-h-[70vh]">{openedText}</div>
        {#if previewTruncated}
          <p class="hint">{t(dict, 'tools.decryptForm.previewTruncated')}</p>
        {/if}
      {/if}
      {#if openedFileUrl}
        <div class="actions max-sm:flex-col max-sm:items-stretch">
          <button type="button" class="btn max-w-full min-w-0" on:click={downloadFile}><Icon name="download" /><span class="min-w-0 truncate">{t(dict, 'tools.decryptForm.download')} {openedFileName}</span></button>
        </div>
      {/if}
    </div>
  {/if}
</div>
<style>
  .decrypt-reveal {
    position: relative;
  }

  .decrypt-reveal-veil {
    position: absolute;
    inset: 0;
    background: inherit;
    padding: inherit;
    font: inherit;
    white-space: inherit;
    word-break: inherit;
    pointer-events: none;
  }
</style>
