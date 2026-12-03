import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ForwardSecrecySession, MAX_SYNC_ITEMS, ORIGIN_WINDOW_MS, type FsGrantPayload, type FsMember } from '../src/lib/chatRatchet';
import {
  CONTINUITY_WINDOW_MS, ConnectionClients, JoinChallenge, LIVE_SYNC_BATCH_CHARS, LIVE_SYNC_MAX_CHARS, LIVE_SYNC_MAX_ITEMS,
  LIVE_SYNC_MIN_GAP_MS, LIVE_SYNC_RETURN_GAP_MS, LiveSyncInbox, LiveSyncScheduler, SYNC_EXPECT_MS, planSyncBatches,
  screenSyncItems, stampPayload,
} from '../src/lib/chatProtocol';
import { generateSigningIdentity, signPayload } from '../src/lib/roomSignature';

const hex = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
const pk = (name: string) => name.padEnd(43, 'x');

async function session(name: string, secret: Uint8Array, now: () => number) {
  const grants: FsGrantPayload[] = [];
  const clientId = hex();
  const self = await ForwardSecrecySession.create({
    channel: 'room',
    self: { pk: pk(name), clientId },
    secret: secret.slice(),
    send: async (payload) => { grants.push(payload); },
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
  await alice.self.memberSeen(again.member, true);
  const grant = alice.grants.at(-1)!;
  assert.deepEqual(grant.keys.map((key) => key.to), [again.member.clientId]);
  await again.self.acceptGrant(alice.member.pk, grant);
  assert.equal(await again.self.open(alice.member.pk, missed), null);
  assert.equal(await again.self.open(alice.member.pk, await alice.self.seal('after the return')), 'after the return');

  const carol = await session('carol', secret, () => now);
  await alice.self.memberSeen(carol.member, true);
  await carol.self.acceptGrant(alice.member.pk, alice.grants.at(-1)!);
  assert.equal(await carol.self.open(alice.member.pk, missed), 'while bob was away', 'a member never seen to leave keeps the old rule');
  for (const peer of [alice, bob, again, carol]) peer.self.destroy();
});

test('a join challenge confirms the password for the session but proves continuity only briefly', () => {
  let now = 1_000_000;
  const challenge = new JoinChallenge(() => now);
  assert.equal(challenge.matches(''), false);
  const value = challenge.issue();
  assert.equal(challenge.matches(value), true);
  assert.equal(challenge.provesPresence(value), true);
  assert.equal(challenge.provesPresence('other'), false);

  challenge.memberLeft();
  assert.equal(challenge.provesPresence(value), false, 'a member who left may be the one echoing it');
  assert.equal(challenge.matches(value), true);

  const next = challenge.issue();
  assert.equal(challenge.matches(value), false);
  now += CONTINUITY_WINDOW_MS;
  assert.equal(challenge.provesPresence(next), false);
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

  const large = Array.from({ length: 12 }, (_, i) => `${i}`.padEnd(200_000, '.'));
  const sized = planSyncBatches([...large, 'x'.repeat(LIVE_SYNC_BATCH_CHARS + 1)]);
  const chars = sized.flat().reduce((sum, item) => sum + item.length, 0);
  assert.ok(chars <= LIVE_SYNC_MAX_CHARS);
  assert.ok(sized.every((batch) => batch.reduce((sum, item) => sum + item.length, 0) <= LIVE_SYNC_BATCH_CHARS));
  assert.equal(sized.flat().at(-1), large.at(-1));
});

test('a history batch is checked as a whole, in chunks, and refused when it is mostly junk', async () => {
  const identity = await generateSigningIdentity();
  const item = (value: Record<string, unknown>) => signPayload(identity, stampPayload(JSON.stringify(value), 'room'));
  const good = await Promise.all(Array.from({ length: 60 }, (_, i) => item({ type: 'chat-message', id: `m${i}`, text: 'hi' })));
  const forged = JSON.stringify({ ...JSON.parse(good[0]), text: 'changed', id: 'forged' });
  const timed = await item({ type: 'chat-message', id: 'timed', text: 'x', ttl: 30 });
  const burn = await item({ type: 'message-burn', id: 'burn', target: 'm1' });

  let pauses = 0;
  const accepted = await screenSyncItems([...good, forged, timed, burn], 'room', (value) => value.id === 'm0', async () => { pauses++; });
  assert.equal(accepted!.length, 59);
  assert.ok(accepted!.every((entry) => entry.signer === identity.publicKey));
  assert.ok(pauses >= 2);

  assert.equal(await screenSyncItems([...good, forged, forged, 'junk', '{}'], 'room', () => false, async () => {}), null);
  let verified = 0;
  assert.equal(await screenSyncItems([...Array(500).fill('junk'), ...good], 'room', () => { verified++; return false; }, async () => {}), null);
  assert.equal(verified, 0, 'a batch that is already refused is not read further');
});
