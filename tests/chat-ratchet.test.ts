import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { ForwardSecrecySession, MAX_SYNC_ITEMS, ORIGIN_WINDOW_MS, ROTATE_AFTER_MESSAGES, type FsGrantPayload, type FsMember } from '../src/lib/chatRatchet';
import {
  ANSWER_LIMITS, AnswerQueue, BurnedIds, CLOCK_SKEW_MS, ConnectionClients, JoinChallenge, LIVE_SYNC_BATCH_BYTES, LIVE_SYNC_ITEM_BYTES, LIVE_SYNC_MAX_BYTES, LIVE_SYNC_MAX_ITEMS,
  LIVE_SYNC_MIN_GAP_MS, LIVE_SYNC_RETURN_GAP_MS, LiveSyncInbox, LiveSyncScheduler, RELAY_BUDGET, RelayBudget, SYNC_EXPECT_MS, planSyncBatches,
  screenSyncItems, stampPayload, syncPauseMs,
} from '../src/lib/chatProtocol';
import { encryptMessage } from '../src/lib/chatCrypto';
import { padPayload } from '../src/lib/padding';
import { generateSigningIdentity, ownedId, signPayload } from '../src/lib/roomSignature';
import { RoomAccess } from '../party/access';

const hex = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
const pk = (name: string) => name.padEnd(43, 'x');

async function session(name: string, secret: Uint8Array, now: () => number, grantsReady?: () => void) {
  const grants: FsGrantPayload[] = [];
  const clientId = hex();
  const self = await ForwardSecrecySession.create({
    channel: 'room',
    self: { pk: pk(name), clientId },
    secret: secret.slice(),
    send: async (payload) => { grants.push(payload); },
    grantsReady,
    now,
  });
  const member: FsMember = { clientId, pk: pk(name), pub: self.publicKey, kem: self.kemPublicKey };
  return { self, member, grants };
}

test('a returning signing key under a new client id never reads what was sent while it was away', async () => {
  let now = Date.now();
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const alice = await session('alice', secret, () => now);
  const bob = await session('bob', secret, () => now);
  await alice.self.memberJoined(bob.member);
  await alice.self.seal('hello');
  now += ORIGIN_WINDOW_MS + 1;
  await alice.self.memberLeft(bob.member.clientId);
  const missed = await alice.self.seal('while bob was away');

  const again = await session('bob', secret, () => now);
  await alice.self.memberSeen(again.member);
  const grant = alice.grants.at(-1)!;
  assert.deepEqual(grant.keys.map((key) => key.to), [again.member.clientId]);
  await again.self.acceptGrant(alice.member.pk, grant);
  assert.equal(await again.self.open(alice.member.pk, missed), null);
  assert.equal(await again.self.open(alice.member.pk, await alice.self.seal('after the return')), 'after the return');

  const carol = await session('carol', secret, () => now);
  await alice.self.memberSeen(carol.member);
  await carol.self.acceptGrant(alice.member.pk, alice.grants.at(-1)!);
  assert.equal(await carol.self.open(alice.member.pk, missed), null, 'a member first seen after the first moments is a newcomer');
  for (const peer of [alice, bob, again, carol]) peer.self.destroy();
});

test('a join challenge confirms the password for the session and only the latest one counts', () => {
  const challenge = new JoinChallenge();
  assert.equal(challenge.matches(''), false);
  const value = challenge.issue();
  assert.equal(challenge.matches(value), true);
  assert.equal(challenge.matches('other'), false);
  const next = challenge.issue();
  assert.equal(challenge.matches(value), false);
  assert.equal(challenge.matches(next), true);
});

test('one relay connection speaks for one client id, and an id may move to a new connection', () => {
  const connections = new ConnectionClients(3);
  assert.equal(connections.bind('t1', 'a'), true);
  assert.equal(connections.allows('t1', 'b'), false);
  assert.equal(connections.bind('t1', 'b'), false);
  assert.equal(connections.bind('t2', 'a'), true);
  assert.equal(connections.depart('t1'), undefined, 'the old connection closing is not a departure');
  assert.equal(connections.depart('t2'), 'a');
  assert.equal(connections.depart('t2'), undefined);

  for (const [tag, id] of [['t3', 'c'], ['t4', 'd'], ['t5', 'e'], ['t6', 'f']]) assert.equal(connections.bind(tag, id), true);
  assert.equal(connections.depart('t3'), undefined, 'the oldest binding is dropped at capacity');
  connections.clear();
  assert.equal(connections.allows('t4', 'z'), true);
});

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('history is sent once per signing key however often it announces itself', async () => {
  let now = 10_000_000;
  const sent: string[] = [];
  const scheduler = new LiveSyncScheduler(async (member) => { sent.push(member.clientId); }, () => now);
  const member = (clientId: string): FsMember => ({ clientId, pk: pk('bob'), pub: 'p', kem: 'k' });

  scheduler.request(member('one'));
  await settle();
  for (let i = 0; i < 50; i++) scheduler.request(member(`other-${i}`));
  scheduler.request(member('one'));
  await settle();
  assert.deepEqual(sent, ['one']);

  now += LIVE_SYNC_MIN_GAP_MS;
  assert.equal(scheduler.request(member('one')), false, 'the same id gets nothing new without leaving');
  assert.equal(scheduler.request(member('two')), true);
  await settle();

  scheduler.left(pk('bob'), 'two');
  assert.equal(scheduler.request(member('two')), false, 'a return waits a moment');
  now += LIVE_SYNC_RETURN_GAP_MS;
  assert.equal(scheduler.request(member('two')), true);
  await settle();

  now += LIVE_SYNC_RETURN_GAP_MS;
  scheduler.rejoined();
  assert.equal(scheduler.request(member('two')), true);
  await settle();
  assert.deepEqual(sent, ['one', 'two', 'two', 'two']);
});

test('a second connection under the same key does not let a client that stayed ask for history again', async () => {
  let now = 10_000_000;
  const sent: string[] = [];
  const scheduler = new LiveSyncScheduler(async (member) => { sent.push(member.clientId); }, () => now);
  const member = (clientId: string): FsMember => ({ clientId, pk: pk('bob'), pub: 'p', kem: 'k' });
  scheduler.request(member('stays'));
  await settle();
  for (now += LIVE_SYNC_RETURN_GAP_MS; now < 10_000_000 + LIVE_SYNC_MIN_GAP_MS; now += LIVE_SYNC_RETURN_GAP_MS) {
    assert.equal(scheduler.request(member('cycles')), false);
    scheduler.left(pk('bob'), 'cycles');
    assert.equal(scheduler.request(member('stays')), false);
  }
  assert.equal(scheduler.request(member('cycles')), true);
  await settle();
  scheduler.left(pk('bob'), 'cycles');
  now += LIVE_SYNC_MIN_GAP_MS;
  assert.equal(scheduler.request(member('stays')), false, 'the other one leaving does not count for it');
  assert.deepEqual(sent, ['stays', 'cycles']);
  scheduler.left(pk('bob'), 'stays');
  assert.equal(scheduler.request(member('reloaded')), true, 'a reload brings a new id');
});

test('history goes to one member at a time, and a member who leaves while queued gets none', async () => {
  const sent: string[] = [];
  let release = () => {};
  const scheduler = new LiveSyncScheduler(async (member) => {
    sent.push(member.clientId);
    await new Promise<void>((resolve) => { release = resolve; });
  });
  for (const name of ['a', 'b', 'c']) scheduler.request({ clientId: name, pk: pk(name), pub: 'p', kem: 'k' });
  await settle();
  assert.deepEqual(sent, ['a']);
  scheduler.left(pk('b'), 'b');
  release();
  await settle();
  assert.deepEqual(sent, ['a', 'c']);
  release();
});

test('history is taken only after a join exchange and within a budget', () => {
  let now = 5_000_000;
  const inbox = new LiveSyncInbox(() => now, { batches: 2, items: 10, chars: 100 }, { batches: 3, items: 15, chars: 150 });
  assert.equal(inbox.admit('a', 1), false, 'nothing was asked of this member');
  inbox.expect('a');
  assert.equal(inbox.admit('a', 101), false);
  assert.equal(inbox.admit('a', 40), true);
  assert.equal(inbox.take('a', 11), false);
  assert.equal(inbox.take('a', 10), true);
  assert.equal(inbox.admit('a', 40), true);
  assert.equal(inbox.admit('a', 1), false, 'batch limit');
  inbox.expect('a');
  assert.equal(inbox.admit('a', 1), false, 'asking again does not refill the budget');

  inbox.expect('b');
  assert.equal(inbox.admit('b', 80), false, 'the room as a whole has a limit too');
  assert.equal(inbox.admit('b', 10), true);
  assert.equal(inbox.admit('b', 1), false);

  now += 60_000;
  assert.equal(inbox.admit('b', 10), true);
  inbox.reject('b');
  assert.equal(inbox.admit('b', 1), false);
  now += SYNC_EXPECT_MS;
  assert.equal(inbox.admit('a', 1), false, 'the window closes');
});

test('history batches stay within the item and size limits and keep the newest', () => {
  assert.ok(LIVE_SYNC_MAX_ITEMS >= MAX_SYNC_ITEMS);
  const many = Array.from({ length: LIVE_SYNC_MAX_ITEMS + 50 }, (_, i) => String(i));
  const batches = planSyncBatches(many);
  assert.ok(batches.every((batch) => batch.length <= MAX_SYNC_ITEMS));
  assert.deepEqual(batches.flat(), many.slice(50));

  const encoded = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
  for (const fill of ['.', '\u6f22', '"']) {
    const large = Array.from({ length: 60 }, (_, i) => `${i}`.padEnd(90_000, fill));
    const sized = planSyncBatches([...large, fill.repeat(LIVE_SYNC_ITEM_BYTES + 1)]);
    assert.ok(encoded(sized.flat()) <= LIVE_SYNC_MAX_BYTES + 1);
    assert.ok(sized.every((batch) => encoded(batch) <= LIVE_SYNC_BATCH_BYTES + 1));
    assert.equal(sized.flat().at(-1), large.at(-1));
  }
});

test('a history of any script crosses the relay in frames it takes and at a pace it allows', async () => {
  const bob = await session('bob', new Uint8Array(32), Date.now);
  const alice = await session('alice', new Uint8Array(32), Date.now);
  const identity = await generateSigningIdentity();
  const roomKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  try {
    for (const [text, length, count] of [['\u6f22', 90_000, 20], ['\u6f22', 127_200, 9], ['\u6f22', 40_000, 40], ['a', 290_000, 16], ['a', 10, 700]] as const) {
      const closed: string[] = [];
      const conn: any = { id: 'c', state: { joined: true }, setState(state: unknown) { this.state = state; }, send() {}, close: (_code: number, reason: string) => closed.push(reason) };
      const access = new RoomAccess({ getConnections: () => [conn] } as any);
      const items = Array.from({ length: count }, (_, i) => JSON.stringify({ type: 'chat-message', id: i, text: text.repeat(length), _sig: 's'.repeat(5000) }));
      const batches = planSyncBatches(items);
      assert.ok(batches.length >= 9 && batches.length <= 32);
      for (const batch of batches) {
        const sync = await alice.self.sealSync(bob.member, batch);
        const payload = await encryptMessage(roomKey, await signPayload(identity, padPayload(stampPayload(JSON.stringify(sync), 'room'))));
        assert.ok(payload.length <= 720_000);
        const frame = JSON.stringify({ type: 'message', payload, id: 'x'.repeat(16) });
        assert.equal(access.allow(conn, frame), true);
        mock.timers.tick(syncPauseMs(frame.length));
      }
      assert.deepEqual(closed, []);
    }
  } finally {
    mock.timers.reset();
  }
  for (const peer of [alice, bob]) peer.self.destroy();
});

test('a member who paces its frames is never closed by the relay, whatever they weigh', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  try {
    for (const chars of [9_000, 700_000]) {
      const closed: string[] = [];
      const conn: any = { id: 'c', state: { joined: true }, setState() {}, send() {}, close: (_code: number, reason: string) => closed.push(reason) };
      const access = new RoomAccess({ getConnections: () => [conn] } as any);
      const budget = new RelayBudget(Date.now);
      const start = Date.now();
      for (let i = 0; i < 400; i++) {
        mock.timers.tick(budget.wait(chars));
        assert.equal(budget.wait(chars), 0);
        budget.note(chars);
        access.allow(conn, 'x'.repeat(chars));
        if (i === RELAY_BUDGET.frames - 1 && chars === 9_000) assert.equal(Date.now(), start, 'nothing waits below the limit');
      }
      assert.deepEqual(closed, []);
    }
  } finally {
    mock.timers.reset();
  }
});

test('answers stop first, so history, chain grants and rotated media keys still find room', () => {
  let now = 0;
  const budget = new RelayBudget(() => now);
  const fill = (lane: 'first' | 'keys' | 'own' | 'answer') => { let sent = 0; for (; budget.wait(9_000, lane) === 0; sent++) budget.note(9_000); return sent; };
  assert.equal(fill('answer'), 60);
  assert.equal(fill('own'), 10);
  assert.equal(fill('keys'), 10);
  assert.equal(fill('first'), 30);
  assert.ok(budget.wait(9_000, 'answer') > 0);
  now += 11_000;
  assert.equal(budget.wait(700_000, 'own'), 0);
  budget.noteKeys();
  assert.equal(budget.wait(9_000, 'keys'), 250, 'grants gather for a moment');
  fill('answer');
  assert.equal(budget.wait(9_000, 'keys'), 1_000, 'and are spread over the window while answers take up the rest');
  assert.equal(budget.wait(9_000, 'presence'), 0, 'which the presence they wait for does not');
  budget.notePresence();
  assert.equal(budget.wait(9_000, 'presence'), 250);
});

test('a chain replaced before anyone answered still opens for those who stayed, and for nobody who left or came', async () => {
  let now = Date.now();
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const alice = await session('alice', secret, () => now, () => {});
  const others = await Promise.all(['bob', 'carol', 'dave', 'erin', 'frank'].map((name) => session(name, secret, () => now)));
  const [bob, carol, dave, erin, frank] = others;
  const taken = () => {
    const grants: [string, string, number][] = [];
    for (let frame = alice.self.takeGrants(); frame; frame = alice.self.takeGrants()) for (const { to, n } of frame.keys) grants.push([frame.k, to, n]);
    return grants;
  };
  for (const { member } of [bob, carol, dave, frank]) await alice.self.memberSeen(member);
  await alice.self.seal('zero');
  taken();
  now += ORIGIN_WINDOW_MS + 1;
  await alice.self.memberLeft(carol.member.clientId);
  const first = (await alice.self.seal('one')).k;
  await alice.self.memberLeft(dave.member.clientId);
  const second = (await alice.self.seal('two')).k;
  await alice.self.memberLeft();
  await alice.self.memberLeft();
  const last = (await alice.self.seal('three')).k;

  for (const { member } of [carol, dave, { member: { ...dave.member, clientId: hex() } }]) {
    await alice.self.memberSeen(member);
    await alice.self.memberWants(member);
    assert.deepEqual(new Set(taken().map(([k, , n]) => `${k} ${n}`)), new Set([`${last} 1`]), 'whoever was away gets the chain as it stands');
  }
  await alice.self.memberJoined(erin.member);
  await alice.self.memberSeen(erin.member);
  assert.deepEqual(taken(), [[last, erin.member.clientId, 1]]);

  await alice.self.memberSeen(bob.member);
  await alice.self.memberSeen(bob.member);
  assert.deepEqual(taken(), [first, second, last].map((k) => [k, bob.member.clientId, 0]), 'each once, oldest first');
  now += ORIGIN_WINDOW_MS;
  await alice.self.memberSeen(frank.member);
  assert.deepEqual(taken(), [[last, frank.member.clientId, 1]], 'after a few seconds nothing opens it any more');

  await alice.self.memberLeft();
  await alice.self.seal('four');
  await alice.self.memberLeft();
  await alice.self.reconnected();
  await alice.self.memberSeen(bob.member);
  assert.deepEqual(taken(), []);
  for (const peer of [alice, ...others]) peer.self.destroy();
});

test('a grant for an older chain never comes after one for a newer chain', async () => {
  let now = Date.now();
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const alice = await session('alice', secret, () => now, () => {});
  const others = await Promise.all(['bob', 'carol'].map((name) => session(name, secret, () => now)));
  const [bob, carol] = others;
  for (const { member } of others) await alice.self.memberSeen(member);
  await alice.self.seal('zero');
  await alice.self.memberLeft();
  const first = (await alice.self.seal('one')).k;
  await alice.self.memberLeft();
  await alice.self.memberSeen(bob.member);
  assert.equal(alice.self.takeGrants()!.k, first);
  await alice.self.memberSeen(carol.member);
  assert.deepEqual([alice.self.takeGrants()!, alice.self.takeGrants()!].map(({ k, keys }) => [k, keys.length]), [[first, 1], [alice.self.chainKeyId, 2]]);

  await alice.self.memberLeft();
  await alice.self.memberSeen(bob.member);
  const direct = alice.grants.length;
  for (let i = 0; i <= ROTATE_AFTER_MESSAGES; i++) await alice.self.seal('more');
  assert.equal(alice.grants.length, direct, 'a new chain waits its turn too');
  assert.notEqual(alice.self.takeGrants()!.k, alice.self.chainKeyId);
  assert.equal(alice.self.takeGrants()!.k, alice.self.chainKeyId);
  for (const peer of [alice, ...others]) peer.self.destroy();
});

test('waiting grants are kept for as long as they open something, one frame for each chain', async () => {
  let now = Date.now();
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const alice = await session('alice', secret, () => now, () => {});
  const [bob, carol, dave] = await Promise.all(['bob', 'carol', 'dave'].map((name) => session(name, secret, () => now)));
  const everyone = [bob, carol, dave];
  const seen = async () => { for (const { member } of everyone) await alice.self.memberSeen(member); };
  await alice.self.seal('one');
  await seen();
  const first = alice.self.chainKeyId;
  now += ORIGIN_WINDOW_MS + 1;
  await alice.self.memberWants(bob.member);
  await alice.self.memberLeft();
  await seen();
  await alice.self.memberLeft();
  await seen();
  const unused = alice.self.chainKeyId;
  await alice.self.memberLeft(carol.member.clientId);
  await alice.self.memberSeen(bob.member);

  const grants = alice.self.takeGrants()!;
  assert.equal(grants.k, first);
  assert.deepEqual(grants.keys.map(({ to, n }) => [to, n]), [[bob.member.clientId, 0], [dave.member.clientId, 0]], 'asking again costs nobody the first message, and whoever left gets nothing');
  const last = alice.self.takeGrants()!;
  assert.notEqual(last.k, unused, 'a chain that was replaced before any message is skipped');
  assert.equal(last.k, alice.self.chainKeyId);
  assert.deepEqual([alice.self.takeGrants(), alice.self.grantsWaiting], [null, false]);
  assert.deepEqual(alice.grants, []);

  await alice.self.memberLeft();
  await alice.self.memberSeen(bob.member);
  await alice.self.seal('two');
  now += ORIGIN_WINDOW_MS + 1;
  await alice.self.memberJoined(bob.member);
  assert.deepEqual(alice.self.takeGrants()!.keys.map(({ n }) => n), [1], 'a member who joins again gets nothing from before');
  await alice.self.memberLeft();
  await alice.self.memberSeen(bob.member);
  await alice.self.reconnected();
  assert.equal(alice.self.grantsWaiting, false);
  for (const peer of [alice, ...everyone]) peer.self.destroy();
});

test('answers keep one place for each kind and recipient, and a flood of recipients stays bounded', () => {
  const answers = new AnswerQueue<number>();
  answers.put('join', 'alice', 1);
  answers.put('call key', 'bob', 2);
  answers.put('join', 'alice', 3);
  answers.put('call key', 'bob', 4, 'first');
  answers.put('call key', 'bob', 5);
  assert.equal(answers.take('first'), 5, 'a place moved ahead stays there');
  assert.equal(answers.take('first'), undefined);
  assert.equal(answers.take('answer'), 3);
  assert.equal(answers.waiting('answer'), false);
  answers.put('call key', 'bob', 6);
  answers.put('grant', 'bob', 7);
  answers.drop('bob', 'call ');
  assert.equal(answers.size, 1);
  answers.drop('bob');
  for (let i = 0; i < 1_000; i++) answers.put(`ice ${i}`, 'mallory', i);
  for (let i = 0; i < 1_000; i++) answers.put('join', `m${i}`, i);
  assert.equal(answers.size, ANSWER_LIMITS.total);
});

test('a member that changes its keys with every announcement is not answered every time', async () => {
  let now = Date.now();
  const secret = new Uint8Array(32);
  const alice = await session('alice', secret, () => now);
  const bob = await session('bob', secret, () => now);
  const others = await Promise.all([1, 2, 3].map(() => session('bob', secret, () => now)));
  await alice.self.memberSeen(bob.member);
  await alice.self.seal('hello');
  const before = alice.grants.length;
  for (const { member } of others) await alice.self.memberSeen({ ...member, clientId: bob.member.clientId });
  assert.equal(alice.grants.length, before + 1);
  now += 2_000;
  await alice.self.memberSeen({ ...others[1].member, clientId: bob.member.clientId });
  assert.equal(alice.grants.length, before + 2);
  for (const peer of [alice, bob, ...others]) peer.self.destroy();
});

test('burns give way by who passed them on, not by whose name they carry', () => {
  const burned = new BurnedIds(10);
  burned.add('alice-1', 'alice');
  burned.add('early', 'mallory');
  burned.add('early', 'bob');
  for (let i = 0; i < 100; i++) burned.add(`signer${i}-x`, 'mallory');
  assert.equal(burned.size, 10);
  assert.ok(burned.has('alice-1'));
  assert.ok(burned.has('early'), 'one member vouching is enough');
  assert.ok(!burned.has('signer0-x') && burned.has('signer99-x'));
  assert.equal(burned.add('early', 'bob'), false);

  const kept = burned.trim(['alice-1', 'early', 'signer98-x', 'signer99-x'], (id) => id, 3);
  assert.deepEqual(kept, ['alice-1', 'early', 'signer99-x']);

  const busy = new BurnedIds();
  const list: string[] = [];
  const burn = (name: string, count: number, held: boolean) => { for (let i = 0; i < count; i++) { busy.add(`${name}-${i}`, name, held); list.push(`${name}-${i}`); } };
  const left = (name: string, max = 100) => busy.trim(list, (id) => id, max).filter((id) => id.startsWith(`${name}-`));
  burn('alice', 101, true);
  burn('bob', 100, true);
  assert.equal(left('alice').length, 50, 'the heavier source is cut down, not out');
  assert.equal(left('alice').at(-1), 'alice-100');
  assert.equal(left('bob').length, 50);
  burn('made-up', 400, false);
  assert.equal(left('made-up').length, 50, 'ids never seen here keep to their half');
  assert.equal(left('alice').length, 25);

  const crowd = new BurnedIds(10);
  for (const name of ['m1', 'm2', 'm3', 'm4', 'm5']) crowd.add('id', name);
  assert.equal(crowd.sourcesOf('id').length, 4);
});

test('a history batch is checked as a whole, in chunks, and refused when it is mostly junk', async () => {
  const identity = await generateSigningIdentity();
  const item = (value: Record<string, unknown>) => signPayload(identity, stampPayload(JSON.stringify(value), 'room'));
  const good = await Promise.all(Array.from({ length: 60 }, (_, i) => item({ type: 'chat-message', id: `m${i}`, text: 'hi' })));
  const forged = JSON.stringify({ ...JSON.parse(good[0]), text: 'changed', id: 'forged' });
  const timed = await item({ type: 'chat-message', id: 'timed', text: 'x', ttl: 30 });
  const foreignBurn = await item({ type: 'message-burn', id: 'burn', target: 'm1' });
  const burn = await item({ type: 'message-burn', id: 'own-burn', target: ownedId(identity.publicKey, '0123456789abcdef') });

  const ahead = await Promise.all(Array.from({ length: 10 }, (_, i) => signPayload(identity, JSON.stringify({ type: 'chat-message', id: `a${i}`, text: 'x', _room: 'room', _id: `a${i}`, _sentAt: Date.now() + CLOCK_SKEW_MS + 20_000 }))));
  assert.equal((await screenSyncItems([...ahead, good[0]], 'room', () => false, async () => {}))!.length, 1, 'a clock that runs ahead is not held against the one passing it on');

  let pauses = 0;
  const accepted = await screenSyncItems([burn, ...good, forged, timed, foreignBurn], 'room', (value) => value.id === 'm0', async () => { pauses++; });
  assert.equal(accepted!.length, 60);
  assert.deepEqual(accepted!.filter((entry) => entry.value.type === 'message-burn').map((entry) => entry.signed), [burn]);
  assert.ok(accepted!.every((entry) => entry.signer === identity.publicKey));
  assert.ok(pauses >= 2);

  assert.equal(await screenSyncItems([...good, forged, forged, 'junk', '{}'], 'room', () => false, async () => {}), null);
  let verified = 0;
  assert.equal(await screenSyncItems([...Array(500).fill('junk'), ...good], 'room', () => { verified++; return false; }, async () => {}), null);
  assert.equal(verified, 0, 'a batch that is already refused is not read further');
});
