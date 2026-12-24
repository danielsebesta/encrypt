import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';
import { accessChannel } from '../src/lib/roomAccess';
import { RealtimeRooms } from '../src/adapters/node/realtime';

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

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => boolean, ms = 5000) {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) throw new Error('timed out');
    await pause(2);
  }
}

class Socket extends EventEmitter {
  received: any[] = [];
  writes: { data: Buffer; fin: boolean; done?: () => void }[] = [];
  partial: Buffer[] = [];
  dropped = false;
  closedWith: number | null = null;
  reading: ReturnType<typeof setInterval> | undefined;
  send(data: Buffer, { fin }: { fin: boolean }, done?: () => void) { this.writes.push({ data, fin, done }); }
  read() {
    for (const { data, fin, done } of this.writes.splice(0)) {
      this.partial.push(data);
      if (fin) this.received.push(JSON.parse(String(Buffer.concat(this.partial.splice(0)))));
      done?.();
    }
  }
  readEvery(ms: number) { this.reading = setInterval(() => this.read(), ms); }
  stopReading() { clearInterval(this.reading); }
  ping() {}
  close(code: number) { this.closedWith = code; }
  terminate() { this.dropped = true; this.end(); }
  end() { this.stopReading(); setImmediate(() => this.emit('close')); }
  say(message: unknown) { this.emit('message', JSON.stringify(message), false); }
  parts() { return this.received.filter(m => m.type === 'envelope').map(m => m.id); }
}

async function nodeBoard(limits?: ConstructorParameters<typeof RealtimeRooms>[3]) {
  const db = { setAlarmListener() {}, nextAlarm: () => null, takeDueAlarms: () => [], storage: () => ({}) };
  const rooms: any = new RealtimeRooms(db as any, {}, 0, limits);
  const name = await accessChannel(token);
  const sockets: Socket[] = [];
  const join = async () => {
    const ws = new Socket();
    sockets.push(ws);
    rooms.attach('whiteboard', name, ws);
    ws.readEvery(1);
    ws.say({ type: 'join', token });
    await until(() => ws.received.some(m => m.type === 'init'));
    return ws;
  };
  const part = (from: Socket, id: string, size: number) => from.say({ type: 'envelope', kind: 'doc-part', id, payload: 'A'.repeat(size) });
  const leave = async () => {
    for (const ws of sockets) ws.end();
    await until(() => rooms.unsent.size === 0 && rooms.size === 0);
    assert.equal(rooms.unsentTotal, 0);
    assert.equal(rooms.latest, null);
  };
  return { rooms, join, part, leave };
}

test('members who keep reading receive everything when a whole room sends its board at once', async () => {
  const { rooms, join, part, leave } = await nodeBoard();
  const members: Socket[] = [];
  for (let i = 0; i < 16; i++) members.push(await join());
  for (const ws of members) { ws.stopReading(); ws.readEvery(10); }
  let most = 0;
  const watch = setInterval(() => { most = Math.max(most, ...[...rooms.unsent.values()].map((out: any) => out.bytes)); }, 1);
  members.forEach((ws, i) => { for (let n = 0; n < 3; n++) part(ws, `${i}:${n}`, 640_000); });
  await until(() => members.every(ws => ws.dropped || ws.parts().length === 45), 20_000);
  clearInterval(watch);
  members.forEach((ws, i) => {
    assert.equal(ws.dropped, false);
    assert.equal(new Set(ws.parts()).size, 45);
    assert.ok(!ws.parts().some(id => id.startsWith(`${i}:`)));
  });
  assert.ok(most > 16 * 1024 * 1024);
  await leave();
});

test('a long queue is dropped once nothing leaves it for a while, also when nothing more is sent', async () => {
  const { rooms, join, part, leave } = await nodeBoard({ stalledBytes: 1_000_000, stalledMs: 300 });
  const [sender, slow, stuck, short] = [await join(), await join(), await join(), await join()];
  for (const ws of [slow, stuck, short]) ws.stopReading();
  slow.readEvery(100);
  for (let n = 0; n < 4; n++) part(sender, `p${n}`, 400_000);
  await until(() => [...rooms.unsent.values()].filter((out: any) => out.bytes > 1_600_000).length === 3);
  while (short.parts().length < 2) { short.read(); await pause(1); }
  await until(() => rooms.unsent.get(short).bytes < 1_000_000);
  assert.equal(stuck.dropped, false);
  await until(() => stuck.dropped, 1000);
  await until(() => slow.parts().length === 4);
  await pause(350);
  assert.deepEqual([sender, slow, short].map(ws => ws.dropped), [false, false, false]);
  await leave();
});

test('a queue past the hard limit is dropped at once, even while it drains', async () => {
  const { join, part, leave } = await nodeBoard({ stalledBytes: 500_000, stalledMs: 60_000, socketBytes: 2_000_000 });
  const [sender, slow] = [await join(), await join()];
  slow.stopReading();
  for (let n = 0; n < 4; n++) part(sender, `p${n}`, 600_000);
  await until(() => slow.dropped, 1000);
  assert.equal(sender.dropped, false);
  await leave();
});

test('a message waiting for many receivers counts once, and the total stays under its limit', async () => {
  const { rooms, join, part, leave } = await nodeBoard({ totalBytes: 5_000_000 });
  const sender = await join();
  const receivers = [await join(), await join(), await join(), await join()];
  for (const ws of receivers) ws.stopReading();
  for (let n = 0; n < 4; n++) part(sender, `p${n}`, 600_000);
  await until(() => rooms.unsent.get(receivers[3]).bytes > 2_400_000);
  assert.ok(rooms.unsentTotal < 4_500_000);
  assert.ok(receivers.every(ws => !ws.dropped));
  receivers[0].readEvery(1);
  await until(() => receivers[0].parts().length === 4);
  let most = 0;
  for (let n = 4; n < 12; n++) {
    part(n < 8 ? sender : receivers[0], `p${n}`, n < 8 ? 100_000 : 700_000);
    await pause(20);
    most = Math.max(most, rooms.unsentTotal);
  }
  assert.ok(most <= 5_000_000);
  assert.ok(receivers.slice(1).some(ws => ws.dropped));
  assert.deepEqual([sender, receivers[0]].map(ws => ws.dropped), [false, false]);
  await leave();
});

test('a close from the relay comes after everything already queued', async () => {
  const { rooms, join, part, leave } = await nodeBoard();
  const [sender, slow] = [await join(), await join()];
  slow.stopReading();
  for (let n = 0; n < 4; n++) part(sender, `p${n}`, 600_000);
  await pause(50);
  assert.equal(slow.closedWith, null);
  for (let n = 0; n <= 300; n++) slow.emit('message', '{}', false);
  await until(() => rooms.unsent.get(slow).close);
  assert.equal(slow.closedWith, null);
  slow.readEvery(1);
  await until(() => slow.closedWith === 4008);
  assert.deepEqual(slow.parts(), ['p0', 'p1', 'p2', 'p3']);
  await leave();
});
