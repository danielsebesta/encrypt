import { randomUUID } from 'node:crypto';
import { STATUS_CODES, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import ChatRoom from '../../../party/chat';
import WhiteboardRoom from '../../../party/whiteboard';
import { ROOM_ROUTE_RE, type Room, type RoomConnection, type RoomHost, type RoomStorage } from '../../../party/access';
import { clientPrefix } from '../../lib/httpLimits';
import type { RoomDatabase } from './sqlite';

export { ROOM_ROUTE_RE };

// The Workers runtime caps one WebSocket message at 1 MiB; RoomAccess drops anything over 768000 characters below that.
const MAX_PAYLOAD_BYTES = 1024 * 1024;
const HEARTBEAT_MS = 30_000;
const IDLE_EVICT_MS = 30_000;
// A full room may send one receiver about 96 MiB within one rate limit window, so a long queue alone does not mean it stopped
// reading. A receiver is dropped once nothing has left its queue for quietMs, or for stalledMs with more than stalledBytes waiting.
// The other two limits apply at once. Every queued message also counts messageBytes, which bounds their number.
const SEND_LIMITS = {
  stalledBytes: 16 * 1024 * 1024, stalledMs: 10_000, quietMs: 30_000,
  socketBytes: 128 * 1024 * 1024, totalBytes: 256 * 1024 * 1024, messageBytes: 1024,
};
// Node reports queued writes only when all of them have left, so ws gets one batch at a time and the rest waits here.
const BATCH_BYTES = 128 * 1024;
const MAX_TIMER_MS = 2 ** 31 - 1;

export const PARTIES: Record<string, (host: RoomHost) => Room> = {
  main: host => new ChatRoom(host),
  whiteboard: host => new WhiteboardRoom(host),
};

export interface RoomSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface Peer {
  readonly id: string;
  message(data: string): void;
  closed(): void;
}

interface Message {
  readonly room: string;
  readonly data: Buffer;
  readonly at: number;
  readonly receivers: Map<string, number>;
}

interface Waiting {
  readonly message: Message;
  next?: Waiting;
}

// `since` sums bytes times arrival time, so bytes times waiting time is known without a walk through the queue.
interface Backlog {
  bytes: number;
  since: number;
}

// What one client keeps waiting in one room. A message it receives there on several connections counts once.
interface ClientBacklog extends Backlog {
  readonly client: string;
  readonly room: string;
}

interface Outgoing extends Backlog {
  readonly room: string;
  readonly client: string;
  readonly holder: string;
  first?: Waiting;
  last?: Waiting;
  offset: number;
  writing: boolean;
  timer?: ReturnType<typeof setTimeout>;
  close?: () => void;
}

const count = (backlog: Backlog, bytes: number, at: number) => { backlog.bytes += bytes; backlog.since += bytes * at; };

function heaviest<T>(backlogs: Iterable<[T, Backlog]>) {
  const now = performance.now();
  let most = -Infinity;
  let found: T | undefined;
  for (const [key, { bytes, since }] of backlogs) {
    const weight = bytes * now - since;
    if (bytes > 0 && weight > most) { most = weight; found = key; }
  }
  return found;
}

const failure = (error: unknown) => console.error('Realtime room error:', error instanceof Error ? error.message : error);

class Connection implements RoomConnection {
  state: unknown = null;
  open = true;
  connected = false;
  release = () => {};

  constructor(readonly id: string, private socket: RoomSocket) {}

  setState(state: unknown) {
    this.state = state;
  }

  send(message: string) {
    if (this.open) this.socket.send(message);
  }

  close(code?: number, reason?: string) {
    if (!this.open) return;
    this.open = false;
    this.socket.close(code, reason);
  }
}

class RoomInstance implements RoomHost {
  readonly connections = new Map<string, Connection>();
  readonly room: Room;
  readonly ready: Promise<boolean>;
  pending = 0;
  evictTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(readonly name: string, readonly env: Record<string, unknown>, readonly storage: RoomStorage, create: (host: RoomHost) => Room, private idle: (instance: RoomInstance) => void) {
    this.room = create(this);
    this.ready = Promise.resolve()
      .then(() => this.room.onStart?.())
      .then(() => true, error => {
        failure(error);
        for (const conn of this.connections.values()) conn.close(1011, 'ROOM_START_FAILED');
        this.connections.clear();
        return false;
      });
  }

  *getConnections(): Generator<RoomConnection> {
    for (const conn of this.connections.values()) if (conn.open) yield conn;
  }

  /** Room handlers run in arrival order, and only after onStart has finished. */
  run(task: () => unknown) {
    this.pending++;
    clearTimeout(this.evictTimer);
    this.ready
      .then(started => started ? task() : undefined)
      .catch(failure)
      .finally(() => {
        this.pending--;
        this.idle(this);
      });
  }

  get busy() {
    return this.pending > 0 || this.connections.size > 0;
  }
}

export class RealtimeRooms {
  private readonly instances = new Map<string, RoomInstance>();
  private alarmTimer: ReturnType<typeof setTimeout> | undefined;
  private closing = false;
  private readonly unsent = new Map<WebSocket, Outgoing>();
  private unsentTotal = 0;
  private readonly backlogs = new Map<string, ClientBacklog>();
  private readonly roomBacklogs = new Map<string, Backlog>();
  private latest: { text: string; message: Message } | null = null;
  private readonly sendLimits: typeof SEND_LIMITS;

  constructor(private readonly db: RoomDatabase, private readonly env: Record<string, unknown>, private readonly evictAfterMs = IDLE_EVICT_MS, sendLimits: Partial<typeof SEND_LIMITS> = {}) {
    this.sendLimits = { ...SEND_LIMITS, ...sendLimits };
    db.setAlarmListener(() => this.armAlarms());
    this.armAlarms();
  }

  get size() {
    return this.instances.size;
  }

  connect(party: string, name: string, socket: RoomSocket, client?: string): Peer {
    const instance = this.closing ? null : this.instance(party, name);
    const conn = new Connection(randomUUID(), socket);
    if (!instance) {
      socket.close(1001, 'SERVER_RESTART');
      return { id: conn.id, message() {}, closed() {} };
    }
    instance.connections.set(conn.id, conn);
    instance.run(() => {
      if (!conn.open) return;
      conn.connected = true;
      instance.room.onConnect(conn, client);
    });
    let gone = false;
    conn.release = () => {
      if (gone) return;
      gone = true;
      conn.open = false;
      instance.run(() => {
        instance.connections.delete(conn.id);
        if (conn.connected) instance.room.onClose(conn);
      });
    };
    return {
      id: conn.id,
      message: (data: string) => {
        // ws keeps delivering frames until the close handshake ends, so a closing connection is cut off here.
        if (conn.open) instance.run(() => conn.connected && conn.open && instance.room.onMessage(data, conn));
      },
      closed: conn.release,
    };
  }

  attach(party: string, name: string, ws: WebSocket, client?: string) {
    const room = `${party}:${name}`;
    this.unsent.set(ws, { room, client: client ?? '', holder: `${client ?? ''} ${room}`, offset: 0, bytes: 0, since: 0, writing: false });
    const peer = this.connect(party, name, {
      send: data => this.queue(ws, data),
      close: (code, reason) => this.finish(ws, () => {
        try { ws.close(code, reason); } catch { ws.terminate(); }
      }),
    }, client);
    let alive = true;
    const heartbeat = setInterval(() => {
      if (!alive) { ws.terminate(); return; }
      alive = false;
      ws.ping();
    }, HEARTBEAT_MS);
    ws.on('pong', () => { alive = true; });
    ws.on('message', (data, isBinary) => {
      alive = true;
      if (!isBinary) peer.message(String(data));
    });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      clearInterval(heartbeat);
      this.forget(ws);
      peer.closed();
    });
  }

  private queue(ws: WebSocket, text: string) {
    const out = this.unsent.get(ws);
    if (!out) return;
    const message = this.share(out.room, text);
    this.charge(out, message, 1);
    const entry: Waiting = { message };
    if (out.last) out.last.next = entry;
    else out.first = entry;
    out.last = entry;
    count(out, message.data.length + this.sendLimits.messageBytes, message.at);
    if (!out.writing) this.write(ws, out);
    if (out.bytes > this.sendLimits.socketBytes) this.drop(ws);
    if (this.unsentTotal > this.sendLimits.totalBytes) this.makeRoom();
  }

  // A broadcast reaches all its receivers within one task, so they share one copy. Outside Node's pool a small message
  // cannot keep a larger block of memory alive.
  private share(room: string, text: string) {
    if (this.latest?.text === text && this.latest.message.room === room) return this.latest.message;
    const data = Buffer.allocUnsafeSlow(Buffer.byteLength(text));
    data.write(text);
    const message: Message = { room, data, at: performance.now(), receivers: new Map() };
    this.latest = { text, message };
    queueMicrotask(() => { this.latest = null; });
    return message;
  }

  private charge({ client, room, holder }: Outgoing, { data, at, receivers }: Message, change: 1 | -1) {
    const before = receivers.get(holder) ?? 0;
    const others = receivers.size - (before ? 1 : 0);
    const after = before + change;
    if (after) receivers.set(holder, after);
    else receivers.delete(holder);
    const first = before === 0 || after === 0;
    const overhead = this.sendLimits.messageBytes;
    const held = change * ((first && others === 0 ? data.length : 0) + overhead);
    this.unsentTotal += held;
    let whole = this.roomBacklogs.get(room);
    if (!whole) this.roomBacklogs.set(room, whole = { bytes: 0, since: 0 });
    count(whole, held, at);
    if (whole.bytes === 0) this.roomBacklogs.delete(room);
    let backlog = this.backlogs.get(holder);
    if (!backlog) this.backlogs.set(holder, backlog = { client, room, bytes: 0, since: 0 });
    count(backlog, change * ((first ? data.length : 0) + overhead), at);
    if (backlog.bytes === 0) this.backlogs.delete(holder);
  }

  // The client or the room that has kept the most bytes waiting for the longest pays: a client with its heaviest room, a room
  // with its heaviest client, and there the heaviest connection. Size alone would pick members who read a burst, age or
  // reading speed alone a slow member with little waiting. Rooms alone would miss a client that spreads over many, clients
  // alone a room filled from many addresses. Behind a proxy that hides addresses everyone is one client, and the room decides.
  private makeRoom() {
    while (this.unsentTotal > this.sendLimits.totalBytes) {
      const clients = new Map<string, Backlog>();
      for (const { client, bytes, since } of this.backlogs.values()) {
        const sum = clients.get(client);
        if (sum) { sum.bytes += bytes; sum.since += since; }
        else clients.set(client, { bytes, since });
      }
      const payer = heaviest([...clients, ...this.roomBacklogs]);
      const holder = heaviest([...this.backlogs].filter(([, { client, room }]) => client === payer || room === payer));
      const ws = heaviest([...this.unsent].filter(([, out]) => out.holder === holder));
      if (!ws) return;
      this.drop(ws);
    }
  }

  private write(ws: WebSocket, out: Outgoing) {
    if (this.unsent.get(ws) !== out) return;
    out.writing = out.first !== undefined;
    if (!out.writing) {
      if (out.close) { this.forget(ws); out.close(); }
      return;
    }
    if (!out.close) this.watch(ws, out);
    let finished = 0;
    let room = BATCH_BYTES;
    for (let entry = out.first; entry && room > 0;) {
      const { data } = entry.message;
      const part = data.subarray(out.offset, out.offset + room);
      const fin = out.offset + part.length === data.length;
      room -= part.length + this.sendLimits.messageBytes;
      out.offset = fin ? 0 : out.offset + part.length;
      if (fin) { finished++; entry = entry.next; }
      ws.send(part, { binary: false, fin }, entry && room > 0 ? undefined : error => {
        if (this.unsent.get(ws) !== out) return;
        if (error) { this.forget(ws); return; }
        if (!out.close) clearInterval(out.timer);
        while (finished-- > 0) this.shift(out);
        // Without a pause a fast reader would have its whole queue written in one go.
        setImmediate(() => this.write(ws, out));
      });
    }
  }

  private watch(ws: WebSocket, out: Outgoing) {
    let quiet = 0;
    out.timer = setInterval(() => {
      quiet += this.sendLimits.stalledMs;
      if (quiet >= this.sendLimits.quietMs || out.bytes > this.sendLimits.stalledBytes) this.drop(ws);
    }, this.sendLimits.stalledMs);
    out.timer.unref?.();
  }

  // The close frame has to follow everything already queued. A peer that does not take it all in time is cut off.
  private finish(ws: WebSocket, close: () => void) {
    const out = this.unsent.get(ws);
    if (!out) { close(); return; }
    out.close = close;
    clearInterval(out.timer);
    out.timer = setTimeout(() => this.drop(ws), this.sendLimits.quietMs);
    out.timer.unref?.();
    if (!out.writing) this.write(ws, out);
  }

  private shift(out: Outgoing) {
    const { message, next } = out.first!;
    out.first = next;
    if (!next) out.last = undefined;
    count(out, -message.data.length - this.sendLimits.messageBytes, message.at);
    this.charge(out, message, -1);
  }

  private forget(ws: WebSocket) {
    const out = this.unsent.get(ws);
    if (!out) return;
    this.unsent.delete(ws);
    clearInterval(out.timer);
    while (out.first) this.shift(out);
  }

  // A close frame would wait behind the unsent data, so these sockets are cut off without one.
  private drop(ws: WebSocket) {
    this.forget(ws);
    ws.terminate();
  }

  listen(server: Server, toRequest: (req: IncomingMessage) => Request, guard: (request: Request) => Promise<Response | null>) {
    const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      socket.on('error', () => socket.destroy());
      void (async () => {
        let request: Request;
        try { request = toRequest(req); } catch { return refuse(socket, 400); }
        const refused = await guard(request).catch(() => new Response(null, { status: 503 }));
        if (refused) return refuse(socket, refused.status, refused.headers.get('Retry-After'));
        const match = ROOM_ROUTE_RE.exec(new URL(request.url).pathname);
        if (!match) return refuse(socket, 404);
        if (this.closing) return refuse(socket, 503);
        const ip = request.headers.get('CF-Connecting-IP');
        wss.handleUpgrade(req, socket, head, ws => this.attach(match[1], match[2], ws, ip ? clientPrefix(ip) : undefined));
      })();
    });
    return wss;
  }

  /** Closes every socket so clients reconnect to the next process and rooms still see the departures, then lets handlers finish. */
  async shutdown(timeoutMs = 5000) {
    this.closing = true;
    clearTimeout(this.alarmTimer);
    for (const instance of this.instances.values()) {
      clearTimeout(instance.evictTimer);
      for (const conn of [...instance.connections.values()]) {
        conn.close(1001, 'SERVER_RESTART');
        conn.release();
      }
    }
    const deadline = Date.now() + timeoutMs;
    while ([...this.instances.values()].some(instance => instance.pending > 0) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }

  private instance(party: string, name: string): RoomInstance | null {
    const create = PARTIES[party];
    if (!create) return null;
    const key = `${party}:${name}`;
    let instance = this.instances.get(key);
    if (!instance) {
      const created = new RoomInstance(name, this.env, this.db.storage(key), create, idle => this.idle(key, idle));
      this.instances.set(key, created);
      created.ready.then(started => { if (!started && this.instances.get(key) === created) this.instances.delete(key); });
      instance = created;
    }
    clearTimeout(instance.evictTimer);
    return instance;
  }

  // Alarms live in SQLite and wake a fresh instance, so an empty room can leave memory like an evicted Durable Object.
  private idle(key: string, instance: RoomInstance) {
    if (instance.busy || this.closing) return;
    clearTimeout(instance.evictTimer);
    instance.evictTimer = setTimeout(() => {
      if (!instance.busy && this.instances.get(key) === instance) this.instances.delete(key);
    }, this.evictAfterMs);
    instance.evictTimer.unref?.();
  }

  private armAlarms() {
    clearTimeout(this.alarmTimer);
    if (this.closing) return;
    const next = this.db.nextAlarm();
    if (next === null) return;
    this.alarmTimer = setTimeout(() => this.fireAlarms(), Math.min(Math.max(next - Date.now(), 0), MAX_TIMER_MS));
    this.alarmTimer.unref?.();
  }

  private fireAlarms() {
    for (const key of this.db.takeDueAlarms()) {
      const split = key.indexOf(':');
      const instance = this.instance(key.slice(0, split), key.slice(split + 1));
      instance?.run(() => instance.room.onAlarm?.());
    }
    this.armAlarms();
  }
}

function refuse(socket: Duplex, status: number, retryAfter?: string | null) {
  if (!socket.writable) { socket.destroy(); return; }
  const lines = [`HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ''}`, 'Connection: close', 'Content-Length: 0', 'Cache-Control: no-store'];
  if (retryAfter && /^\d+$/.test(retryAfter)) lines.push(`Retry-After: ${retryAfter}`);
  socket.end(`${lines.join('\r\n')}\r\n\r\n`);
}
