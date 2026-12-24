import { issueTurnGrant } from "../src/lib/turnGrant";
import {
  normalizeChatMode,
  type ChatMode,
} from "../src/lib/chatRoomSettings";
import { isPushEndpoint, isPushTag, normalizePushTarget, readVapidKeys, sendPush, type PushTarget } from "../src/lib/webPush";
import { RoomAccess, type RoomConnection, type RoomHost } from "./access";

type RoomConfig = { mode: ChatMode; authMode: "password"; createdAt: number; v: 3 };

type RoomState = {
  config: RoomConfig | null;
};

// Every connection gets a random tag, told to it alone at first, stamped on what it sends once joined and named when it
// closes, so members can tell which of them left. Members sign the tag into their frames. It links nothing across connections and the relay learns nothing new.
type ChatConnectionState = {
  joined: boolean;
  tag?: string;
  push?: string;
  pushEpoch?: number;
};

type ClientMessageEnvelope = {
  type: "message";
  id: string;
  payload: string;
  createdAt?: number;
};

const CONFIG_KEY = "room-config";
const PUSH_KEY = "push-endpoints";
const MAX_PUSH_ENDPOINTS = 64;
const PUSH_COOLDOWN_MS = 15_000;
const MAX_ENCRYPTED_PAYLOAD_CHARS = 720_000;
const EMPTY_ROOM_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ALARM_REFRESH_MS = 60 * 60 * 1000;
const SAFE_ID_RE = /^[A-Za-z0-9:_-]{1,128}$/;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const DEFAULT_CONFIG: RoomConfig = {
  mode: "live",
  authMode: "password",
  createdAt: 0,
  v: 3,
};

export default class ChatRoom {
  access: RoomAccess;
  private queue = Promise.resolve();
  // Relayed envelope ids per connection, so a retry is relayed once and no member can use up an id of another.
  // Receivers drop what is sent again after a reconnect. Bounded FIFO; rooms are ephemeral.
  private seenIds = new Set<string>();
  private lastPushAt = 0;
  private lastAlarmAt = 0;
  state: RoomState = { config: null };

  constructor(private host: RoomHost) {
    this.access = new RoomAccess(host);
  }

  async onStart() {
    this.access.enforceDeadlines();
    this.state.config = this.normalizeConfig(await this.host.storage.get<RoomConfig>(CONFIG_KEY));
  }

  onConnect(conn: RoomConnection, client?: string) {
    if (!this.access.admit(conn, client)) return;
    const tag = crypto.randomUUID();
    conn.setState({ joined: false, tag });
    this.access.open(conn);
    const pushKey = readVapidKeys(this.host.env)?.publicKey;

    conn.send(JSON.stringify({
      type: "init",
      presence: this.getJoinedConnectionCount(),
      locked: this.access.locked(),
      config: this.state.config,
      acks: true,
      tag,
      ...(pushKey ? { push: pushKey } : {}),
    }));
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

    if (!parsed || typeof parsed !== "object" || this.access.closed(sender)) return;
    switch (parsed.type) {
      case "join": {
        const alreadyJoined = this.access.has(sender);
        if (this.access.full(sender)) { this.access.revoke(sender, 4008, "ROOM_FULL"); return; }
        if (!await this.access.join(sender, parsed.token, parsed.pass)) {
          if (this.access.shutOut(sender, parsed.pass)) this.access.revoke(sender, 4001, "ROOM_LOCKED");
          else this.access.revoke(sender, 4003, "FORBIDDEN");
          return;
        }
        this.pushBackCleanup();
        const hadConfig = Boolean(this.state.config);
        if (!this.state.config) {
          await this.setRoomConfig(parsed.config);
        }
        const configMessage = JSON.stringify({ type: "room-config", config: this.state.config });
        if (!alreadyJoined) {
          sender.setState({ ...(sender.state as ChatConnectionState), joined: true });
          this.broadcastPresence();
        }
        sender.send(configMessage);
        // A pass means this member still takes the room for locked, and an unlock since its init only reached members.
        if (parsed.pass !== undefined && !this.access.locked()) sender.send(JSON.stringify({ type: "unlocked" }));
        if (!hadConfig) {
          this.broadcast(configMessage, [sender.id], true);
        }
        break;
      }

      case "message": {
        if (!this.isJoined(sender)) return;
        const envelope = this.normalizeClientMessage(parsed);
        if (!envelope) {
          if (typeof parsed.id === "string" && SAFE_ID_RE.test(parsed.id)) sender.send(JSON.stringify({ type: "nack", id: parsed.id }));
          return;
        }
        sender.send(JSON.stringify({ type: "ack", id: envelope.id }));
        const tag = this.tagOf(sender);
        const seenKey = `${tag ?? sender.id}:${envelope.id}`;
        if (this.seenIds.has(seenKey)) return;
        this.seenIds.add(seenKey);
        if (this.seenIds.size > 50_000) this.seenIds.delete(this.seenIds.values().next().value!);
        this.broadcast(JSON.stringify(tag ? { ...envelope, from: tag } : envelope), [sender.id]);
        void this.wakeSleepers().catch(() => {});
        break;
      }

      case "push-subscribe": {
        if (!this.isJoined(sender) || !readVapidKeys(this.host.env) || !isPushEndpoint(parsed.endpoint)) return;
        const target = normalizePushTarget({ endpoint: parsed.endpoint, tag: parsed.tag, p256dh: parsed.keys?.p256dh, auth: parsed.keys?.auth });
        if (!target) return;
        const { push: own, pushEpoch = 0 } = sender.state as ChatConnectionState;
        const epoch = this.safeEpoch(parsed.epoch);
        // A subscribe that was still in flight when the member muted must not bring the registration back.
        if (epoch !== undefined && epoch < pushEpoch) return;
        const kept = (await this.pushTargets()).filter(item =>
          item.endpoint !== target.endpoint && item.endpoint !== own && !(target.tag && item.tag === target.tag));
        // A full list refuses newcomers, so nobody can push another device's registration out.
        if (kept.length >= MAX_PUSH_ENDPOINTS) return;
        await this.host.storage.put(PUSH_KEY, [...kept, target]);
        sender.setState({ ...(sender.state as ChatConnectionState), push: target.endpoint, ...(epoch === undefined ? {} : { pushEpoch: epoch }) });
        break;
      }

      case "push-unsubscribe": {
        // A device that is no longer a member can still withdraw, also from a locked room: the token proves the room
        // password, as in a join, but grants no membership.
        if (!this.isJoined(sender) && !await this.access.proves(parsed.token)) return;
        const state = sender.state as ChatConnectionState;
        const epoch = this.safeEpoch(parsed.epoch);
        if (epoch !== undefined) sender.setState({ ...state, pushEpoch: Math.max(epoch, state.pushEpoch ?? 0) });
        // Knowing an endpoint or its tag proves ownership, so a reconnected device can still revoke it.
        const tag = isPushTag(parsed.tag) ? parsed.tag : undefined;
        const endpoint = isPushEndpoint(parsed.endpoint) ? parsed.endpoint : tag ? undefined : state.push;
        if (endpoint || tag) await this.removePushTargets(endpoint, tag);
        sender.send(JSON.stringify({ type: "push-unsubscribed", endpoint, tag, epoch }));
        break;
      }

      case "forget":
        break;

      case "typing":
        if (!this.isJoined(sender)) return;
        this.broadcast(JSON.stringify({ type: "typing" }), [sender.id]);
        break;

      case "lock":
        if (this.isJoined(sender)) this.access.lock();
        break;

      case "unlock":
        if (this.isJoined(sender)) this.access.unlock();
        break;

      case "turn-grant": {
        if (!this.isJoined(sender)) return;
        const secret = this.host.env.ROOM_TURN_SECRET;
        if (typeof secret !== 'string' || secret.length < 32) return;
        sender.send(JSON.stringify({ type: 'turn-grant', token: await issueTurnGrant(secret, this.host.name) }));
        break;
      }
      case "ping":
        sender.send(JSON.stringify({
          type: "pong",
          ...(typeof parsed.t === "number" && Number.isFinite(parsed.t) ? { t: parsed.t } : {}),
        }));
        break;
    }
  }

  onClose(conn: RoomConnection) {
    const wasJoined = this.access.wasMember(conn);
    const tag = this.tagOf(conn);
    this.access.remove(conn);
    if (wasJoined) this.broadcastPresence(tag, [conn.id]);
    if (wasJoined && this.getJoinedConnectionCount() === 0) this.pushBackCleanup();
  }

  // Only members schedule or move the cleanup alarm; a socket that never joins leaves the stored room as it was.
  // The alarm stays scheduled even while people are connected, so a crash or a restart that never runs
  // onClose still deletes the room once it has been idle long enough.
  // Moving a week-long deadline by minutes is pointless, so the alarm is rewritten at most once an hour.
  private pushBackCleanup(force = false) {
    const now = Date.now();
    if (!force && now - this.lastAlarmAt < ALARM_REFRESH_MS) return;
    this.lastAlarmAt = now;
    void this.host.storage.setAlarm(now + EMPTY_ROOM_TTL_MS).catch(() => {});
  }

  async onAlarm() {
    this.access.enforceDeadlines();
    if (this.getJoinedConnectionCount() > 0) {
      this.pushBackCleanup(true);
      return;
    }
    this.state = { config: null };
    this.lastAlarmAt = 0;
    await this.host.storage.deleteAll();
  }

  private async pushTargets(): Promise<PushTarget[]> {
    const stored = (await this.host.storage.get<unknown[]>(PUSH_KEY)) ?? [];
    return (Array.isArray(stored) ? stored : []).map(normalizePushTarget).filter((item): item is PushTarget => item !== null);
  }

  private async removePushTargets(endpoint?: string, tag?: string) {
    const targets = await this.pushTargets();
    const matches = (item: PushTarget) => item.endpoint === endpoint || (tag !== undefined && item.tag === tag);
    const removed = new Set(targets.filter(matches).map(item => item.endpoint));
    if (removed.size) await this.host.storage.put(PUSH_KEY, targets.filter(item => !matches(item)));
    if (endpoint) removed.add(endpoint);
    for (const conn of this.host.getConnections()) {
      const state = conn.state as ChatConnectionState | null;
      if (state?.push && removed.has(state.push)) conn.setState({ ...state, push: undefined });
    }
  }

  private async wakeSleepers() {
    const keys = readVapidKeys(this.host.env);
    const now = Date.now();
    if (!keys || now - this.lastPushAt < PUSH_COOLDOWN_MS) return;
    const previous = this.lastPushAt;
    this.lastPushAt = now;
    const targets = await this.pushTargets();
    const awake = new Set<string>();
    for (const conn of this.host.getConnections()) {
      const endpoint = (conn.state as ChatConnectionState | null)?.push;
      if (endpoint) awake.add(endpoint);
    }
    const sleeping = targets.filter(target => !awake.has(target.endpoint));
    if (!sleeping.length) { this.lastPushAt = previous; return; }
    const results = await Promise.all(sleeping.map(target => sendPush(target, keys)));
    const gone = new Set(sleeping.filter((_, index) => results[index] === "gone").map(target => target.endpoint));
    if (!gone.size) return;
    this.queue = this.queue
      .then(async () => {
        const current = await this.pushTargets();
        await this.host.storage.put(PUSH_KEY, current.filter(target => !gone.has(target.endpoint)));
      })
      .catch(() => {});
    await this.queue;
  }

  private async setRoomConfig(input: unknown) {
    const normalized = this.normalizeConfig(input) ?? {
      ...DEFAULT_CONFIG,
      createdAt: Date.now(),
    };
    this.state.config = normalized;
    await this.host.storage.put(CONFIG_KEY, normalized);
  }

  private normalizeConfig(input: unknown): RoomConfig | null {
    if (!input || typeof input !== "object") return null;
    const value = input as Record<string, unknown>;
    const createdAt = typeof value.createdAt === "number" ? value.createdAt : Date.now();
    if (value.authMode !== "password" || value.v !== 3) return null;
    return { mode: normalizeChatMode(value.mode), authMode: "password", createdAt, v: 3 };
  }

  private normalizeClientMessage(input: unknown): ClientMessageEnvelope | null {
    if (!input || typeof input !== "object") return null;
    const parsed = input as Partial<ClientMessageEnvelope>;
    if (parsed.type !== "message") return null;
    if (typeof parsed.id !== "string" || !SAFE_ID_RE.test(parsed.id)) return null;
    if (typeof parsed.payload !== "string") return null;
    if (parsed.payload.length < 16 || parsed.payload.length > MAX_ENCRYPTED_PAYLOAD_CHARS) return null;
    if (!B64URL_RE.test(parsed.payload)) return null;
    const createdAt = this.safeTimestamp(parsed.createdAt);

    return {
      type: "message",
      id: parsed.id,
      payload: parsed.payload,
      ...(createdAt ? { createdAt } : {}),
    };
  }

  private safeEpoch(value: unknown): number | undefined {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  }

  private safeTimestamp(value: unknown): number | undefined {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
    return Math.round(value);
  }

  private getJoinedConnectionCount(): number {
    let count = 0;
    for (const conn of this.host.getConnections()) {
      if (this.isJoined(conn)) count++;
    }
    return count;
  }

  private isJoined(conn: RoomConnection): boolean {
    return this.access.has(conn);
  }

  private tagOf(conn: RoomConnection): string | undefined {
    const tag = (conn.state as ChatConnectionState | null)?.tag;
    return typeof tag === "string" ? tag : undefined;
  }

  // Sockets still waiting to prove the password learn the count, never which member left.
  private broadcastPresence(left?: string, exclude?: string[]) {
    const count = this.getJoinedConnectionCount();
    const waiting = JSON.stringify({ type: "presence", count });
    const joined = left ? JSON.stringify({ type: "presence", count, left }) : waiting;
    for (const conn of this.host.getConnections()) {
      if (exclude && exclude.includes(conn.id)) continue;
      conn.send(this.isJoined(conn) ? joined : waiting);
    }
  }

  private broadcast(message: string, exclude?: string[], includeWaiting = false) {
    for (const conn of this.host.getConnections()) {
      if (exclude && exclude.includes(conn.id)) continue;
      if (!includeWaiting && !this.isJoined(conn)) continue;
      conn.send(message);
    }
  }
}
