import { RoomAccess, type RoomConnection, type RoomHost } from './access';

const KINDS = ['doc', 'doc-part', 'chat', 'cursor', 'verify', 'verify-ack'];

export default class WhiteboardRoom {
  access: RoomAccess;
  private queue = Promise.resolve();

  constructor(private host: RoomHost) {
    this.access = new RoomAccess(host, 300);
  }

  onStart() {
    this.access.enforceDeadlines();
  }

  onConnect(conn: RoomConnection, client?: string) {
    if (!this.access.admit(conn, client)) return;
    if (this.access.locked()) {
      conn.send(JSON.stringify({ type: "error", code: "ROOM_LOCKED" }));
      this.access.revoke(conn, 4001, "ROOM_LOCKED");
      return;
    }
    this.access.open(conn);
  }

  onMessage(message: string, sender: RoomConnection) {
    if (!this.access.allow(sender, message)) return;
    this.queue = this.queue.then(() => this.handleMessage(message, sender)).catch(() => {});
    return this.queue;
  }

  private async handleMessage(message: string, sender: RoomConnection) {
    let parsed: any;
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }

    if (!parsed || typeof parsed !== 'object' || this.access.closed(sender)) return;
    if (parsed.type === 'join') {
      if (this.access.full(sender)) { this.access.revoke(sender, 4008, 'ROOM_FULL'); return; }
      if (!await this.access.join(sender, parsed.token, () => this.access.locked())) { this.access.revoke(sender, 4003, 'FORBIDDEN'); return; }
      sender.send(JSON.stringify({ type: 'init', connId: sender.id, presence: this.getConnectionCount(), locked: this.access.locked() }));
      this.broadcastPresence();
      return;
    }
    if (!this.access.has(sender)) return;
    if (parsed.type === 'envelope' || parsed.type === 'envelope-to') {
      if (!KINDS.includes(parsed.kind) || typeof parsed.payload !== 'string' ||
        parsed.payload.length < 16 || parsed.payload.length > 720000 || !/^[A-Za-z0-9_-]+$/.test(parsed.payload) ||
        typeof parsed.id !== 'string' || !/^[A-Za-z0-9:_-]{1,128}$/.test(parsed.id)) return;
      message = JSON.stringify({ type: 'envelope', kind: parsed.kind, payload: parsed.payload, id: parsed.id, from: sender.id });
    }
    switch (parsed.type) {
      case "envelope":
        this.broadcast(message, [sender.id]);
        break;
      case "envelope-to":
        if (typeof parsed.to === "string") {
          for (const conn of this.host.getConnections()) {
            if (conn.id === parsed.to && this.access.has(conn)) { conn.send(message); break; }
          }
        }
        break;
      case "lock":
        if (this.access.locked()) return;
        this.access.setLocker(sender, true);
        this.broadcast(JSON.stringify({ type: "locked" }));
        break;
      case "unlock":
        if (this.access.isLocker(sender)) {
          this.access.setLocker(sender, false);
          this.broadcast(JSON.stringify({ type: "unlocked" }));
        }
        break;
    }
  }

  onClose(conn: RoomConnection) {
    const held = this.access.isLocker(conn);
    this.access.remove(conn);
    if (held) {
      this.broadcast(JSON.stringify({ type: "unlocked" }));
    }
    this.broadcast(JSON.stringify({ type: "peer-leave", id: conn.id }));
    this.broadcastPresence();
  }

  private getConnectionCount(): number {
    let count = 0;
    for (const conn of this.host.getConnections()) if (this.access.has(conn)) count++;
    return count;
  }

  private broadcastPresence() {
    this.broadcast(JSON.stringify({
      type: "presence",
      count: this.getConnectionCount(),
    }));
  }

  private broadcast(message: string, exclude?: string[]) {
    for (const conn of this.host.getConnections()) {
      if (!this.access.has(conn)) continue;
      if (exclude && exclude.includes(conn.id)) continue;
      conn.send(message);
    }
  }
}
