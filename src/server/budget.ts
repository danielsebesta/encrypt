import { ClientLedger, type Charge } from '../lib/uploadPass';
import type { BudgetCommand, PendingUpload, SqlLike, UploadLimits } from '../platform/types';

/** `relay` means no further presigned URL may be handed out for now, while an upload through the server still may. */
export type Reservation = 'ok' | 'full' | 'relay' | Exclude<Charge, 'ok'>;

/** An unsettled upload. `charged` drops to 0 once refunded; its object must then not exist. */
export type DueUpload = Pick<PendingUpload, 'id' | 'size' | 'burn' | 'expires'> & { charged: number };

type Rate = Extract<BudgetCommand, { op: 'rate' }>;
type Reserve = Extract<BudgetCommand, { op: 'reserve' }>;

export type UploadStatus = {
  available: boolean;
  maxFileSize: number;
  today: { bytes: number; uploads: number };
  month: { bytes: number; uploads: number };
};

const HOUR_MS = 60 * 60 * 1000;
const RECHECK_MS = 10 * 60 * 1000;
const DUE_BATCH = 10;

// A full route still answers clients that hardly used it, up to the route's last ceiling.
const RATE_RESERVED_SHARE = 0.25;
const RATE_CLIENTS_PER_NETWORK = 3;

const QUOTA_CLIENTS_PER_NETWORK = 2;
// Presigned uploads are charged before a byte is sent, so they may only ever hold a small part of the quotas.
// The second half of that part takes a pass, and a refund does not give its allowance back, so holding it over and over costs work.
const OPEN_DIRECT = { share: 0.2, uploads: 200, uploadsPerClient: 20, freeShare: 0.5 };
// Cloudflare refuses request bodies over 100 MB on some plans, so uploads the relay can surely carry leave the other half to larger ones.
const RELAYABLE = { bytes: 90 * 1024 * 1024, share: 0.5 };

const periods = (now: number) => {
  const iso = new Date(now).toISOString();
  return { minute: Math.floor(now / 60_000), month: iso.slice(0, 7), day: iso.slice(0, 10), hour: Math.floor(now / HOUR_MS) };
};

const prepared = new WeakSet<SqlLike>();

function prepare(sql: SqlLike) {
  if (prepared.has(sql)) return;
  sql.exec('CREATE TABLE IF NOT EXISTS rate (minute INTEGER NOT NULL, key TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (minute, key))');
  sql.exec('CREATE TABLE IF NOT EXISTS usage (period TEXT PRIMARY KEY, bytes INTEGER NOT NULL, uploads INTEGER NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS salts (day TEXT PRIMARY KEY, salt TEXT NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS spent (nonce TEXT PRIMARY KEY, expires INTEGER NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS challenges (hour INTEGER NOT NULL, client TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (hour, client))');
  sql.exec('CREATE TABLE IF NOT EXISTS networks (day TEXT NOT NULL, network TEXT NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY (day, network))');
  sql.exec('DROP TABLE IF EXISTS direct_pending');
  sql.exec('CREATE TABLE IF NOT EXISTS pending (id TEXT PRIMARY KEY, direct INTEGER NOT NULL, client TEXT NOT NULL, network TEXT NOT NULL, charged INTEGER NOT NULL, size INTEGER NOT NULL, burn INTEGER NOT NULL, reserved INTEGER NOT NULL, closes INTEGER NOT NULL, due INTEGER NOT NULL, expires INTEGER NOT NULL)');
  sql.exec('CREATE INDEX IF NOT EXISTS pending_charged ON pending (due) WHERE charged > 0');
  sql.exec('CREATE INDEX IF NOT EXISTS pending_refunded ON pending (due) WHERE charged = 0');
  prepared.add(sql);
}

const PRIVATE_PREFIX = /^(?:10\.|127\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/;

/** The network around a client prefix: the /48 of an IPv6 /64, the /24 of an IPv4 address. On a private network everyone would share one, so there each client is its own. */
export function clientNetwork(prefix: string): string {
  if (PRIVATE_PREFIX.test(prefix)) return prefix;
  if (prefix.includes(':')) return `${prefix.split(':').slice(0, 3).join(':')}::/48`;
  const octets = prefix.split('.');
  return octets.length === 4 ? `${octets.slice(0, 3).join('.')}.0/24` : prefix;
}

function rate(sql: SqlLike, { key, network, limit, globalLimit, ceiling }: Rate, now: number): boolean {
  const { minute } = periods(now);
  sql.exec('DELETE FROM rate WHERE minute < ?', minute);
  const count = (k: string) => sql.exec('SELECT count FROM rate WHERE minute = ? AND key = ?', minute, k).toArray()[0]?.count ?? 0;
  const own = count(key);
  const around = count(network);
  const total = count('*');
  if (own >= limit || around >= limit * RATE_CLIENTS_PER_NETWORK) return false;
  if (total >= globalLimit
    && (total >= ceiling || own >= Math.ceil(limit * RATE_RESERVED_SHARE) || around >= limit)) return false;
  for (const k of ['*', key, network]) sql.exec('INSERT INTO rate (minute, key, count) VALUES (?, ?, 1) ON CONFLICT(minute, key) DO UPDATE SET count = count + 1', minute, k);
  return true;
}

function usage(sql: SqlLike, now: number) {
  const { month, day } = periods(now);
  const period = (key: string) => sql.exec('SELECT bytes, uploads FROM usage WHERE period = ?', key).toArray()[0] ?? { bytes: 0, uploads: 0 };
  return { month: period(`m:${month}`), day: period(`d:${day}`) };
}

function addUsage(sql: SqlLike, now: number, bytes: number) {
  const { month, day } = periods(now);
  for (const key of [`m:${month}`, `d:${day}`]) {
    sql.exec('INSERT INTO usage (period, bytes, uploads) VALUES (?, ?, 1) ON CONFLICT(period) DO UPDATE SET bytes = bytes + ?, uploads = uploads + 1', key, bytes, bytes);
  }
  sql.exec("DELETE FROM usage WHERE period LIKE 'd:%' AND period <> ?", `d:${day}`);
}

function hasRoom(used: ReturnType<typeof usage>, bytes: number, limits: UploadLimits): boolean {
  return used.month.bytes + bytes <= limits.monthlyBytes && used.month.uploads < limits.monthlyUploads && used.day.bytes + bytes <= limits.dailyBytes;
}

// Clients are told apart by their /64 hashed with a salt that is deleted the next day, so yesterday's usage cannot be linked to today's.
function salt(sql: SqlLike, now: number): string {
  const { day } = periods(now);
  sql.exec('DELETE FROM salts WHERE day <> ?', day);
  const existing = sql.exec('SELECT salt FROM salts WHERE day = ?', day).toArray()[0]?.salt;
  if (existing) return existing;
  const fresh = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
  sql.exec('INSERT INTO salts (day, salt) VALUES (?, ?)', day, fresh);
  sql.exec("UPDATE pending SET client = '', network = ''");
  return fresh;
}

function directRoom(sql: SqlLike, { client, network, bytes, size, limits }: Reserve): 'none' | 'pass' | 'free' {
  const open = (where: string, ...bindings: string[]) =>
    sql.exec(`SELECT COUNT(*) AS uploads, COALESCE(SUM(charged), 0) AS bytes FROM pending WHERE charged > 0 AND direct = 1${where}`, ...bindings).toArray()[0];
  const fits = (held: { uploads: number; bytes: number }, uploads: number, quota: number, share = 1) =>
    held.uploads < uploads * share && held.bytes + bytes <= quota * OPEN_DIRECT.share * share;
  const everyone = open('');
  const room = fits(everyone, OPEN_DIRECT.uploads, limits.dailyBytes, size <= RELAYABLE.bytes ? RELAYABLE.share : 1)
    && fits(open(' AND client = ?', client), OPEN_DIRECT.uploadsPerClient, limits.dailyBytesPerClient)
    && fits(open(' AND network = ?', network), OPEN_DIRECT.uploadsPerClient * QUOTA_CLIENTS_PER_NETWORK, limits.dailyBytesPerClient * QUOTA_CLIENTS_PER_NETWORK);
  if (!room) return 'none';
  return fits(everyone, OPEN_DIRECT.uploads, limits.dailyBytes, OPEN_DIRECT.freeShare) ? 'free' : 'pass';
}

// Everyone may take the same fraction of what the others left over, so a few heavy clients never use up the whole day.
const fairShare = (limits: UploadLimits, dayBytes: number, mine: number, cap: number) =>
  Math.round((limits.dailyBytes - Math.max(0, dayBytes - mine)) * Math.min(1, cap / limits.dailyBytes));

// Whether a client that uploaded nothing yet could store the largest file for a day, or a tenth of its allowance where that is less.
function available(used: ReturnType<typeof usage>, limits: UploadLimits): boolean {
  const bytes = Math.min(limits.maxFileBytes, limits.dailyBytesPerClient / 10);
  return hasRoom(used, bytes, limits) && bytes <= fairShare(limits, used.day.bytes, 0, limits.dailyBytesPerClient);
}

function reserve(sql: SqlLike, command: Reserve, now: number): Reservation {
  const { client, network, bytes, limits } = command;
  const { day } = periods(now);
  const used = usage(sql, now);
  if (!hasRoom(used, bytes, limits)) return 'full';
  const room = command.direct ? directRoom(sql, command) : 'free';
  if (room === 'none') return 'relay';

  const ledger = new ClientLedger(sql, 'clients', limits.dailyBytesPerClient);
  const request = { ...command, now, globalDayBytes: used.day.bytes, globalDayCap: limits.dailyBytes, needsPass: room === 'pass' && command.passes };
  const verdict = ledger.check(request);
  if (verdict === 'client') return 'client';

  sql.exec('DELETE FROM networks WHERE day <> ?', day);
  const own = ledger.dayBytes(day, client);
  const around = sql.exec('SELECT bytes FROM networks WHERE day = ? AND network = ?', day, network).toArray()[0]?.bytes ?? 0;
  const networkCap = Math.min(limits.dailyBytesPerClient * QUOTA_CLIENTS_PER_NETWORK, limits.dailyBytes);
  if (around + bytes > networkCap) return 'client';
  if (own + bytes > fairShare(limits, used.day.bytes, own, limits.dailyBytesPerClient)
    || around + bytes > fairShare(limits, used.day.bytes, around, networkCap)) return 'full';
  if (verdict !== 'ok') return verdict;

  ledger.add(request);
  sql.exec('INSERT INTO networks (day, network, bytes) VALUES (?, ?, ?) ON CONFLICT(day, network) DO UPDATE SET bytes = bytes + ?', day, network, bytes, bytes);
  addUsage(sql, now, bytes);
  sql.exec(
    'INSERT INTO pending (id, direct, client, network, charged, size, burn, reserved, closes, due, expires) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    command.id, command.direct ? 1 : 0, client, network, bytes, command.size, command.burn ? 1 : 0, now, command.closes, command.closes, command.expires,
  );
  return 'ok';
}

const pendingRow = (sql: SqlLike, id: string) =>
  sql.exec('SELECT client, network, charged, reserved, closes FROM pending WHERE id = ?', id).toArray()[0];

// Takes a charge back from the day and month it was made in, never from later ones.
function refund(sql: SqlLike, { client, network, charged, reserved }: { client: string; network: string; charged: number; reserved: number }) {
  const { month, day } = periods(reserved);
  sql.exec('UPDATE usage SET bytes = MAX(bytes - ?, 0), uploads = MAX(uploads - 1, 0) WHERE period IN (?, ?)', charged, `m:${month}`, `d:${day}`);
  sql.exec('UPDATE networks SET bytes = MAX(bytes - ?, 0) WHERE day = ? AND network = ?', charged, day, network);
  new ClientLedger(sql, 'clients', 0).release(client, charged, reserved);
}

/** Runs synchronously so a single SQLite connection or Durable Object never sees two commands interleave. */
export function runBudgetCommand(sql: SqlLike, command: BudgetCommand, now = Date.now()): unknown {
  prepare(sql);
  switch (command.op) {
    case 'rate':
      return rate(sql, command, now);
    case 'relay':
      return new ClientLedger(sql, 'relay', command.dailyCap).charge({ ...command, now });
    case 'relay-refund':
      new ClientLedger(sql, 'relay', 0).release(command.client, command.bytes, command.at);
      return true;
    case 'salt':
      return salt(sql, now);
    case 'reserve':
      return reserve(sql, command, now);
    case 'due': {
      sql.exec('DELETE FROM pending WHERE charged = 0 AND expires <= ?', now);
      const due = (state: string, limit: number) =>
        sql.exec(`SELECT id, charged, size, burn, closes, expires FROM pending WHERE ${state} AND due <= ? ORDER BY due LIMIT ?`, now, limit).toArray();
      const rows = due('charged > 0', DUE_BATCH);
      if (rows.length < DUE_BATCH) rows.push(...due('charged = 0', DUE_BATCH - rows.length));
      // Refunded uploads are looked at less and less often, the longer nothing could be written to them.
      for (const row of rows) sql.exec('UPDATE pending SET due = ? WHERE id = ?', now + Math.max(RECHECK_MS, row.charged > 0 ? 0 : now - row.closes), row.id);
      return rows.map((row): DueUpload => ({ id: row.id, charged: row.charged, size: row.size, burn: row.burn === 1, expires: row.expires }));
    }
    case 'open': {
      const row = sql.exec('SELECT id, charged, size, burn, expires FROM pending WHERE id = ? AND direct = 1', command.id).toArray()[0];
      return row ? { id: row.id, charged: row.charged, size: row.size, burn: row.burn === 1, expires: row.expires } satisfies DueUpload : null;
    }
    case 'settle': {
      const row = pendingRow(sql, command.id);
      if (!row) return true;
      if (command.outcome === 'commit') {
        if (row.charged === 0) return false;
        sql.exec('DELETE FROM pending WHERE id = ?', command.id);
      } else if (row.charged > 0 && now >= row.closes) {
        refund(sql, row);
        // The row stays: a write that started in time may still finish, and an unpaid object must not be served.
        sql.exec("UPDATE pending SET charged = 0, client = '', network = '', due = ? WHERE id = ?", now + RECHECK_MS, command.id);
      }
      return true;
    }
    case 'release': {
      const row = pendingRow(sql, command.id);
      if (row?.charged > 0) refund(sql, row);
      sql.exec('DELETE FROM pending WHERE id = ?', command.id);
      return true;
    }
    case 'status': {
      const used = usage(sql, now);
      return {
        available: available(used, command.limits),
        maxFileSize: command.limits.maxFileBytes,
        today: { bytes: used.day.bytes, uploads: used.day.uploads },
        month: { bytes: used.month.bytes, uploads: used.month.uploads },
      } satisfies UploadStatus;
    }
    case 'spend': {
      sql.exec('DELETE FROM spent WHERE expires < ?', now);
      if (command.expires < now || sql.exec('SELECT 1 FROM spent WHERE nonce = ?', command.nonce).toArray().length) return false;
      sql.exec('INSERT INTO spent (nonce, expires) VALUES (?, ?)', command.nonce, command.expires);
      return true;
    }
    case 'challenges': {
      const { hour } = periods(now);
      sql.exec('DELETE FROM challenges WHERE hour < ?', hour - 1);
      sql.exec('INSERT INTO challenges (hour, client, count) VALUES (?, ?, 1) ON CONFLICT(hour, client) DO UPDATE SET count = count + 1', hour, command.client);
      return sql.exec('SELECT SUM(count) AS total FROM challenges WHERE client = ?', command.client).toArray()[0]?.total ?? 1;
    }
  }
}
