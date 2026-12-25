import { pageLocale } from './plural';

export type TransferSnapshot = {
  loaded: number;
  total: number;
  speed: number;
  online: boolean;
};

const UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const;

export function formatBytes(bytes: number, locale = pageLocale()): string {
  let value = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  let unit = 0;
  while (value >= 999.5 && unit < UNITS.length - 1) {
    value /= 1000;
    unit++;
  }
  const format = (options: Intl.NumberFormatOptions) => new Intl.NumberFormat(locale, options).format(value);
  if (!unit) return `${format({ maximumFractionDigits: 0 })} ${locale.startsWith('fr') ? 'o' : 'B'}`;
  return format({ style: 'unit', unit: UNITS[unit], unitDisplay: 'short', maximumFractionDigits: value >= 100 ? 0 : 1 });
}

export function formatSpeed(bytesPerSec: number, locale = pageLocale()): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '—';
  return `${formatBytes(bytesPerSec, locale)}/s`;
}

export function formatEta(seconds: number, locale = pageLocale()): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const amount = (value: number, unit: string) => new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'narrow' }).format(value);
  const s = Math.ceil(seconds);
  if (s < 60) return amount(s, 'second');
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return rem ? `${amount(m, 'minute')} ${amount(rem, 'second')}` : amount(m, 'minute');
  return `${amount(Math.floor(m / 60), 'hour')} ${amount(m % 60, 'minute')}`;
}

export function transferRatio(snap: TransferSnapshot | null | undefined): number | null {
  if (!snap || !(snap.total > 0)) return null;
  return Math.min(1, Math.max(0, snap.loaded / snap.total));
}

/** The connection is worth a word only when it is gone. */
export function formatTransferLine(
  dict: Record<string, string>,
  t: (dict: Record<string, string>, key: string) => string,
  snap: TransferSnapshot,
  locale = pageLocale(),
): string {
  const offline = snap.online ? '' : ` · ${t(dict, 'common.transfer.offline')}`;
  if (!(snap.speed > 0)) return [snap.loaded, ...(snap.total > 0 ? [snap.total] : [])].map((bytes) => formatBytes(bytes, locale)).join(' / ') + offline;
  const line = t(dict, snap.total > 0 ? 'common.transfer.stats' : 'common.transfer.indeterminate')
    .replace('{loaded}', formatBytes(snap.loaded, locale))
    .replace('{total}', formatBytes(snap.total, locale))
    .replace('{speed}', formatSpeed(snap.speed, locale))
    .replace('{eta}', formatEta(Math.max(0, snap.total - snap.loaded) / snap.speed, locale));
  return line + offline;
}

export class TransferMeter {
  private samples: { at: number; loaded: number }[] = [];
  private online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
  private unsub: (() => void) | null = null;

  constructor() {
    if (typeof window === 'undefined') return;
    const sync = () => { this.online = navigator.onLine !== false; };
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    this.unsub = () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }

  dispose() {
    this.unsub?.();
    this.unsub = null;
  }

  reset() {
    this.samples = [];
  }

  report(loaded: number, total: number): TransferSnapshot {
    const at = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const safeLoaded = Math.max(0, loaded);
    this.samples.push({ at, loaded: safeLoaded });
    const cutoff = at - 2000;
    while (this.samples.length > 2 && this.samples[0].at < cutoff) this.samples.shift();
    let speed = 0;
    if (this.samples.length >= 2) {
      const first = this.samples[0];
      const last = this.samples[this.samples.length - 1];
      const dt = (last.at - first.at) / 1000;
      if (dt > 0.05) speed = Math.max(0, (last.loaded - first.loaded) / dt);
    }
    return {
      loaded: safeLoaded,
      total: Math.max(0, total),
      speed,
      online: this.online,
    };
  }
}

export async function mapPool<T>(
  count: number,
  concurrency: number,
  worker: (index: number) => Promise<T>,
): Promise<T[]> {
  const results = new Array<T>(count);
  let next = 0;
  const runners = Array.from({ length: Math.min(Math.max(1, concurrency), Math.max(0, count)) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= count) return;
      results[i] = await worker(i);
    }
  });
  await Promise.all(runners);
  return results;
}
