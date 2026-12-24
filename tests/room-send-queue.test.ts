import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import WebSocket from 'ws';
import { accessChannel } from '../src/lib/roomAccess';
import { RealtimeRooms } from '../src/adapters/node/realtime';

const token = 'd'.repeat(64);
const MB = 1_000_000;
const clock = performance.now.bind(performance);
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => boolean, ms = 10_000) {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) throw new Error('timed out');
    await pause(2);
  }
}

interface Client {
  ws: WebSocket;
  socket: Socket;
  server: WebSocket;
  received: any[];
  code: number | null;
}

async function relay(t: TestContext, limits?: ConstructorParameters<typeof RealtimeRooms>[3]) {
  const db = { setAlarmListener() {}, nextAlarm: () => null, takeDueAlarms: () => [], storage: () => ({}) };
  const rooms: any = new RealtimeRooms(db as any, {}, 0, limits);
  const server = createServer();
  const wss = rooms.listen(server, (req: any) => new Request(`http://local${req.url}`, { headers: req.headers['x-client'] ? { 'CF-Connecting-IP': req.headers['x-client'] } : {} }), async () => null);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const clients: Client[] = [];
  t.after(async () => {
    for (const { ws } of clients) ws.terminate();
    for (const ws of wss.clients) ws.terminate();
    await until(() => rooms.unsent.size === 0);
    assert.equal(rooms.unsentTotal, 0);
    assert.equal(rooms.backlogs.size, 0);
    assert.equal(rooms.roomBacklogs.size, 0);
    await rooms.shutdown(100);
    wss.close();
    await new Promise(resolve => server.close(resolve));
  });
  const join = async (key = token, address = ''): Promise<Client> => {
    const known = new Set(rooms.unsent.keys());
    const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/parties/whiteboard/${await accessChannel(key)}`, { headers: { 'x-client': address } });
    const client = { ws, received: [], code: null } as unknown as Client;
    clients.push(client);
    ws.on('error', () => {});
    ws.on('close', code => { client.code = code; });
    ws.on('message', data => client.received.push(JSON.parse(String(data))));
    ws.on('open', () => ws.send(JSON.stringify({ type: 'join', token: key })));
    await until(() => client.received.some(m => m.type === 'init'));
    client.socket = (ws as any)._socket;
    client.server = [...rooms.unsent.keys()].find(item => !known.has(item)) as WebSocket;
    return client;
  };
  const queued = (client: Client): number => rooms.unsent.get(client.server)?.bytes ?? 0;
  return { rooms, join, queued, held: (client: Client) => rooms.unsent.has(client.server) };
}

function throttle({ socket }: Client, bytesPerMs: number, chunkMs = 5) {
  const start = clock();
  const base = socket.bytesRead;
  const limit = () => {
    const ahead = (socket.bytesRead - base) / bytesPerMs - (clock() - start);
    if (ahead <= chunkMs) return;
    socket.pause();
    setTimeout(() => socket.resume(), ahead);
  };
  socket.on('data', limit);
  return () => { socket.off('data', limit); };
}

// Nothing leaves the server for this client until the returned function runs, whatever the system's buffers could take.
function hold({ server }: Client) {
  const calls: Parameters<WebSocket['send']>[] = [];
  server.send = ((...args: Parameters<WebSocket['send']>) => { calls.push(args); }) as WebSocket['send'];
  return () => {
    delete (server as Partial<WebSocket>).send;
    for (const args of calls) server.send(...args);
  };
}

function skipTime(t: TestContext) {
  let skipped = 0;
  t.mock.method(performance, 'now', () => clock() + skipped);
  return (ms: number) => { skipped += ms; };
}

function longestPause() {
  let last = performance.now();
  let most = 0;
  const timer = setInterval(() => { const now = performance.now(); most = Math.max(most, now - last); last = now; }, 1);
  return () => { clearInterval(timer); return Math.max(most, performance.now() - last); };
}

const small = (n: number) => JSON.stringify({ type: 'envelope', kind: 'cursor', payload: 'A'.repeat(16), id: `c${n}`, from: 'sender' });
const ROOMY = { stalledMs: 60_000, quietMs: 60_000 };

test('closing a receiver with 100,000 small messages waiting does not hold up the process, and they still arrive in order', async t => {
  const { rooms, join, queued } = await relay(t, ROOMY);
  const client = await join();
  client.socket.pause();
  for (let n = 0; n < 100_000; n++) rooms.queue(client.server, small(n));
  assert.ok(queued(client) > 100 * MB);
  const blocked = longestPause();
  for (let n = 0; n <= 300; n++) client.ws.send('{}');
  await until(() => rooms.unsent.get(client.server).close);
  await pause(50);
  assert.equal(client.code, null);
  client.received = [];
  client.socket.resume();
  await until(() => client.code !== null, 30_000);
  const longest = blocked();
  t.diagnostic(`longest pause ${longest.toFixed(1)} ms`);
  assert.ok(longest < 1000, `${longest}`);
  assert.equal(client.code, 4008);
  const ids = client.received.filter(m => m.type === 'envelope').map(m => m.id);
  assert.equal(ids.length, 100_000);
  assert.ok(ids.every((id, n) => id === `c${n}`));
});

test('losing a receiver with 100,000 small messages waiting does not hold up the process', async t => {
  const { rooms, join, held } = await relay(t, ROOMY);
  const [reset, dropped] = [await join(), await join()];
  for (const client of [reset, dropped]) {
    client.socket.pause();
    for (let n = 0; n < 100_000; n++) rooms.queue(client.server, small(n));
    const blocked = longestPause();
    if (client === reset) client.socket.resetAndDestroy();
    else rooms.drop(client.server);
    await until(() => !held(client));
    await pause(50);
    const longest = blocked();
    t.diagnostic(`longest pause ${longest.toFixed(1)} ms`);
    assert.ok(longest < 1000, `${longest}`);
  }
});

test('the number of waiting messages is limited, for one receiver and for all of them', async t => {
  const { rooms, join, held } = await relay(t, { ...ROOMY, socketBytes: 10 * MB, totalBytes: 25 * MB });
  const clients = [await join(), await join(), await join(), await join()];
  for (const { socket } of clients) socket.pause();
  let most = 0;
  for (let n = 0; held(clients[0]); n++) { rooms.queue(clients[0].server, '{}'); most = n; }
  assert.ok(most > 5000 && most < 11_000, `${most}`);
  for (let n = 0; n < 9000; n++) for (const { server } of clients.slice(1)) {
    rooms.queue(server, '{}');
    assert.ok(rooms.unsentTotal <= 25 * MB);
  }
  assert.equal(clients.filter(held).length, 2);
});

test('messages keep their order and boundaries when large and small ones share the queue', async t => {
  const { rooms, join } = await relay(t);
  const client = await join();
  client.received = [];
  const sent = Array.from({ length: 60 }, (_, n) => ({ n, text: 'a\u{1F512}\u010d'.repeat([1, 40_000, 300, 17_000][n % 4]) }));
  for (const message of sent) rooms.queue(client.server, JSON.stringify(message));
  await until(() => client.received.length === sent.length);
  assert.deepEqual(client.received, sent);
});

test('a receiver that takes nothing is dropped after a while whatever the length of its queue, a slow one is not', async t => {
  const { rooms, join, queued, held } = await relay(t, { stalledMs: 250, quietMs: 1000 });
  const [silent, slow, idle] = [await join(), await join(), await join()];
  silent.socket.pause();
  throttle(slow, 3000);
  const text = JSON.stringify({ text: 'A'.repeat(640_000) });
  for (let n = 0; n < 12; n++) for (const { server } of [silent, slow]) rooms.queue(server, text);
  assert.ok(queued(silent) < 16 * 1024 * 1024);
  const chatter = setInterval(() => silent.ws.send('{}'), 100);
  t.after(() => clearInterval(chatter));
  await pause(500);
  assert.ok(held(silent));
  await until(() => !held(silent), 2000);
  await until(() => slow.received.filter(m => m.text).length === 12);
  await pause(1200);
  assert.ok(held(slow) && held(idle));
});

for (const [kind, trickle, apart] of [['do not read', 0], ['read very slowly', 100], ['sit in rooms of their own', 100, true]] as const) {
  test(`members who read a burst stay while receivers that ${kind} fill the total`, async t => {
    const { rooms, join, queued, held } = await relay(t, { totalBytes: 60 * MB });
    const skip = skipTime(t);
    const hoarders: Client[] = [];
    for (let n = 0; n < 16; n++) hoarders.push(await join(apart ? n.toString(16).repeat(63) + 'e' : 'e'.repeat(64)));
    for (const client of hoarders) {
      if (trickle) throttle(client, trickle, 200);
      else client.socket.pause();
    }
    const members: Client[] = [];
    for (let n = 0; n < 12; n++) members.push(await join());
    for (const client of members) throttle(client, 6250);
    // The first rounds also fill the system's socket buffers, which hold megabytes on Linux.
    for (const settle of [500, 1500, 0]) {
      for (let n = 0; rooms.unsentTotal < 55 * MB; n++) rooms.queue(hoarders[n % 16].server, JSON.stringify({ n, text: 'A'.repeat(700_000) }));
      await pause(settle);
    }
    if (apart) skip(60_000);
    assert.ok(hoarders.every(held));
    let most = 0;
    let longest = 0;
    const watch = setInterval(() => {
      most = Math.max(most, rooms.unsentTotal);
      longest = Math.max(longest, ...members.map(queued));
    }, 1);
    t.after(() => clearInterval(watch));
    members.forEach(({ ws }, i) => {
      for (let n = 0; n < 3; n++) ws.send(JSON.stringify({ type: 'envelope', kind: 'doc-part', id: `${i}:${n}`, payload: 'A'.repeat(640_000) }));
    });
    const parts = (client: Client) => client.received.filter(m => m.type === 'envelope').length;
    await until(() => members.every(client => client.code !== null || parts(client) === 33), 30_000);
    assert.deepEqual(members.map(parts), members.map(() => 33));
    assert.ok(longest > Math.max(...hoarders.map(queued)));
    assert.ok(hoarders.some(client => !held(client)));
    assert.ok(most <= 60 * MB, `${most}`);
  });
}

for (const [when, lead] of [['newer', 0], ['older', 15_000]] as const) {
  test(`members who read slowly stay next to receivers that read faster but hold far more, their own backlog ${when}`, async t => {
    const { rooms, join, queued, held } = await relay(t, { totalBytes: 100 * MB });
    const skip = skipTime(t);
    const members: Client[] = [];
    for (let n = 0; n < 4; n++) members.push(await join());
    const hoarders: Client[] = [];
    for (let n = 0; n < 4; n++) hoarders.push(await join('e'.repeat(64)));
    const slow = members.map(client => throttle(client, 150));
    for (const client of hoarders) throttle(client, 600);
    let n = 0;
    const hoard = () => rooms.queue(hoarders.filter(held)[n++ % hoarders.filter(held).length].server, JSON.stringify({ n, text: 'A'.repeat(700_000) }));
    const send = async () => {
      members.forEach(({ ws }, i) => {
        for (let part = 0; part < 4; part++) ws.send(JSON.stringify({ type: 'envelope', kind: 'doc-part', id: `${i}:${part}`, payload: 'A'.repeat(640_000) }));
      });
      await until(() => members.every(client => queued(client) > MB));
    };
    if (lead) { await send(); skip(lead); }
    while (rooms.unsentTotal < 85 * MB) hoard();
    skip(12_000);
    if (!lead) await send();
    await pause(1500);
    assert.ok([...members, ...hoarders].every(held));
    assert.ok(Math.min(...hoarders.map(queued)) > 2 * Math.max(...members.map(queued)));
    while (hoarders.filter(held).length > 2) {
      hoard();
      assert.ok(rooms.unsentTotal <= 100 * MB);
      assert.ok(members.every(held));
      await pause(10);
    }
    for (const release of slow) release();
    const parts = (client: Client) => client.received.filter(m => m.type === 'envelope').length;
    await until(() => members.every(client => client.code !== null || parts(client) === 12), 30_000);
    assert.deepEqual(members.map(parts), [12, 12, 12, 12]);
  });
}

const oneAddress = ['192.0.2.1'];
const twelveAddresses = Array.from({ length: 12 }, (_, n) => `192.0.2.${n + 1}`);
const manyRooms = { place: 'a client that spreads younger queues over many rooms', roomOf: (n: number) => n, addressOf: () => 1 };
const sharedRoom = { place: 'younger queues in one shared room, two for each address', roomOf: () => 0, addressOf: (n: number) => 1 + (n >> 1) };
for (const [who, receivers, addresses, { place, roomOf, addressOf }] of [
  ['a slow member stays', 1, oneAddress, manyRooms],
  ['members who share an address stay', 12, oneAddress, manyRooms],
  ['members with an address each stay', 12, twelveAddresses, manyRooms],
  ['a slow member stays', 1, oneAddress, sharedRoom],
  ['members who share an address stay', 12, oneAddress, sharedRoom],
  ['members with an address each stay', 12, twelveAddresses, sharedRoom],
] as const) {
  test(`${who} next to ${place}`, async t => {
    const { rooms, join, queued, held } = await relay(t, { ...ROOMY, totalBytes: 60 * MB });
    const members: Client[] = [];
    for (let n = 0; n < receivers; n++) members.push(await join(token, addresses[n % addresses.length]));
    const hoarders: Client[] = [];
    for (let n = 0; n < 16; n++) hoarders.push(await join(roomOf(n).toString(16).repeat(63) + 'e', `198.51.100.${addressOf(n)}`));
    const release = members.map(hold);
    hoarders.forEach(hold);
    let now = clock();
    t.mock.method(performance, 'now', () => now);

    for (let n = 0; n < 8; n++) {
      const text = JSON.stringify({ n, text: 'A'.repeat(640_000) });
      for (const { server } of members) rooms.queue(server, text);
    }
    now += 5000;
    let n = 0;
    const hoard = () => {
      now += 100;
      rooms.queue(hoarders[n % 16].server, JSON.stringify({ n: n++, text: 'A'.repeat(700_000) }));
    };
    while (rooms.unsentTotal < 59 * MB) hoard();
    assert.ok(Math.min(...members.map(queued)) > Math.max(...hoarders.map(queued)));

    while (hoarders.filter(held).length > 8) {
      hoard();
      assert.ok(rooms.unsentTotal <= 60 * MB);
      assert.ok(members.every(held));
    }
    t.mock.restoreAll();
    for (const go of release) go();
    const parts = (client: Client) => client.received.filter(m => m.text).length;
    await until(() => members.every(client => client.code !== null || parts(client) === 8), 30_000);
    assert.deepEqual(members.map(parts), members.map(() => 8));
  });
}

test('within one client the heaviest room pays, and in it the heaviest connection', async t => {
  const { rooms, join, held } = await relay(t, { ...ROOMY, totalBytes: 20 * MB });
  const [light, heavy, single] = [await join('e'.repeat(64)), await join('e'.repeat(64)), await join()];
  for (const client of [light, heavy, single]) hold(client);
  let now = clock();
  t.mock.method(performance, 'now', () => now);
  const text = (n: number) => JSON.stringify({ n, text: 'A'.repeat(MB) });
  for (let n = 0; n < 4; n++) rooms.queue(light.server, text(n));
  for (let n = 4; n < 10; n++) rooms.queue(heavy.server, text(n));
  for (let n = 10; n < 18; n++) rooms.queue(single.server, text(n));
  now += 1000;
  for (let n = 18; held(heavy); n++) rooms.queue(single.server, text(n));
  assert.deepEqual([light, heavy, single].map(held), [true, false, true]);
});
