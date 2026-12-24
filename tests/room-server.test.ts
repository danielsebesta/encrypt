import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { accessChannel } from '../src/lib/roomAccess';

const partyserver = `data:text/javascript,${encodeURIComponent(`
  export class Server {
    constructor(ctx, env) { this.ctx = ctx; this.env = env; }
    get name() { return this.ctx.id.name; }
    getConnections() { return this.ctx.open(); }
  }
  export const getServerByName = async () => null;
`)}`;
registerHooks({ resolve: (specifier, context, next) => specifier === 'partyserver' ? { url: partyserver, shortCircuit: true } : next(specifier, context) });

const token = 'a'.repeat(64);

async function durableRoom(kind: 'ChatServer' | 'WhiteboardServer') {
  const servers = await import('../party/server');
  const stored = new Map<string, unknown>([['__ps_name', 'room']]);
  const conns: any[] = [];
  let alarm: number | null = null;
  const server: any = new servers[kind]({
    id: { name: await accessChannel(token) },
    open: () => conns.values(),
    storage: {
      get: async (key: string) => stored.get(key), put: async (key: string, value: unknown) => { stored.set(key, value); },
      getAlarm: async () => alarm, setAlarm: async (time: number) => { alarm = time; }, deleteAll: async () => { stored.clear(); alarm = null; },
    },
  } as any, {} as any);
  const connect = () => {
    const conn: any = { id: crypto.randomUUID(), state: null, setState(state: unknown) { this.state = state; }, send() {}, close() {} };
    conns.push(conn);
    server.onConnect(conn, { request: new Request('https://relay.test/') });
    return conn;
  };
  const leave = async (conn: any) => { conns.splice(conns.indexOf(conn), 1); await server.onClose(conn); };
  const join = (conn: any) => server.onMessage(conn, JSON.stringify({ type: 'join', token }));
  return { stored, connect, leave, join, alarm: () => alarm };
}

for (const kind of ['ChatServer', 'WhiteboardServer'] as const) test(`${kind}: a room nobody joined leaves no stored record`, async () => {
  const room = await durableRoom(kind);
  const [first, last] = [room.connect(), room.connect()];
  await room.leave(first);
  assert.equal(room.stored.size, 1);
  await room.leave(last);
  assert.equal(room.stored.size, 0);
  assert.equal(room.alarm(), null);
});

test('ChatServer: a room that was joined keeps its settings until the cleanup alarm', async () => {
  const room = await durableRoom('ChatServer');
  const member = room.connect();
  await room.join(member);
  await room.leave(member);
  assert.ok(room.alarm());
  assert.ok(room.stored.has('room-config'));
  await room.leave(room.connect());
  assert.ok(room.stored.has('room-config'));
});
