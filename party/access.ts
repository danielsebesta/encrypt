import { accessChannel } from '../src/lib/roomAccess';

export type RoomConnection = {
  id: string;
  state: unknown;
  setState(state: unknown): void;
  send(message: string): void;
  close(code?: number, reason?: string): void;
};

export type RoomStorage = {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  put(entries: Record<string, unknown>): Promise<void>;
  delete(key: string): Promise<boolean>;
  delete(keys: string[]): Promise<number>;
  list(options?: { prefix?: string; limit?: number; startAfter?: string }): Promise<Map<string, unknown>>;
  deleteAll(): Promise<void>;
  setAlarm(scheduledTime: number): Promise<void>;
  deleteAlarm(): Promise<void>;
};

export type RoomHost = {
  readonly name: string;
  readonly env: Record<string, unknown>;
  readonly storage: RoomStorage;
  getConnections(): Iterable<RoomConnection>;
};

export type Room = {
  onStart?(): Promise<void> | void;
  onConnect(conn: RoomConnection, client?: string): void;
  onMessage(message: string, conn: RoomConnection): Promise<void> | void;
  onClose(conn: RoomConnection): void;
  onAlarm?(): Promise<void> | void;
};

export const ROOM_ROUTE_RE = /^\/parties\/(main|whiteboard)\/([0-9a-f]{64})$/;

// The Workers target keeps this URL next to the access state in an attachment of limited size, so the caller's query must not reach it.
export function connectionRequest(request: Request): Request {
  const url = new URL(request.url);
  url.search = '';
  url.searchParams.set('_pk', crypto.randomUUID());
  return new Request(url, request);
}

export const MAX_JOINED = 32;
export const MAX_PENDING = 16;
export const MAX_PENDING_PER_CLIENT = 4;
export const AUTH_TIMEOUT_MS = 5000;

type AccessState = { joined?: boolean; revoked?: boolean; lock?: string; authDeadline?: number };

export class RoomAccess {
  private left = new WeakSet<RoomConnection>();
  private windows = new WeakMap<RoomConnection, { start: number; count: number; bytes: number }>();
  private deadlines = new WeakMap<RoomConnection, ReturnType<typeof setTimeout>>();
  // Held in memory only, so no address reaches storage; after hibernation such sockets simply count without one.
  private clients = new WeakMap<RoomConnection, string>();
  constructor(private room: RoomHost, private maxMessages = 150) {}
  open(conn: RoomConnection) {
    this.patch(conn, { authDeadline: Date.now() + AUTH_TIMEOUT_MS });
    this.arm(conn, AUTH_TIMEOUT_MS);
  }
  // Authorization, revocation and the join deadline live in the connection's own state so they survive Durable Object hibernation.
  has(conn: RoomConnection) { return !this.closed(conn) && this.stateOf(conn).joined === true; }
  closed(conn: RoomConnection) { return this.left.has(conn) || this.stateOf(conn).revoked === true; }
  // Stays true for a revoked member until its departure has been handled.
  wasMember(conn: RoomConnection) { return !this.left.has(conn) && this.stateOf(conn).joined === true; }
  // A rebuilt instance has no timers: overdue sockets are closed and the others get their remaining time.
  enforceDeadlines() {
    for (const conn of this.room.getConnections()) {
      const { authDeadline } = this.stateOf(conn);
      if (authDeadline === undefined || this.closed(conn) || this.has(conn)) continue;
      if (Date.now() >= authDeadline) this.revoke(conn, 4003, 'AUTH_TIMEOUT');
      else if (!this.deadlines.has(conn)) this.arm(conn, authDeadline - Date.now());
    }
  }
  // Membership ends before the close handshake, which the peer may never finish. A state that cannot be stored must not keep the socket open.
  revoke(conn: RoomConnection, code: number, reason: string) {
    this.disarm(conn);
    try { this.patch(conn, { revoked: true }); } catch {}
    conn.close(code, reason);
  }
  joinedCount(exclude?: RoomConnection) {
    let count = 0;
    for (const conn of this.room.getConnections()) if (conn !== exclude && this.has(conn)) count++;
    return count;
  }
  // Only joined members count toward the cap. Sockets that have not proved the password share a small pool: one address
  // may hold only a few of them, and a full pool makes room by closing its oldest socket, so it cannot be kept occupied.
  admit(conn: RoomConnection, client?: string) {
    this.enforceDeadlines();
    if (this.joinedCount(conn) >= MAX_JOINED) { this.revoke(conn, 4008, 'ROOM_FULL'); return false; }
    const pending = [...this.room.getConnections()].filter(c => c !== conn && !this.closed(c) && !this.has(c));
    if (client && pending.filter(c => this.clients.get(c) === client).length >= MAX_PENDING_PER_CLIENT) { this.revoke(conn, 4008, 'BUSY'); return false; }
    const deadline = (c: RoomConnection) => this.stateOf(c).authDeadline ?? 0;
    pending.sort((a, b) => deadline(a) - deadline(b));
    for (let i = 0; i <= pending.length - MAX_PENDING; i++) this.revoke(pending[i], 4008, 'BUSY');
    if (client) this.clients.set(conn, client);
    return true;
  }
  full(conn: RoomConnection) { return !this.has(conn) && this.joinedCount(conn) >= MAX_JOINED; }
  // Every member holds the same pass while the room is locked, in the connection's own state: the lock survives
  // hibernation and any single member leaving, ends with the last one, is never stored and does not tell members apart.
  private lockPass() {
    for (const conn of this.room.getConnections()) if (this.has(conn)) { const { lock } = this.stateOf(conn); if (lock) return lock; }
    return undefined;
  }
  locked() { return this.lockPass() !== undefined; }
  lock() {
    if (this.locked()) return;
    const pass = crypto.randomUUID();
    for (const conn of this.room.getConnections()) if (this.has(conn)) { this.patch(conn, { lock: pass }); conn.send(JSON.stringify({ type: 'locked', pass })); }
  }
  unlock() {
    if (!this.locked()) return;
    for (const conn of this.room.getConnections()) if (this.has(conn)) { this.patch(conn, { lock: undefined }); conn.send(JSON.stringify({ type: 'unlocked' })); }
  }
  shutOut(conn: RoomConnection, pass: unknown) { const lock = this.lockPass(); return lock !== undefined && !this.has(conn) && pass !== lock; }
  async proves(token: unknown) {
    return typeof token === 'string' && /^[0-9a-f]{64}$/.test(token) && await accessChannel(token) === this.room.name;
  }
  async join(conn: RoomConnection, token: unknown, pass?: unknown) {
    if (!await this.proves(token) || this.shutOut(conn, pass) ||
      this.closed(conn) || ![...this.room.getConnections()].some(c => c === conn)) return false;
    this.patch(conn, { joined: true, authDeadline: undefined, lock: this.lockPass() });
    this.disarm(conn);
    return true;
  }
  allow(conn: RoomConnection, message: unknown) {
    if (this.closed(conn) || typeof message !== 'string' || message.length > 768000) return false;
    const now = Date.now();
    const { authDeadline } = this.stateOf(conn);
    if (authDeadline !== undefined && now >= authDeadline && !this.has(conn)) { this.revoke(conn, 4003, 'AUTH_TIMEOUT'); return false; }
    let window = this.windows.get(conn);
    if (!window || now - window.start > 10000) { window = { start: now, count: 0, bytes: 0 }; this.windows.set(conn, window); }
    window.count++; window.bytes += message.length;
    if (window.count > this.maxMessages || window.bytes > 3 * 1024 * 1024) { this.revoke(conn, 4008, 'RATE_LIMIT'); return false; }
    return true;
  }
  remove(conn: RoomConnection) {
    this.disarm(conn);
    this.left.add(conn); this.windows.delete(conn);
  }
  private stateOf(conn: RoomConnection): AccessState { return (conn.state as AccessState | null) ?? {}; }
  private patch(conn: RoomConnection, changes: AccessState) { conn.setState({ ...this.stateOf(conn), ...changes }); }
  private arm(conn: RoomConnection, delay: number) {
    this.deadlines.set(conn, setTimeout(() => {
      this.deadlines.delete(conn);
      if (!this.closed(conn) && !this.has(conn)) this.revoke(conn, 4003, 'AUTH_TIMEOUT');
    }, delay));
  }
  private disarm(conn: RoomConnection) { clearTimeout(this.deadlines.get(conn)); this.deadlines.delete(conn); }
}
