import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ChatRoom from '../party/chat';
import WhiteboardRoom from '../party/whiteboard';
import { AUTH_TIMEOUT_MS, MAX_JOINED, MAX_PENDING, MAX_PENDING_PER_CLIENT, type RoomConnection, type RoomHost, type RoomStorage } from '../party/access';
import { ReplayWindow, accessChannel } from '../src/lib/roomAccess';
import { FileBlobStore } from '../src/adapters/node/blobs';

const TOKEN = 'a'.repeat(64);
const START = 1_700_000_000_000;

class Conn implements RoomConnection {
  state: unknown = null;
  closed: { code?: number; reason?: string } | null = null;
  sent: string[] = [];
  constructor(readonly id: string) {}
  setState(state: unknown) { this.state = state; }
  send(message: string) { this.sent.push(message); }
  close(code?: number, reason?: string) { this.closed ??= { code, reason }; }
}

async function harness(make: (host: RoomHost) => ChatRoom | WhiteboardRoom, env: Record<string, unknown> = {}) {
  const conns: Conn[] = [];
  const store = new Map<string, unknown>();
  const storage = {
    get: async (key: string) => store.get(key),
    put: async (key: string | Record<string, unknown>, value?: unknown) => { if (typeof key === 'string') store.set(key, value); },
    setAlarm: async () => {},
    deleteAll: async () => store.clear(),
  } as unknown as RoomStorage;
  const host: RoomHost = {
    name: await accessChannel(TOKEN),
    env,
    storage,
    getConnections: () => conns.filter(c => !c.closed),
  };
  let room = make(host);
  await (room as { onStart?(): unknown }).onStart?.();
  let n = 0;
  const connect = (client?: string) => {
    const conn = new Conn(`c${n++}`);
    conns.push(conn);
    room.onConnect(conn, client);
    return conn;
  };
  const join = async (conn: Conn) => {
    await room.onMessage(JSON.stringify({ type: 'join', token: TOKEN, config: { mode: 'live', authMode: 'password', createdAt: 1, v: 3 } }), conn);
  };
  const rebuild = async () => {
    room = make(host);
    await (room as { onStart?(): unknown }).onStart?.();
    return room;
  };
  return { room, conns, connect, join, rebuild };
}

for (const [label, make] of [
  ['chat', (host: RoomHost) => new ChatRoom(host)],
  ['whiteboard', (host: RoomHost) => new WhiteboardRoom(host)],
] as const) {
  test(`${label}: anonymous sockets cannot lock joined members out`, async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const h = await harness(make);
      const pending = Array.from({ length: MAX_PENDING + 10 }, () => h.connect());
      const refused = pending.filter(c => c.closed);
      assert.equal(refused.length, 10);
      assert.ok(refused.every(c => c.closed?.code === 4008));
      for (const c of pending) c.close(1000);
      const members: Conn[] = [];
      for (let i = 0; i < MAX_JOINED - 1; i++) {
        const c = h.connect();
        await h.join(c);
        assert.equal(c.closed, null);
        members.push(c);
      }
      const extra = h.connect();
      const last = h.connect();
      await h.join(last);
      members.push(last);
      assert.equal(extra.closed, null);
      assert.equal(h.connect().closed?.code, 4008);
      await h.join(extra);
      assert.deepEqual(extra.closed, { code: 4008, reason: 'ROOM_FULL' });
      assert.ok(members.every(c => !c.closed));
    } finally {
      mock.timers.reset();
    }
  });

  test(`${label}: a full waiting pool closes its oldest socket so a newcomer can still join`, async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const h = await harness(make);
      const squatters = Array.from({ length: MAX_PENDING }, (_, i) => h.connect(`10.0.0.${i % 8}`));
      const guest = h.connect('192.0.2.1');
      assert.equal(guest.closed, null);
      assert.deepEqual(squatters[0].closed, { code: 4008, reason: 'BUSY' });
      assert.ok(squatters.slice(1).every(c => !c.closed));
      await h.join(guest);
      assert.equal(guest.closed, null);
    } finally {
      mock.timers.reset();
    }
  });

  test(`${label}: one address holds only a few waiting sockets`, async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const h = await harness(make);
      const held = Array.from({ length: MAX_PENDING_PER_CLIENT }, () => h.connect('198.51.100.7'));
      const extra = h.connect('198.51.100.7');
      assert.deepEqual(extra.closed, { code: 4008, reason: 'BUSY' });
      assert.ok(held.every(c => !c.closed));
      assert.equal(h.connect('203.0.113.9').closed, null);
    } finally {
      mock.timers.reset();
    }
  });

  test(`${label}: sockets that never join are closed after the auth timeout`, async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const h = await harness(make);
      const idle = h.connect();
      const member = h.connect();
      await h.join(member);
      mock.timers.tick(AUTH_TIMEOUT_MS);
      assert.deepEqual(idle.closed, { code: 4003, reason: 'AUTH_TIMEOUT' });
      assert.equal(member.closed, null);
    } finally {
      mock.timers.reset();
    }
  });

  // Resetting the mocked timers drops every pending callback, as evicting a Durable Object does.
  const evict = (elapsed: number) => {
    mock.timers.reset();
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START + elapsed });
  };

  const asleep = async (run: (h: Awaited<ReturnType<typeof harness>>) => Promise<void>) => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START });
    try {
      await run(await harness(make));
    } finally {
      mock.timers.reset();
    }
  };

  test(`${label}: a rebuilt room gives pending sockets only their remaining auth time`, () => asleep(async h => {
    const idle = h.connect();
    const member = h.connect();
    await h.join(member);
    evict(2000);
    await h.rebuild();
    mock.timers.tick(AUTH_TIMEOUT_MS - 2001);
    assert.equal(idle.closed, null);
    mock.timers.tick(1);
    assert.deepEqual(idle.closed, { code: 4003, reason: 'AUTH_TIMEOUT' });
    assert.equal(member.closed, null);
  }));

  test(`${label}: sockets that became overdue while evicted are closed on wake-up`, () => asleep(async h => {
    const idle = h.connect();
    const member = h.connect();
    await h.join(member);
    evict(AUTH_TIMEOUT_MS);
    await h.rebuild();
    assert.deepEqual(idle.closed, { code: 4003, reason: 'AUTH_TIMEOUT' });
    assert.equal(member.closed, null);
  }));

  test(`${label}: an overdue socket is closed even when its state can no longer be stored`, () => asleep(async h => {
    const unwritable = (conn: Conn) => { conn.setState = () => { throw new Error('attachment too large'); }; };
    const idle = h.connect();
    unwritable(idle);
    mock.timers.tick(AUTH_TIMEOUT_MS);
    assert.deepEqual(idle.closed, { code: 4003, reason: 'AUTH_TIMEOUT' });
    const overdue = [h.connect(), h.connect()];
    overdue.forEach(unwritable);
    evict(2 * AUTH_TIMEOUT_MS);
    await h.rebuild();
    assert.ok(overdue.every(c => c.closed?.reason === 'AUTH_TIMEOUT'));
  }));

  test(`${label}: an overdue socket cannot join even without a timer`, () => asleep(async h => {
    const late = h.connect();
    evict(AUTH_TIMEOUT_MS);
    await h.join(late);
    assert.deepEqual(late.closed, { code: 4003, reason: 'AUTH_TIMEOUT' });
    assert.notEqual((late.state as { joined?: boolean }).joined, true);
    assert.equal(late.sent.some(m => /"type":"(room-config|presence)"/.test(m)), false);
  }));

  test(`${label}: lost timers cannot keep the pending slots occupied`, () => asleep(async h => {
    const idle = Array.from({ length: MAX_PENDING }, () => h.connect());
    evict(AUTH_TIMEOUT_MS);
    const next = h.connect();
    assert.equal(next.closed, null);
    assert.ok(idle.every(c => c.closed?.reason === 'AUTH_TIMEOUT'));
  }));
}

test('chat: waiting sockets are not told which member left', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const h = await harness(host => new ChatRoom(host));
    const [a, b] = [h.connect(), h.connect()];
    await h.join(a);
    await h.join(b);
    const waiting = h.connect();
    b.close(1000);
    h.room.onClose(b);
    const last = (c: Conn) => JSON.parse(c.sent.filter(m => m.includes('"presence"')).at(-1)!);
    assert.equal(last(waiting).left, undefined);
    assert.equal(last(waiting).count, 1);
    assert.equal(typeof last(a).left, 'string');
  } finally {
    mock.timers.reset();
  }
});

test('chat: the cleanup alarm closes overdue pending sockets', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START });
  try {
    const h = await harness(host => new ChatRoom(host));
    const idle = h.connect();
    mock.timers.reset();
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START + AUTH_TIMEOUT_MS });
    await (h.room as ChatRoom).onAlarm();
    assert.deepEqual(idle.closed, { code: 4003, reason: 'AUTH_TIMEOUT' });
  } finally {
    mock.timers.reset();
  }
});

test('chat: concurrent wake-ups pass the push cooldown once', async () => {
  const h = await harness(host => new ChatRoom(host), {
    VAPID_PUBLIC_KEY: 'A'.repeat(87),
    VAPID_PRIVATE_KEY: 'A'.repeat(43),
  });
  const room = h.room as unknown as { wakeSleepers(): Promise<void>; pushTargets(): Promise<unknown[]> };
  let started = 0;
  const gate = Promise.withResolvers<void>();
  room.pushTargets = async () => { started++; await gate.promise; return []; };
  const calls = [room.wakeSleepers(), room.wakeSleepers(), room.wakeSleepers()];
  gate.resolve();
  await Promise.all(calls);
  assert.equal(started, 1);
});

test('blob store: startup removes partial uploads but keeps finished ones', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'blobs-'));
  try {
    const id = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
    mkdirSync(path.join(dir, '.tmp'), { recursive: true });
    writeFileSync(path.join(dir, '.tmp', `${id}.partial`), 'x');
    writeFileSync(path.join(dir, id), 'done');
    await new FileBlobStore(dir).init();
    assert.equal(existsSync(path.join(dir, '.tmp', `${id}.partial`)), false);
    assert.equal(existsSync(path.join(dir, id)), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a flood of data envelopes cannot evict a live control id', () => {
  const replay = new ReplayWindow(50_000);
  const now = 1_000_000;
  assert.equal(replay.acceptControl('presence', now + 60_000, now), true);
  assert.equal(replay.accept('first-envelope'), true);
  for (let i = 0; i < 50_000; i++) replay.accept(`data-${i}`);
  assert.equal(replay.accept('first-envelope'), true);
  for (let i = 0; i < 60_000; i++) replay.acceptControl(`cursor-${i}`, now + 60_000, now + 10_000);
  assert.equal(replay.acceptControl('presence', now + 60_000, now + 30_000), false);
  assert.equal(replay.acceptControl('presence', now + 60_000, now + 60_000), false);
});

test('control ids are forgotten only once their message is too old to be accepted', () => {
  const replay = new ReplayWindow(4);
  const live = (replay as unknown as { live: Map<string, number> }).live;
  assert.equal(replay.acceptControl('short', 1_000, 0), true);
  assert.equal(replay.acceptControl('long', 90_000, 0), true);
  assert.equal(replay.acceptControl('short', 1_000, 1_001), false);
  assert.equal(replay.acceptControl('next', 90_000, 20_000), true);
  assert.deepEqual([...live.keys()], ['long', 'next']);
  assert.equal(replay.acceptControl('long', 90_000, 20_000), false);
  assert.equal(replay.acceptControl('stale', 100, 20_000), false);
  assert.equal(replay.acceptControl('broken', Number.NaN, 20_000), false);
  assert.equal(replay.accept('seen'), true);
  assert.equal(replay.acceptControl('seen', 90_000, 20_000), false);
});
