<script lang="ts">
  import { onMount, onDestroy, tick } from 'svelte';
  import { arrive, burnAway, pulse } from '../../lib/motion';
  import { readLimited } from '../../lib/httpLimits';
  import { openPassword } from '../../lib/passwordEnvelope';
  import { decryptData } from '../../lib/fileCrypto';
  import { decryptForRecipient, isRecipientEnvelope } from '../../lib/fileCrypto';
  import { NotForThisKey } from '../../lib/recipientEnvelope';
  import { dropIdentityCache, identityState, unlockIdentity, warmIdentity, type IdentityState } from '../../lib/identityVault';
  import { getWipeEpoch, watchDeviceWipe, wipedSince } from '../../lib/appWipe';
  import { findContact, type Contact } from '../../lib/contacts';
  import { fingerprint, sameKeys, type Card } from '../../lib/identity';
  import { keyErrorText, refuseField } from '../keys/keysUi';
  import { canSniffStego, extractStego, STEGO_SNIFF_BYTES } from '../../lib/pngSteganography';
  import { decryptSendBlob, downloadFirstSource, downloadSources } from '../../lib/sendClient';
  import { formatBytes, TransferMeter, formatTransferLine, transferRatio, type TransferSnapshot } from '../../lib/transferProgress';
  import { t } from '../../lib/t';
  import { haptic } from '../../lib/haptics';
  import type { IconName } from '../../lib/iconManifest';
  import { formatMoment } from '../../lib/when';
  import CopyButton from '../CopyButton.svelte';
  import Icon from '../Icon.svelte';
  import PassphraseField from '../PassphraseField.svelte';
  import QrScanner from '../QrScanner.svelte';
  import ShareLinkFacts from '../share/ShareLinkFacts.svelte';
  import OpenedShare from '../share/OpenedShare.svelte';
  import Button from '../ui/Button.svelte';
  import Field from '../ui/Field.svelte';
  import FileField from '../ui/FileField.svelte';
  import FormActions from '../ui/FormActions.svelte';
  import LockIcon from '../ui/LockIcon.svelte';
  import CapsuleClock from './CapsuleClock.svelte';
  import { cipherSample, linkFault, looksSealed, openingFault, payloadBytes, readPastedLink, type EndedKind } from './receiveLink';
  import { isCapsuleFragment, parseShareFragment, receiveFragment, splitShareKey, viewOnceMarker, type ShareLink } from '../../lib/shareLink';
  import { parseShareDrop } from '../../lib/shareDrop';
  import { hasSharePassword, loadSharePassword } from '../../lib/sharePasswordVault';
  import { roundTime, unlockTimeSecret } from '../../lib/timelock';

  /** Something to say beside the button. Trying again may help. */
  class Notice extends Error {}
  /** Nothing will help. The card says what happened and offers no way to try. */
  class Final extends Error {
    kind: EndedKind;
    constructor(kind: EndedKind) { super(kind); this.kind = kind; }
  }
  class WrongPassword extends Error {}
  /** The file somebody chose has nothing to open in it. */
  class NothingInside extends Error {}

  export let locale = 'en';
  export let dict: Record<string, string>;

  let password = '';
  let error = '';
  let errorField: 'password' | 'keyPassword' | '' = '';
  let ended: EndedKind | null = null;
  let loading = false;
  let slow = false;
  let step: '' | 'time' | 'read' | 'download' | 'unlock' = '';
  let transferSnap: TransferSnapshot | null = null;
  const transferMeter = new TransferMeter();
  let debugLog: string[] = [];
  const ENDED_ICONS: Record<EndedKind, IconName> = { used: 'flame', usedHere: 'flame', expired: 'clock', gone: 'database-x', damaged: 'link', broken: 'file', newer: 'refresh-cw', otherKey: 'key' };
  $: percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 });
  $: transferLine = transferSnap ? formatTransferLine(dict, t, transferSnap, locale) : '';
  $: transferBar = loading && slow && step === 'download' ? transferRatio(transferSnap) : null;

  let hashPayload = '';
  let hasHash = false;
  let linkCarriedKey = false;
  $: shareLink = hashPayload ? parseShareFragment(hashPayload) : null;
  $: unlockTime = shareLink?.lock ? roundTime(shareLink.lock.round) : undefined;

  function lockedMessage(unlock: number): string {
    return t(dict, 'shareLink.lockedUntil').replace('{time}', formatMoment(unlock, locale, Date.now(), 'short'));
  }

  let openedText = '';
  let openedFileName = '';
  let openedFileUrl = '';
  let openedFileMime = '';
  let openedFileSize = 0;
  let openedCodeHtml = '';
  let openedCodeLanguage = '';
  let openedCsvRows: string[][] = [];
  let openedCsvText = '';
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
    openedText = '';
    openedFileName = '';
    openedFileMime = '';
    openedFileSize = 0;
    openedCodeHtml = '';
    openedCodeLanguage = '';
    openedCsvRows = [];
    openedCsvText = '';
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
      openedCsvText = previewText;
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

  let stegoFile: File | null = null;
  let encryptedFile: File | null = null;
  type EntryMode = 'pick' | 'link' | 'scan' | 'file';
  let entryMode: EntryMode = 'pick';
  let linkDraft = '';
  let linkError = '';
  let elsewhere = '';
  let fileError = '';
  let refusedFile: File | null = null;
  let burnedNotice = '';
  let passkeyLoading = false;
  let savedPassword = false;
  let rootEl: HTMLElement;
  let cipherEl: HTMLElement | undefined;
  let ready = false;
  let host = '';
  let canPaste = false;
  let now = Date.now();
  let waited = false;
  /** The link is already destroyed and what it held is ready; the card only shows its last bytes going. */
  let burning = false;
  $: opened = !!(openedText || openedFileName);
  $: if (opened && !burning) haptic('success');

  $: hasPayloadSource = hasHash || !!encryptedFile || !!stegoFile;
  $: chosenFile = encryptedFile ?? stegoFile;

  let keyFile = false;
  let keyState: IdentityState | null = null;
  let keyPassword = '';
  let activeKemSecret: Uint8Array | null = null;
  let senderChecked = false;
  let openedSender: { card: Card; print: string; contact: Contact | null; own: boolean } | null = null;
  $: needsKey = hasHash ? shareLink?.recipients === true : keyFile;
  $: keyReady = keyState?.state === 'ready' ? keyState : null;
  $: sniffing = sniffKeyFile(chosenFile);
  $: void lookBack(hasHash && !loading ? hashPayload : '');

  let sniffing: Promise<void>;
  /** A file has to say what it is before the card turns to it. */
  let checking = false;
  /** The hidden link in a picture can carry its password, like any other link. */
  let fileKeyed = false;
  $: carriedKey = linkCarriedKey || fileKeyed;
  const CLOCK_DOUBT_MS = 24 * 60 * 60 * 1000;
  let overdue = false;
  $: expiresAt = hasHash && shareLink?.expires ? shareLink.expires * 1000 : 0;
  $: fault = hasHash ? linkFault(hashPayload) : null;
  // The clock of this device may be wrong, so around the end only the server knows whether the file is still there.
  $: overdue = expiresAt > 0 && expiresAt <= now;
  $: ending = ended ?? (loading ? null : fault ?? (overdue && expiresAt + CLOCK_DOUBT_MS <= now ? 'expired' as const : null));
  $: waiting = hasHash && unlockTime !== undefined && unlockTime > now;
  $: if (waiting) waited = true;
  $: if (!hasHash) waited = false;
  $: face = (burning ? 'sealed' : opened ? 'opened' : ending ? 'ended' : needsKey && keyState && !keyReady ? 'nokey' : hasHash || (hasPayloadSource && !checking) ? 'sealed' : 'entry') as 'sealed' | 'opened' | 'ended' | 'nokey' | 'entry';
  $: if (ready) document.documentElement.toggleAttribute('data-share-waiting', face !== 'entry');
  $: setTicking(ready && hasHash && !opened && (waiting || !!expiresAt));

  // The share is forgotten before its last bytes have burned on screen, so the card keeps what it was showing.
  $: if (!burning) sealed = {
    name: hasHash ? '' : chosenFile?.name ?? '',
    size: hasHash ? (expiresAt || shareLink?.recipients || shareLink?.burn ? 0 : payloadBytes(hashPayload)) : chosenFile?.size ?? 0,
    cipher: hasHash ? cipherSample(hashPayload) : '',
    expires: shareLink?.expires,
    burn: !!shareLink?.burn,
    unlock: unlockTime,
    keyed: carriedKey,
    byKey: needsKey,
    typed: entryMode !== 'pick',
  };
  $: if (sealed.cipher) openedSeal = sealed.cipher;
  let openedSeal = '';
  let sealed: { name: string; size: number; cipher: string; expires?: number; burn: boolean; unlock?: number; keyed: boolean; byKey: boolean; typed: boolean };

  let clock: ReturnType<typeof setInterval> | undefined;
  function setTicking(on: boolean) {
    clearInterval(clock);
    if (!on) return;
    now = Date.now();
    clock = setInterval(() => { now = Date.now(); }, 1000);
  }

  /** What this browser remembers about the link: that it was opened here once, or a password saved for it. */
  async function lookBack(fragment: string) {
    savedPassword = false;
    if (!fragment) return;
    if (await alreadyBurned(fragment)) {
      if (hashPayload === fragment && !loading) ended = 'usedHere';
      return;
    }
    const saved = await hasSharePassword(fragment);
    if (hashPayload === fragment) savedPassword = saved;
  }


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
    fileKeyed = false;
    checking = !!file;
    if (!file) return;
    try {
      const head = new Uint8Array(await file.slice(0, STEGO_SNIFF_BYTES).arrayBuffer());
      if (isRecipientEnvelope(head)) {
        if (file === (encryptedFile ?? stegoFile)) keyFile = true;
        return;
      }
      if (looksSealed(head)) return;
      if (!canSniffStego(head, file.size)) {
        if (!isLikelyImageFile(file)) refuseFile(file, 'unknown');
        return;
      }
      const extracted = await extractStego(new Uint8Array(await file.arrayBuffer()));
      if (!extracted) refuseFile(file, 'nothingHidden');
      else if (file !== (encryptedFile ?? stegoFile)) return;
      else if (isRecipientEnvelope(extracted)) keyFile = true;
      else fileKeyed = hiddenFragment(extracted)?.password != null;
    } catch {} finally {
      if (file === (encryptedFile ?? stegoFile)) checking = false;
    }
  }

  /** Nobody is asked for a password to a file that has nothing in it. */
  function refuseFile(file: File, why: 'unknown' | 'nothingHidden') {
    if (file !== (encryptedFile ?? stegoFile)) return;
    resetReceiveState();
    checking = false;
    refusedFile = file;
    fileError = t(dict, `tools.decryptForm.file.${why}`);
  }

  function hiddenFragment(extracted: Uint8Array): { fragment: string; password: string | null } | null {
    const text = new TextDecoder().decode(extracted);
    if (!text.startsWith('http')) return null;
    const hash = new URL(text).hash.slice(1);
    return hash ? splitShareKey(decodeURIComponent(hash)) : null;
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
      throw new Final(e instanceof NotForThisKey ? 'otherKey' : 'broken');
    }
  }

  /** Blames the password only when somebody typed one and it really is the reason. */
  function failure(e: unknown, bytes: Uint8Array, broken: EndedKind): Error {
    if (e instanceof Final || e instanceof Notice) return e;
    const why = openingFault(e, bytes);
    if (why === 'failed') return new Notice(t(dict, 'keys.error.failed'));
    return why === 'password' && !carriedKey ? new WrongPassword() : new Final(broken);
  }

  $: passwordError = errorField === 'password' ? error : '';
  $: keyPasswordError = errorField === 'keyPassword' ? error : '';
  $: resultAnnouncement = burning ? '' : [
    openedText && !openedFileName ? t(dict, 'tools.decryptForm.progressReadyText') : '',
    openedFileName ? t(dict, 'tools.decryptForm.progressReadyFile') : '',
    burnedNotice,
    slow && step ? t(dict, `tools.decryptForm.step.${step}`) : '',
  ].filter(Boolean).join(' ');

  function setProgress(next: typeof step) {
    step = next;
    if (next !== 'download') {
      transferSnap = null;
      transferMeter.reset();
    }
  }

  function onTransferProgress(loaded: number, total: number) {
    transferSnap = transferMeter.report(loaded, total);
  }

  onDestroy(() => {
    clearInterval(clock);
    transferMeter.dispose();
    if (typeof document !== 'undefined') document.documentElement.removeAttribute('data-share-waiting');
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
    setProgress('');
    forgetShare();
    error = '';
    errorField = '';
    ended = null;
    burning = false;
    burnedNotice = '';
    elsewhere = '';
    fileError = '';
    refusedFile = null;
    linkDraft = '';
    linkError = '';
    encryptedFile = null;
    stegoFile = null;
    entryMode = 'pick';
    senderChecked = false;
    openedSender = null;
    openedSeal = '';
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
    host = window.location.host;
    canPaste = typeof navigator.clipboard?.readText === 'function';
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
    ready = true;
    void focusPassword().then(() => { turned = true; });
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
      if (handle) await takeFile(await handle.getFile());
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

  function isLikelyImageFile(file: File): boolean {
    if (file.type.startsWith('image/')) return true;
    return /\.(png|jpe?g|gif|webp|bmp|ico)$/i.test(file.name);
  }

  async function acceptDroppedPickFile(file: File) {
    if (loading || await tryLoadShareDrop(file)) return;
    selectFile(file, isLikelyImageFile(file) ? 'stego' : 'encrypted');
  }

  async function takeFile(file: File | undefined) {
    if (!file || loading) return;
    await acceptDroppedPickFile(file);
    if (hasHash) entryMode = 'file';
    await tick();
    await sniffing;
    if (!fileError) await settle();
  }

  /** A file let go beside the target must not replace the page, least of all one that can be opened only once. */
  function guardDrop(e: DragEvent) {
    if (e.defaultPrevented || face === 'entry' || !e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    const takes = !!chosenFile && !loading && face === 'sealed';
    if (e.type === 'dragover') e.dataTransfer.dropEffect = takes ? 'copy' : 'none';
    else if (takes) void takeFile(e.dataTransfer.files[0]);
  }

  function acceptFragment(fragment: string) {
    const decoded = safeDecode(fragment);
    if (!parseShareFragment(decoded)) return false;
    resetReceiveState();
    installFragment(decoded, true);
    pushDebug(`Manual link accepted (${decoded.length} chars)`);
    return true;
  }

  /** What a press has brought in comes in; what was there when the page opened just stands there. */
  let turned = false;
  function enter(node: HTMLElement) {
    if (turned) arrive(node, { y: 8 });
  }

  /** The card is another one now: it says so once, and the next thing to press has the focus. */
  async function settle() {
    await tick();
    if (face === 'entry') return;
    pulse(rootEl.closest('.panel'));
    haptic('light');
    if (!(await focusPassword())) rootEl.querySelector<HTMLElement>('[data-face-focus]')?.focus({ preventScroll: true });
  }

  const byMouse = () => window.matchMedia('(pointer: fine)').matches;

  /** On a phone the keyboard would cover what has just arrived. */
  async function focusPassword(): Promise<boolean> {
    await tick();
    const field = byMouse() ? rootEl?.querySelector<HTMLElement>('#decrypt-pass, #decrypt-key-pass') : null;
    field?.focus({ preventScroll: true });
    return !!field;
  }

  /** `true` when the text was a link to a share, a whole one. */
  function takeLink(text: string): boolean {
    elsewhere = '';
    const link = readPastedLink(text, window.location);
    if (link.kind === 'share') {
      if (!acceptFragment(link.fragment)) ended = linkFault(link.fragment) ?? 'damaged';
      entryMode = 'link';
      void settle();
      return true;
    }
    if (link.kind === 'capsule') {
      window.location.assign(`/tools/time-capsule#${link.fragment}`);
      return true;
    }
    if (link.kind === 'elsewhere') elsewhere = link.url;
    linkError = link.kind === 'elsewhere' ? '' : t(dict, `tools.decryptForm.link.${link.kind}`).replace('{host}', window.location.host);
    return false;
  }

  function applyLinkDraft() {
    if (takeLink(linkDraft)) return;
    if (linkError) document.getElementById('decrypt-link')?.focus();
  }

  async function pasteLink() {
    if (linkDraft.trim() || !canPaste) return applyLinkDraft();
    let text = '';
    try { text = await navigator.clipboard.readText(); } catch {}
    if (!text.trim()) {
      linkError = t(dict, 'tools.decryptForm.link.clipboard');
      document.getElementById('decrypt-link')?.focus();
      return;
    }
    if (takeLink(text)) return;
    linkDraft = text.trim().slice(0, 2000);
    document.getElementById('decrypt-link')?.focus();
  }

  /** Ctrl+V anywhere is enough. In the field itself only a whole link is taken over, the rest is pasted as usual. */
  function handlePaste(e: ClipboardEvent) {
    if (e.defaultPrevented || face !== 'entry' || entryMode === 'scan') return;
    const target = e.target as HTMLElement | null;
    const inLink = target?.id === 'decrypt-link';
    if (!inLink && target?.closest?.('input:not([type="file"]), textarea, [contenteditable="true"], dialog')) return;
    const file = e.clipboardData?.files[0];
    if (file) {
      e.preventDefault();
      void takeFile(file);
      return;
    }
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (!text.trim()) return;
    if (takeLink(text)) e.preventDefault();
    else if (!inLink) {
      e.preventDefault();
      linkDraft = text.trim().slice(0, 2000);
      document.getElementById('decrypt-link')?.focus();
    }
  }

  function takeScanned(href: string) {
    const at = href.indexOf('#');
    if (acceptFragment(href.slice(at + 1))) entryMode = 'scan';
    else ended = 'damaged';
    void settle();
  }

  async function openScanner() {
    entryMode = 'scan';
    linkError = '';
    linkDraft = '';
    elsewhere = '';
  }

  async function backToPick() {
    entryMode = 'pick';
    linkError = '';
    linkDraft = '';
    await tick();
    (byMouse() ? document.getElementById('decrypt-link') : rootEl.querySelector<HTMLElement>('[data-face-focus]'))?.focus({ preventScroll: true });
  }

  function startOver() {
    resetReceiveState();
    history.replaceState(null, '', window.location.pathname);
    void backToPick();
  }

  async function useSavedPassword() {
    await fillPasswordFromPasskey();
    if (password && !error) await handleDecrypt();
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
    else error = t(dict, 'keys.error.cancelled');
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

  /** Cut to what can be seen, or the end of the text would burn where nobody looks. */
  function trimToSight(node: HTMLElement) {
    const text = node.firstElementChild?.firstChild;
    if (!(text instanceof Text)) return;
    const bottom = node.firstElementChild!.getBoundingClientRect().bottom;
    const range = document.createRange();
    let shown = 0;
    for (let above = text.length; shown < above;) {
      const middle = (shown + above + 1) >> 1;
      range.setStart(text, middle - 1);
      range.setEnd(text, middle);
      if (range.getBoundingClientRect().bottom <= bottom) shown = middle;
      else above = middle - 1;
    }
    text.data = text.data.slice(0, shown);
  }

  async function burnLink() {
    if (cipherEl) {
      trimToSight(cipherEl);
      await burnAway(cipherEl);
    }
    burning = false;
  }

  async function handleDecrypt() {
    if (loading || waiting) return;
    error = '';
    errorField = '';
    resetOpenResult();
    setProgress('');
    debugLog = [];

    pushDebug(`Decrypt requested: hasHash=${hasHash}, hashLength=${hashPayload.length}, stegoFile=${stegoFile ? `${stegoFile.name} (${stegoFile.size} bytes)` : 'none'}`);
    senderChecked = false;
    openedSender = null;
    if (needsKey) {
      if (!keyReady) return;
      if (keyReady.kind === 'password' && !keyPassword) return refusePassword('keyPassword', 'tools.decryptForm.key.passwordFirst', false);
      const unlocked = await unlockIdentity(keyReady.kind === 'password' ? keyPassword : undefined);
      if ('error' in unlocked) {
        if (unlocked.error === 'wrong-password') return refusePassword('keyPassword', 'tools.decryptForm.key.wrongPassword');
        error = keyErrorText(dict, unlocked.error);
        return;
      }
      unlocked.identity.pqSecret.fill(0);
      activeKemSecret = unlocked.identity.kemSecret;
    } else if (!password && !fileKeyed) {
      pushDebug('Validation failed: missing password');
      return refusePassword('password', 'common.error.password', false);
    }

    loading = true;
    const slowTimer = setTimeout(() => { slow = true; }, SLOW_MS);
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
        ended = 'damaged';
        pushDebug('Validation failed: no payload source available');
      }
    } catch (e: any) {
      pushDebug(`Decrypt failed: ${e?.message || 'unknown error'}`);
      if (e instanceof Final) {
        if (e.kind === 'used') {
          burning = true;
          await burnLink();
        }
        ended = e.kind;
        void settleEnded();
      } else if (e instanceof WrongPassword) refusePassword('password', 'tools.decryptForm.errorDecryptFailed');
      else if (e instanceof NothingInside && chosenFile) {
        refuseFile(chosenFile, 'nothingHidden');
        void backToPick();
      } else {
        if (!(e instanceof Notice)) console.error('Decrypt error', e);
        error = e instanceof Notice ? e.message : t(dict, 'keys.error.failed');
      }
    } finally {
      activeKemSecret?.fill(0);
      activeKemSecret = null;
      if (keyPassword) keyPassword = '';
      clearTimeout(slowTimer);
      loading = slow = burning = false;
      if (error) setProgress('');
    }
  }

  const SLOW_MS = 400;

  /** An empty field is only reminded; a wrong answer shakes, and the next paste replaces it. */
  function refusePassword(field: 'password' | 'keyPassword', key: string, wrong = true) {
    error = t(dict, key);
    errorField = field;
    const id = field === 'password' ? 'decrypt-pass' : 'decrypt-key-pass';
    void tick().then(() => { if (wrong) refuseField(id); else document.getElementById(id)?.focus(); });
  }

  async function settleEnded() {
    await tick();
    rootEl.querySelector<HTMLElement>('[data-face-focus]')?.focus({ preventScroll: true });
  }

  async function decryptFromStego() {
    setProgress('read');
    const buffer = new Uint8Array(await stegoFile!.arrayBuffer());
    pushDebug(`Stego image loaded (${buffer.byteLength} bytes)`);
    const extracted = await extractStego(buffer);
    if (!extracted) {
      pushDebug('Stego extraction returned no hidden data');
      throw new NothingInside();
    }
    pushDebug(`Stego extraction succeeded (${extracted.byteLength} bytes)`);

    if (looksSealed(extracted)) {
      setProgress('unlock');
      try {
        const { data: decryptedData, name } = await openEncrypted(extracted);
        presentFile(decryptedData, name);
      } catch (e) {
        throw failure(e, extracted, 'broken');
      }
      return;
    }
    const inner = hiddenFragment(extracted);
    if (!inner) {
      pushDebug('Stego payload was not a supported URL');
      throw new NothingInside();
    }
    hashPayload = inner.fragment;
    if (inner.password !== null) password = inner.password;
    pushDebug(`Inner hash payload accepted (${hashPayload.length} chars)`);
    await decryptFromHash();
  }

  async function decryptFromEncryptedFile() {
    setProgress('unlock');
    const buffer = new Uint8Array(await encryptedFile!.arrayBuffer());
    pushDebug(`Encrypted file loaded (${buffer.byteLength} bytes, name=${encryptedFile!.name})`);

    let first: Error;
    try {
      const { data: decryptedData, name } = await openEncrypted(buffer);
      pushDebug(`Decrypted successfully (${decryptedData.byteLength} bytes, original name=${name})`);
      presentFile(decryptedData, name);
      return;
    } catch (e: any) {
      first = failure(e, buffer, 'broken');
      if (looksSealed(buffer) || e instanceof Final || e instanceof Notice) throw first;
      pushDebug(`decryptData failed: ${e?.message || 'unknown'}, trying stego extraction...`);
    }

    const extracted = await extractStego(buffer);
    if (!extracted) throw new NothingInside();
    pushDebug(`Stego extraction succeeded (${extracted.byteLength} bytes), decrypting inner payload...`);
    try {
      const { data: decryptedData, name } = await openEncrypted(extracted);
      pushDebug(`Inner payload decrypted (${decryptedData.byteLength} bytes, name=${name})`);
      presentFile(decryptedData, name);
    } catch (e) {
      throw failure(e, extracted, 'broken');
    }
  }

  async function decryptFromHash() {
    setProgress('unlock');
    pushDebug(`Decoding hash payload (${hashPayload.length} chars)`);
    if (await alreadyBurned(hashPayload)) {
      throw new Final('usedHere');
    }
    const link: ShareLink | null = parseShareFragment(hashPayload);
    if (!link) throw new Final(linkFault(hashPayload) ?? 'damaged');
    let bytes: Uint8Array;
    try { bytes = base64UrlDecode(link.payload); } catch { throw new Final('damaged'); }
    if (link.recipients) {
      let listed: any;
      try { listed = JSON.parse(new TextDecoder().decode(await gunzipBytes(bytes))); } catch { throw new Final('damaged'); }
      if (listed?.v !== 3 || listed.mode !== 'recipients') throw new Final('newer');
      await openUploadedShare(listed);
      return;
    }
    let timeSecret: Uint8Array | undefined;
    if (link.lock) {
      const unlock = roundTime(link.lock.round);
      if (unlock > Date.now()) throw new Notice(lockedMessage(unlock));
      setProgress('time');
      try {
        timeSecret = await unlockTimeSecret(link.lock);
      } catch (e: any) {
        pushDebug(`Time lock failed: ${e?.message || 'unknown'}`);
        throw new Notice(t(dict, 'shareLink.beaconFailed'));
      }
      pushDebug(`Time lock for round ${link.lock.round} opened`);
      setProgress('unlock');
    }
    pushDebug(`Decoded outer payload to ${bytes.byteLength} bytes`);
    let openedBytes: Uint8Array;
    try { openedBytes = await openPassword(bytes, password, timeSecret); } catch (e) { throw failure(e, bytes, 'damaged'); }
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
      throw new Final('newer');
    }

    if (data.mode === 'inline') {
      burning = data.once === true || link.burn === true;
      await handleInlinePayload(data);
      if (burning) {
        await markViewOnceConsumed(hashPayload);
        burnedNotice = t(dict, 'tools.decryptForm.viewOnceBurned');
        await burnLink();
      }
    } else if (data.mode === 'upload') {
      await openUploadedShare(data, timeSecret, link.burn === true);
      if (link.burn) {
        await markViewOnceConsumed(hashPayload);
        burnedNotice = t(dict, 'tools.decryptForm.burnOpened');
        await burnLink();
      }
    } else {
      throw new Final('newer');
    }
  }

  function presentFile(bytes: Uint8Array, name: string) {
    openedFileName = name;
    openedFileSize = bytes.byteLength;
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
    setProgress('');
  }

  async function handleInlinePayload(data: any) {
    if (data.kind === 'text') {
      pushDebug(`Inline text payload opened (${(data.text || '').length} chars)`);
      setProgress('');
      openedText = data.text || '';
    } else if (data.kind === 'file' && data.data) {
      const binary = atob(data.data);
      const buf = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) buf[i] = binary.charCodeAt(i);
      pushDebug(`Inline file payload opened (${buf.byteLength} bytes, name=${data.name || 'download'})`);
      presentFile(buf, data.name || 'download');
    } else {
      throw new Final('newer');
    }
  }

  async function openUploadedShare(data: any, timeSecret?: Uint8Array, burn = false) {
    const urls = downloadSources(data.urls);
    const isStego: boolean = data.stego ?? false;
    pushDebug(`Upload payload opened: sources=${urls.length}, stego=${isStego}`);

    if (urls.length === 0) throw new Final('broken');

    const answers: number[] = [];
    const source = await downloadFirstSource(urls, {
      onSource: (url) => {
        transferMeter.reset();
        transferSnap = null;
        setProgress('download');
        pushDebug(`Trying download source ${url}`);
      },
      onResponse: (status, url) => {
        pushDebug(`Proxy fetch response HTTP ${status} for ${url}`);
        answers.push(status);
        if (burn && status === 404) throw new Final('used');
      },
      onProgress: onTransferProgress,
      onFailure: (url, reason) => pushDebug(`Source ${url} failed: ${reason}`),
    });
    if (!source) {
      if (answers.length === urls.length && answers.every((status) => status === 404)) throw new Final(expiresAt && expiresAt <= Date.now() ? 'expired' : 'gone');
      throw new Notice(t(dict, 'tools.decryptForm.errorAllSourcesFailed'));
    }
    setProgress('unlock');
    pushDebug(`Downloaded blob (${source.bytes.byteLength} bytes)`);

    let fileBytes = source.bytes;
    if (source.sendEncrypted) {
      pushDebug('Decrypting Send ECE layer client-side...');
      fileBytes = await decryptSendBlob(fileBytes, source.url, pushDebug);
    }

    let encrypted = fileBytes;
    if (isStego) {
      const extracted = await extractStego(fileBytes);
      if (!extracted) throw new Final('broken');
      encrypted = extracted;
      pushDebug(`Extracted encrypted payload from image (${encrypted.byteLength} bytes)`);
    } else {
      pushDebug(`Using raw encrypted payload (${encrypted.byteLength} bytes)`);
    }

    let inner: { data: Uint8Array; name: string };
    try { inner = await openEncrypted(encrypted, timeSecret); } catch (e) {
      const why = failure(e, encrypted, 'broken');
      // The same password has just opened the link, so it cannot be the reason.
      throw why instanceof WrongPassword ? new Final('broken') : why;
    }
    const { data: decryptedData, name } = inner;
    // Kept off the screen until the link has burned.
    burning = burn;
    pushDebug(`Inner payload decrypted successfully (${decryptedData.byteLength} bytes, name=${name})`);

    if (name.endsWith('.txt') && decryptedData.length < 100_000) {
      const text = new TextDecoder().decode(decryptedData);
      const isPrintable = !/[\x00-\x08\x0E-\x1F]/.test(text.slice(0, 200));
      if (isPrintable) {
        openedText = text;
        pushDebug(`Printable text result detected (${text.length} chars)`);
        setProgress('');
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

<svelte:window on:paste={handlePaste} on:dragover={guardDrop} on:drop={guardDrop} on:focus={() => { if (face === 'nokey') void loadKeyState(); }} />

{#snippet back()}
  <button type="button" class="btn-ghost btn-sm flush-start justify-self-start" on:click={() => { entryMode = 'pick'; void backToPick(); }}><Icon name="chevron-left" />{t(dict, 'common.back')}</button>
{/snippet}

{#snippet lockHead(shut: boolean, title: string)}
  <div class="sealed__head">
    <span class="icon-tile icon-tile--accent"><LockIcon locked={shut} size={20} /></span>
    <div class="sealed__text">
      {#key title}<h2 class="sealed__title" class:swap-in={waited && !waiting}>{title}</h2>{/key}
      <p class="sealed__line">{#if sealed?.size}<span>{formatBytes(sealed.size, locale)}</span>{/if}<span>AES-256-GCM</span></p>
    </div>
  </div>
{/snippet}

{#snippet passwordField(id: string, label: string, hint: string)}
  <Field {id} {label} {hint} error={id === 'decrypt-pass' ? passwordError : keyPasswordError} required>
    {#snippet children(control)}
      {#if id === 'decrypt-pass'}
        <PassphraseField {dict} mode="enter" {id} bind:value={() => password, (next) => { password = next; if (passwordError) error = errorField = ''; }} describedby={control['aria-describedby']} invalid={!!passwordError} disabled={loading} required />
      {:else}
        <PassphraseField {dict} mode="enter" {id} bind:value={() => keyPassword, (next) => { keyPassword = next; if (keyPasswordError) error = errorField = ''; }} describedby={control['aria-describedby']} invalid={!!keyPasswordError} disabled={loading} required />
      {/if}
    {/snippet}
  </Field>
{/snippet}

<div class="sealed-view text-left" bind:this={rootEl}>
  <p class="sr-only" role="status">{resultAnnouncement}</p>

  {#if !ready}
    <!-- The server cannot see what stands after #, so the head of a waiting share is there from the first frame and hidden from everybody else. -->
    <div class="sealed sealed--arriving">{@render lockHead(true, t(dict, 'tools.decryptForm.sealed.title'))}</div>
  {/if}

  {#if face === 'opened'}
    {#if burnedNotice}
      <p class="status status--warn sealed__burned"><Icon name="flame" /><span>{burnedNotice}</span></p>
    {/if}
  {:else if face === 'ended' && ending}
    {@const kind = ending}
    <div class="sealed" use:enter>
      <div class="sealed__head sealed__head--ended">
        <span class="icon-tile"><Icon name={ENDED_ICONS[kind]} size={20} /></span>
        <div class="sealed__text">
          <h2 class="sealed__title" tabindex="-1" data-face-focus>{t(dict, `tools.decryptForm.ended.${kind}.title`)}</h2>
          <p class="sealed__sub">{t(dict, `tools.decryptForm.ended.${kind}.text`).replace('{time}', expiresAt ? formatMoment(expiresAt, locale, now, 'short') : '')}</p>
        </div>
      </div>
      <div class="sealed__next">
        {#if kind === 'newer'}
          <button type="button" class="btn-secondary" on:click={() => window.location.reload()}><Icon name="refresh-cw" />{t(dict, 'tools.decryptForm.ended.reload')}</button>
        {:else}
          <button type="button" class="btn-secondary" on:click={startOver}><Icon name={kind === 'damaged' ? 'clipboard' : 'lock'} />{t(dict, kind === 'damaged' ? 'tools.decryptForm.ended.pasteAgain' : 'tools.decryptForm.ended.another')}</button>
          <CopyButton size="md" text={t(dict, 'tools.decryptForm.ended.note')} label={t(dict, 'tools.decryptForm.ended.ask')} copiedLabel={t(dict, 'tools.decryptForm.ended.asked')} errorLabel={t(dict, 'common.uploadChallenge.retry')} />
        {/if}
      </div>
    </div>
  {:else if face === 'nokey'}
    <div class="sealed" use:enter>
      <div class="sealed__head sealed__head--ended">
        <span class="icon-tile"><Icon name="key" size={20} /></span>
        <div class="sealed__text">
          <h2 class="sealed__title">{t(dict, 'tools.decryptForm.key.missingTitle')}</h2>
          <p class="sealed__sub">{t(dict, 'tools.decryptForm.key.missingText')}</p>
        </div>
      </div>
      <FormActions back={sealed.typed ? t(dict, 'common.back') : ''} onback={startOver}>
        <a class="btn" href="/keys" data-face-focus><Icon name="rotate-ccw-key" />{t(dict, 'tools.decryptForm.key.restore')}</a>
      </FormActions>
    </div>
  {:else if face === 'sealed'}
    <form class="sealed" novalidate on:submit|preventDefault={handleDecrypt}>
      {@render lockHead(!waited || waiting, sealed.name || t(dict, waiting ? 'tools.decryptForm.sealed.waiting' : waited ? 'tools.decryptForm.sealed.now' : 'tools.decryptForm.sealed.title'))}
      {#if waiting && unlockTime !== undefined}
        <CapsuleClock seconds={Math.max(0, Math.ceil((unlockTime - now) / 1000))} {dict} {locale} />
      {:else if sealed.cipher}
        <div class="sealed__cipher" aria-hidden="true" bind:this={cipherEl}><p>{sealed.cipher}</p></div>
      {/if}
      <div class="sealed__facts">
        {#if overdue}<p class="facts"><span class="facts__item--warn"><Icon name="clock" />{t(dict, 'tools.decryptForm.sealed.overdue').replace('{time}', formatMoment(expiresAt, locale, now, 'short'))}</span></p>{/if}
        <ShareLinkFacts {dict} {locale} expires={overdue ? undefined : sealed.expires} unlock={waiting ? sealed.unlock : undefined} />
        {#if sealed.keyed && !sealed.byKey}<p class="facts"><span><Icon name="key" />{t(dict, 'tools.decryptForm.sealed.keyed')}</span></p>{/if}
        {#if sealed.burn}<p class="facts"><span class="facts__item--warn sealed__once"><Icon name="flame" />{t(dict, 'tools.decryptForm.sealed.once')}</span></p>{/if}
      </div>
      {#if !waiting}
        {#if sealed.byKey}
          {#if keyReady?.kind === 'password'}{@render passwordField('decrypt-key-pass', t(dict, 'keys.me.passwordLabel'), t(dict, 'tools.decryptForm.key.passwordHint'))}{/if}
        {:else if !sealed.keyed}
          {@render passwordField('decrypt-pass', t(dict, 'tools.decryptForm.passwordLabel'), t(dict, 'tools.decryptForm.passwordHint'))}
        {/if}
        {#if error && !errorField}<p class="status status--error" role="alert">{error}</p>{/if}
        <div class="sealed__go">
          <FormActions back={sealed.typed ? t(dict, 'common.back') : ''} disabled={loading} onback={startOver}>
            <Button type="submit" busy={loading || (sealed.byKey && !keyReady)} progress={transferBar ?? undefined} data-face-focus>
              {#if transferBar === null}<Icon name="lock-keyhole-open" />{t(dict, error && !errorField ? 'tools.decryptForm.retry' : 'tools.decryptForm.open')}{:else}{t(dict, 'tools.decryptForm.downloading').replace('{percent}', percent.format(transferBar))}{/if}
            </Button>
          </FormActions>
          {#if transferBar !== null}<p class="sealed__transfer">{transferLine}</p>{/if}
          {#if savedPassword && !sealed.keyed}
            <button type="button" class="btn-ghost" aria-busy={passkeyLoading} disabled={loading} on:click={useSavedPassword}><Icon name="fingerprint-pattern" />{t(dict, 'tools.decryptForm.passkeyUnlock')}</button>
          {/if}
        </div>
      {:else if sealed.typed}
        <FormActions back={t(dict, 'common.back')} onback={startOver}>{#snippet children()}{/snippet}</FormActions>
      {/if}
    </form>
  {:else if entryMode === 'scan'}
    <div class="grid gap-3 *:min-w-0" use:enter>
      {@render back()}
      <QrScanner {dict} onfound={takeScanned} onclose={backToPick} />
    </div>
  {:else}
    <div class="decrypt-entry" use:enter>
      <h2 class="section-title" tabindex="-1" data-face-focus>{t(dict, 'tools.decryptForm.empty.title')}</h2>
      <form class="decrypt-entry__link" novalidate on:submit|preventDefault={applyLinkDraft}>
        <Field id="decrypt-link" label={t(dict, 'tools.decryptForm.empty.linkLabel')} error={linkError} required>
          {#snippet children(control)}
            <input
              {...control}
              class="input input--mono"
              type="text"
              inputmode="url"
              enterkeyhint="go"
              bind:value={linkDraft}
              placeholder={host ? `${host}/u#…` : ''}
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              on:input={() => { linkError = elsewhere = ''; }}
            />
          {/snippet}
        </Field>
        {#if canPaste && !linkDraft.trim()}
          <button type="button" class="btn" on:click={pasteLink}><Icon name="clipboard" />{t(dict, 'tools.decryptForm.empty.paste')}</button>
        {:else}
          <button type="submit" class="btn">{t(dict, 'tools.decryptForm.empty.linkApply')}<Icon name="arrow-right" /></button>
        {/if}
      </form>
      {#if elsewhere}
        <div class="status status--warn" role="alert">
          <div class="min-w-0">
            <p>{t(dict, 'tools.decryptForm.scan.otherLink')}</p>
            <a href={elsewhere} rel="noopener noreferrer" class="link break-all font-medium text-current">{elsewhere}</a>
          </div>
        </div>
      {/if}
      <div class="decrypt-entry__more">
        <FileField {dict} id="decrypt-file" label={t(dict, 'tools.decryptForm.empty.fileTitle')} hint={t(dict, 'tools.decryptForm.empty.fileHint')} accept="" page file={refusedFile ?? chosenFile} error={fileError} onchange={(files) => { if (files.length) void takeFile(files[0]); else resetReceiveState(); }} />
        <div class="field">
          <span class="label" id="decrypt-scan-label">{t(dict, 'tools.decryptForm.empty.scanTitle')}</span>
          <button type="button" class="btn-secondary decrypt-entry__scan" aria-describedby="decrypt-scan-hint" on:click={openScanner}><Icon name="scan" />{t(dict, 'tools.decryptForm.scan.open')}</button>
          <p class="hint" id="decrypt-scan-hint">{t(dict, 'tools.decryptForm.empty.scanHint')}</p>
        </div>
      </div>
    </div>
  {/if}

  {#if !burning}
    <OpenedShare
      {dict}
      sender={senderChecked ? openedSender : undefined}
      sealed={openedSeal}
      text={openedText}
      file={openedFileName ? { name: openedFileName, url: openedFileUrl, size: openedFileSize } : null}
      facts={shareLink ? { expires: shareLink.expires, burn: !!shareLink.burn, unlock: unlockTime } : null}
      preview={{
        type: previewType,
        truncated: previewTruncated,
        code: { html: openedCodeHtml, language: openedCodeLanguage },
        rows: openedCsvRows,
        raw: openedCsvText,
        zip: { files: openedZipEntries.filter((e) => !e.isDir).length, tree: zipTree },
      }}
      bind:env={openedEnvEntries}
      ondownload={downloadFile}
      onanother={startOver}
    />
  {/if}
</div>
