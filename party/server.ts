import { Server, getServerByName, type Connection, type ConnectionContext } from 'partyserver';
import { clientPrefix } from '../src/lib/httpLimits';
import ChatRoom from './chat';
import WhiteboardRoom from './whiteboard';
import { ROOM_ROUTE_RE, connectionRequest, type Room, type RoomHost } from './access';

export type RealtimeEnv = {
  CHAT: DurableObjectNamespace<RoomServer>;
  WHITEBOARD: DurableObjectNamespace<RoomServer>;
  ROOM_TURN_SECRET?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
};

export abstract class RoomServer extends Server<RealtimeEnv> {
  static options = { hibernate: true };
  protected abstract readonly room: Room;

  protected host(): RoomHost {
    const server = this;
    return {
      get name() { return server.name; },
      env: this.env as Record<string, unknown>,
      storage: this.ctx.storage,
      getConnections: () => this.getConnections(),
    };
  }

  onStart(): Promise<void> | void {
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
    return this.room.onStart?.();
  }
  onConnect(conn: Connection, ctx: ConnectionContext): void {
    const ip = ctx.request.headers.get('CF-Connecting-IP');
    this.room.onConnect(conn, ip ? clientPrefix(ip) : undefined);
  }
  onMessage(conn: Connection, message: string | ArrayBuffer | ArrayBufferView): Promise<void> | void {
    if (typeof message === 'string') return this.room.onMessage(message, conn);
  }
  async onClose(conn: Connection): Promise<void> {
    this.room.onClose(conn);
    await this.clearUnused(conn);
  }
  // PartyServer stores the room name as soon as anyone connects. A room without a cleanup alarm holds nothing else, so
  // that record goes with the last socket.
  private async clearUnused(closing: Connection): Promise<void> {
    const empty = () => [...this.getConnections()].every(conn => conn === closing);
    if (empty() && await this.ctx.storage.getAlarm() === null && empty()) await this.ctx.storage.deleteAll();
  }
  onAlarm(): Promise<void> | void { return this.room.onAlarm?.(); }
}

export class ChatServer extends RoomServer {
  protected readonly room: ChatRoom = new ChatRoom(this.host());
}

export class WhiteboardServer extends RoomServer {
  protected readonly room: WhiteboardRoom = new WhiteboardRoom(this.host());
}

export async function routeRealtimeRequest(request: Request, env: RealtimeEnv): Promise<Response | null> {
  const match = ROOM_ROUTE_RE.exec(new URL(request.url).pathname);
  if (!match) return null;
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
  const namespaces: Record<string, () => DurableObjectNamespace<RoomServer>> = {
    main: () => env.CHAT,
    whiteboard: () => env.WHITEBOARD,
  };
  const namespace = namespaces[match[1]]();
  const stub = await getServerByName(namespace, match[2]);
  return stub.fetch(connectionRequest(request));
}
