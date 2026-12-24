import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as Y from 'yjs';
import { Store } from '@quickdrawjs/core';
import { BOARD_ASSET_BYTES, assetBytes } from '../src/lib/whiteboardRecords';
import { PeerSession } from '../src/lib/whiteboardProtocol';
import { boardLocalKey } from '../src/lib/whiteboardCrypto';
import { hkdfKey } from '../src/lib/kdf';
import { pngPicture } from './boardPictures';
import { installMemoryIdb } from './memoryIdb';
import { clearLocalBoard, forgetLocalBoards, allowLocalBoards, loadLocalBoard } from '../src/lib/whiteboardLocalStore';
import { syncAnswerDelay } from '../src/lib/whiteboardSyncElection';
import {
  BOARD_JOIN_MAX_BYTES, BOARD_SYNC_MAX_BYTES, BoardDocLimit, BoardOffer, BoardRefetch, BoardSnapshot, BoardSyncQueue, DocPartAssembler, MAX_DOC_PARTS, admittedAsset, admittedShape, guardBoardDoc, liveBoard, mergeBoardImport, readBoardImport, splitDocUpdate,
} from '../src/lib/whiteboardSync';

const text = readFileSync(new URL('../src/components/tools/Whiteboard.svelte', import.meta.url), 'utf8');
const source = ts.createSourceFile('board.ts', /<script lang="ts">([\s\S]*?)<\/script>/.exec(text)![1], ts.ScriptTarget.ES2022, true);
const NAMES = [
  'setupYjs', 'openDoc', 'applyRemote', 'restoreLocalBoard', 'boardHasContent', 'docUsed', 'scheduleSyncAnswer', 'scheduleRefetch', 'noteBoardSize', 'noteBoardFull', 'markFull', 'boardFullText', 'megabytes', 'docHasContent', 'captureLocalUpdate', 'persistLocalBoard', 'exportBoard', 'scheduleLocalPersist', 'clearAll',
  'scheduleFlush', 'flushToDoc', 'shareAsset', 'releaseAsset', 'boardAssetBytes', 'toAssetRecord', 'fromAssetRecord', 'dropRefusedImages', 'queueDocUpdate', 'sendDocUpdate', 'docParts', 'enterBoard',
  'handleServerMessage', 'queueBoardTransfer', 'dropOffer', 'awaitAnswer', 'offerMissing',
];
// What stands between a document and the socket.
const WIRE = ['sendDocEnvelope', 'waitForBudget', 'rateUsage', 'socketSend'];
function script(names: string[]) {
  const code = source.statements.filter((node) => ts.isFunctionDeclaration(node) && names.includes(node.name?.text ?? '')).map((node) => node.getText(source));
  assert.equal(code.length, names.length);
  return ts.transpileModule(code.join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}
const run = (names: string[], scope: Record<string, any>) => new Function('scope', `with (scope) { {\n${script(names)}\nreturn { ${names.join(', ')} };\n} }`)(scope);

const PART = 900;
const LIMIT = 64 * PART;
const SYNC_LIMIT = MAX_DOC_PARTS * PART;
const JOIN_LIMIT = BOARD_JOIN_MAX_BYTES / BOARD_SYNC_MAX_BYTES * SYNC_LIMIT;
class SmallLimit extends BoardDocLimit {
  constructor(doc: Y.Doc) { super(doc, LIMIT); }
}

type Client = ReturnType<typeof client>;

/** Whiteboard.svelte without its canvas, connected through `relay`, which passes documents on in order. */
function client(relay: Set<any>, id: string) {
  const store = new Store();
  const scope: Record<string, any> = {
    Y, BoardDocLimit: SmallLimit, guardBoardDoc, admittedShape, admittedAsset, assetBytes, liveBoard, mergeBoardImport, splitDocUpdate: (update: Uint8Array) => splitDocUpdate(update, PART),
    syncAnswerDelay: (...args: Parameters<typeof syncAnswerDelay>) => (syncAnswerDelay(...args) === null ? null : 0), DOC_PART_BYTES: PART, BOARD_ASSET_BYTES, BOARD_DOC_MAX_BYTES: LIMIT, BOARD_JOIN_MAX_BYTES: JOIN_LIMIT, RATE_MAX_MESSAGES: 1e9, RATE_MAX_BYTES: 1e12, RATE_DOC_HEADROOM: 0, DOC_FLUSH_MS: 1e6, LOCAL_PERSIST_MS: 1e6, BOARD_BACKUP_MAX_BYTES: SYNC_LIMIT, dict: {}, t: (_: unknown, key: string) => key, roomId: 'team',
    LOCAL_ORIGIN: 'local', IMPORT_ORIGIN: 'import', RESTORE_ORIGIN: 'local-restore', PRUNE_ORIGIN: 'prune',
    store, editor: { clearBoard: () => store.clear(), fitContent() {} }, dirty: new Set(), flushTimer: 1, pendingFit: false, snapshot: null, destroyed: false, persistTimer: null, persistingLocal: false, persistAgain: false,
    ydoc: undefined, yrecords: undefined, yassets: undefined, ychat: undefined, docLimit: undefined, stopStoreListener: undefined, entryCount: 0,
    boardFull: false, boardSpent: false, fullNotice: false, boardUnsent: false, joiningUntil: 0, serverPresence: 2, verifying: false, refetch: new BoardRefetch(), refetchTimer: undefined, refetchLooking: false, docQueue: Promise.resolve(), boardQueue: Promise.resolve(), inbound: Promise.resolve(), offer: null, offerTimer: undefined, BoardOffer, ANSWER_FIRST_MS: 1, ANSWER_NEXT_MS: 2, assembler: new DocPartAssembler(),
    rateUsage: () => ({ count: 0, bytes: 0 }), showNotice() {}, boardFullNotice() {}, refreshSavedChat() {}, focusBoard() {}, peers: new PeerSession(),
    crypto, channelId: 'channel', trust: {}, replay: { accept: () => true }, freshEnvelope: () => true, connectionKeys: { bind: () => true }, b64ToBytes: (bytes: Uint8Array) => bytes, openEnvelope: async (_: unknown, payload: string) => ({ body: JSON.parse(payload, (key, value) => (key === 'data' ? new Uint8Array(Buffer.from(value, 'base64')) : value)), signer: 'pk' }),
    cryptoKey: {}, verified: true, ws: {}, onlineUsers: [], myConnId: id, menuOpen: false, appMode: false, onHaptic: undefined, pendingClear: null, clearConfirmOpen: false, needsPassword: false, roomFull: false, lockedOut: false,
    genId: () => id, clearTimeout: () => {}, setTimeout: () => 1,
    sent: 0,
    receive: (kind: string, bytes: Uint8Array, from: string, whole?: boolean) => {
      const payload = JSON.stringify({ data: Buffer.from(bytes).toString('base64'), ...(whole ? { board: true } : {}) });
      const session = scope.peers;
      scope.inbound = scope.inbound.then(() => scope.handleServerMessage({ type: 'envelope', kind, payload, from }, session));
    },
    sendDocEnvelope: async (kind: string, bytes: Uint8Array, { to, whole }: { to?: string; whole?: boolean }) => {
      if (!scope.ws) return;
      if (kind === 'doc' || !(bytes[9] | bytes[10])) scope.sent++;
      for (const other of relay) if (other !== scope && other.ws && (!to || other.myConnId === to)) other.receive(kind, bytes, id, whole);
    },
  };
  scope.boardSync = new BoardSyncQueue((task) => scope.queueBoardTransfer(task), async (to) => {
    scope.flushToDoc();
    await scope.sendDocUpdate(Y.encodeStateAsUpdate(scope.ydoc), { to: to || undefined, whole: true });
  });
  Object.assign(scope, run(NAMES, scope));
  scope.setupYjs();
  relay.add(scope);
  const restore = async (snapshot: unknown) => {
    scope.snapshot = snapshot;
    scope.joiningUntil = Infinity;
    await scope.restoreLocalBoard();
  };
  const answered = () => { for (const other of relay) if (other !== scope && other.ws) other.scheduleSyncAnswer(id); };
  return {
    scope,
    draw: (name: string, size = 10, flush = true) => {
      store.put({ id: `shape:${name}`, typeName: 'shape', type: 'text', x: 0, y: 0, rot: 0, z: 1, props: { text: 'x'.repeat(size), color: 'black', size: 'm' } } as any);
      if (flush) scope.flushToDoc(true);
    },
    clear: () => { scope.clearAll(); scope.pendingClear?.(); scope.pendingClear = null; },
    sync: () => scope.boardSync.request(''),
    leave: () => { scope.ws = null; },
    /** What the socket's open handler does after a dropped connection, and how the others answer it. */
    rejoin: () => {
      scope.ws = {};
      scope.joiningUntil = Infinity;
      if (scope.docUsed()) scope.boardSync.request('');
      answered();
    },
    /** A page opened with the copy an earlier one left on the device. */
    open: async (copy: Uint8Array | null) => {
      await restore({ load: async () => copy, follow: () => false, invalidate() {} });
      answered();
    },
    /** The same page load in full: it comes in with what `snapshot` holds and enters, and only then the others answer. */
    enter: async (snapshot: unknown) => {
      await restore(snapshot);
      scope.serverPresence = relay.size;
      scope.verified = false;
      scope.enterBoard();
      answered();
    },
    shapes: () => [...scope.yrecords.keys()].map((key: string) => key.slice(6)).sort(),
  };
}

async function settle(clients: Client[]) {
  for (let i = 0; i < 20; i++) await Promise.all(clients.map(({ scope }) => Promise.all([scope.docQueue, scope.boardQueue, scope.inbound]).then(() => new Promise((resolve) => setImmediate(resolve)))));
}

function same(clients: Client[], shapes: string[]) {
  for (const { scope, shapes: names } of clients) {
    assert.deepEqual(names(), shapes);
    assert.deepEqual(scope.store.ids().sort(), shapes.map((name) => `shape:${name}`), 'the canvas shows what the document holds');
  }
}

/** Valid entries that are deleted again: nothing to see, and the board is nearly full. */
const residue = (() => {
  const spam = new Y.Doc();
  for (let i = 0; Y.encodeStateAsUpdate(spam).length < LIMIT * 0.95; i += 10) {
    for (let k = i; k < i + 10; k++) spam.getMap('records').set(`shape:${String(k).padStart(50, '0')}`, 1);
    for (const key of [...spam.getMap('records').keys()]) spam.getMap('records').delete(key);
  }
  return Y.encodeStateAsUpdate(spam);
})();

function fill(target: Client) {
  assert.equal(target.scope.docLimit.apply(residue, 'remote'), true);
}

test('an ordinary clear keeps the document and with it what others draw at the same moment', async () => {
  const relay = new Set<any>();
  const [alice, bob] = ['a', 'b'].map((id) => client(relay, id));
  alice.draw('old');
  await settle([alice, bob]);
  alice.clear();
  bob.draw('new');
  await settle([alice, bob]);
  same([alice, bob], ['new']);
});

test('what was cleared stays gone for a member whose connection dropped, and what that member drew since is kept', async () => {
  const relay = new Set<any>();
  const [alice, bob, carol] = ['a', 'b', 'c'].map((id) => client(relay, id));
  const all = [alice, bob, carol];
  alice.draw('secret');
  carol.draw('hers');
  await settle(all);
  for (const each of all) fill(each);
  alice.leave();
  alice.draw('offline');
  bob.clear();
  await settle(all);
  same([bob, carol], []);
  alice.rejoin();
  await settle(all);
  same(all, ['offline']);
});

test('a board cleared without a connection is cleared for everyone after the reconnect', async () => {
  const relay = new Set<any>();
  const [alice, bob, carol] = ['a', 'b', 'c'].map((id) => client(relay, id));
  const all = [alice, bob, carol];
  for (const name of ['one', 'two', 'three']) { alice.draw(name); carol.draw(`${name}-c`); }
  await settle(all);
  bob.leave();
  bob.clear();
  carol.draw('unseen');
  await settle(all);
  same([bob], []);
  assert.equal(alice.shapes().length, 7);
  bob.rejoin();
  await settle(all);
  same(all, ['unseen']);
  assert.match(text, /const rejoin = verified;[\s\S]*?if \(rejoin && docUsed\(\)\) boardSync\.request\(''\);/);
});

test('drawings restored from a device copy survive whatever board they meet', async () => {
  const relay = new Set<any>();
  const earlier = client(new Set(), 'd');
  for (const name of ['v', 'w', 'x', 'y', 'z']) earlier.draw(name);
  const copy = Y.encodeStateAsUpdate(earlier.scope.ydoc);

  const [alice, bob] = ['a', 'b'].map((id) => client(relay, id));
  alice.draw('stale');
  bob.draw('old');
  await settle([alice, bob]);
  bob.clear();
  bob.draw('fresh');
  await settle([alice, bob]);
  const dave = client(relay, 'd');
  await dave.open(copy);
  await settle([alice, bob, dave]);
  same([dave], ['fresh', 'v', 'w', 'x', 'y', 'z']);
  bob.clear();
  await settle([alice, bob, dave]);
  same([dave], ['v', 'w', 'x', 'y', 'z']);
  for (const frame of [new Uint8Array([0, 0]), Y.encodeStateAsUpdate(new Y.Doc())]) dave.scope.applyRemote(frame);
  dave.rejoin();
  await settle([alice, bob, dave]);
  same([alice, bob, dave], ['v', 'w', 'x', 'y', 'z']);
});

test('a member who opens an old device copy of a cleared board learns what was cleared', async () => {
  const relay = new Set<any>();
  const [alice, bob] = ['a', 'b'].map((id) => client(relay, id));
  alice.draw('secret');
  await settle([alice, bob]);
  const copy = Y.encodeStateAsUpdate(alice.scope.ydoc);
  bob.clear();
  await settle([alice, bob]);
  const carol = client(relay, 'c');
  await carol.open(copy);
  await settle([alice, bob, carol]);
  same([alice, bob, carol], []);
});

test('a board frame is never answered with the board, and a join only by the few in line and only to the newcomer', async () => {
  const relay = new Set<any>();
  const members = ['a', 'b', 'c', 'd', 'e'].map((id) => client(relay, id));
  for (const { scope } of members) scope.onlineUsers = members.filter((m) => m.scope !== scope).map((m) => ({ id: m.scope.myConnId }));
  members[0].draw('one');
  await settle(members);
  const sent = () => members.map(({ scope }) => scope.sent);
  const before = sent();
  for (let i = 0; i < 20; i++) {
    for (const { scope } of members) for (const frame of [new Uint8Array([0, 0]), residue]) scope.applyRemote(frame);
    await settle(members);
  }
  assert.deepEqual(sent(), before);
  same(members, ['one']);
  const late = client(relay, 'z');
  for (const { scope } of members) scope.scheduleSyncAnswer('z');
  await settle([...members, late]);
  assert.deepEqual(sent().map((count, i) => count - before[i]), [1, 1, 1, 0, 0]);
  same([...members, late], ['one']);
});

test('a board filled up with deleted entries says so to everyone, and its content moves to a new board through an export', async () => {
  const relay = new Set<any>();
  const [alice, bob] = ['a', 'b'].map((id) => client(relay, id));
  alice.draw('one');
  bob.draw('two');
  await settle([alice, bob]);
  for (const each of [alice, bob]) fill(each);
  alice.draw('big', 5000);
  await settle([alice, bob]);
  same([bob], ['one', 'two']);
  alice.scope.snapshot = { follow: () => false, clear() {}, save: async () => {} };
  await alice.scope.persistLocalBoard();
  for (const { scope } of [alice, bob]) {
    assert.equal(scope.boardFullText(), 'whiteboard.boardSpent');
    assert.equal(scope.fullNotice, true, 'the notice stays until it is dismissed');
  }

  let exported: Uint8Array | undefined;
  const saved: string[] = [];
  Object.assign(alice.scope, { encodeBoardBackup: (update: Uint8Array) => { exported = update; return ''; }, saveFile: (_: Blob, name: string) => saved.push(name) });
  alice.scope.exportBoard();
  assert.deepEqual(saved, ['team.board.json']);
  assert.ok(exported!.length < 6000, 'the export leaves the deleted entries behind');
  const next = client(new Set(), 'n');
  assert.equal(mergeBoardImport(next.scope.ydoc, (await readBoardImport(exported!, 'channel'))!, 'import'), true);
  next.draw('after', 9000);
  assert.deepEqual(next.shapes(), ['after', 'big', 'one', 'two']);
  assert.equal(next.scope.boardFull, false);

  bob.scope.fullNotice = false;
  bob.clear();
  assert.equal(bob.scope.fullNotice, true, 'clearing makes no room, so the notice is back');
  assert.equal(bob.scope.boardFullText(), 'whiteboard.boardSpent');
});

test('a board full of live content asks to delete something, and clearing it makes it usable again', async () => {
  const relay = new Set<any>();
  const [alice, bob] = ['a', 'b'].map((id) => client(relay, id));
  for (let i = 0; i < 6; i++) bob.draw(`b${i}`, 9000);
  await settle([alice, bob]);
  alice.draw('big', 9000);
  await settle([alice, bob]);
  assert.equal(bob.scope.boardFull, true);
  assert.equal(bob.scope.boardFullText(), 'whiteboard.boardFull');
  bob.clear();
  assert.equal(bob.scope.boardFull, false);
  await settle([alice, bob]);
  bob.draw('again', 9000);
  await settle([alice, bob]);
  assert.equal(alice.shapes().includes('again'), true);
});

test('a drawing that was left out is fetched as soon as something is deleted, and the notice stays until then', async () => {
  const relay = new Set<any>();
  const [alice, bob] = ['a', 'b'].map((id) => client(relay, id));
  for (let i = 0; i < 6; i++) bob.draw(`b${i}`, 9000);
  await settle([alice, bob]);
  alice.draw('big', 9000);
  await settle([alice, bob]);
  assert.equal(bob.shapes().includes('big'), false);
  assert.equal(bob.scope.fullNotice, true);

  const timers: (() => void)[] = [];
  let fetches = 0;
  bob.scope.setTimeout = (run: () => void) => (run === bob.scope.flushToDoc ? 1 : timers.push(run));
  bob.scope.ws = { reconnect: () => { fetches++; alice.sync(); } };
  bob.scope.noteBoardSize(bob.scope.docLimit.measure());
  assert.equal(timers.length, 0, 'without room nothing is fetched');
  bob.scope.store.remove(['shape:b0']);
  bob.scope.flushToDoc(true);
  alice.draw('later');
  await settle([alice, bob]);
  assert.equal(bob.shapes().includes('later'), false);
  assert.equal(bob.scope.fullNotice, true);
  bob.scope.noteBoardSize(bob.scope.docLimit.measure());
  assert.equal(timers.length, 1);
  timers[0]();
  await settle([alice, bob]);
  assert.equal(fetches, 1);
  assert.equal(bob.scope.fullNotice, false);
  same([alice, bob], ['b1', 'b2', 'b3', 'b4', 'b5', 'big', 'later']);
});

/** Keeps every copy a member saves. */
function device(target: Client) {
  const copies: Uint8Array[] = [];
  target.scope.snapshot = { follow: () => false, clear: () => { copies.length = 0; }, invalidate() {}, save: async (update: Uint8Array) => { copies.push(update); } };
  return copies;
}

test('on a board someone filled up, what the others draw is kept, saved and handed to a newcomer, who learns that the board is full', async () => {
  const relay = new Set<any>();
  const [alice, bob] = ['a', 'b'].map((id) => client(relay, id));
  alice.draw('one');
  await settle([alice, bob]);
  for (const each of [alice, bob]) {
    fill(each);
    let k = 0;
    const spam = new Y.Doc();
    const add = () => { const before = Y.encodeStateVector(spam); spam.getMap('records').set(`shape:spam${k++}`, 1); return Y.encodeStateAsUpdate(spam, before); };
    while (each.scope.docLimit.apply(add(), 'remote'));
    assert.ok(each.scope.docLimit.measure() > LIMIT - 200);
  }
  const copies = [alice, bob].map(device);
  alice.draw('hers', 1000);
  bob.draw('his', 1000);
  await settle([alice, bob]);
  for (const [i, each] of [alice, bob].entries()) {
    await each.scope.persistLocalBoard();
    assert.ok(copies[i].at(-1)!.length > LIMIT);
    assert.equal(each.scope.fullNotice, true);
  }
  same([alice], ['hers', 'one']);
  same([bob], ['his', 'one']);

  const carol = client(relay, 'c');
  await carol.open(null);
  await settle([alice, bob, carol]);
  same([carol], ['hers', 'his', 'one']);
  assert.equal(carol.scope.fullNotice, true);
  assert.equal(carol.scope.boardFullText(), 'whiteboard.boardSpent');

  for (const each of [alice, bob]) each.leave();
  const back = client(new Set(), 'a');
  await back.open(copies[0].at(-1)!);
  same([back], ['hers', 'one']);
});

test('a board too large to be sent tells the newcomer so, once, and its own member keeps everything', async () => {
  const relay = new Set<any>();
  const alice = client(relay, 'a');
  const copies = device(alice);
  fill(alice);
  for (let i = 0; i < 4; i++) alice.draw(`own${i}`, 3000);
  await alice.scope.persistLocalBoard();
  assert.ok(copies.at(-1)!.length > SYNC_LIMIT);

  const carol = client(relay, 'c');
  await carol.open(null);
  await settle([alice, carol]);
  assert.deepEqual(carol.shapes(), []);
  assert.deepEqual([carol.scope.boardUnsent, carol.scope.fullNotice], [true, true]);
  carol.scope.fullNotice = false;
  carol.scope.applyRemote(new Uint8Array());
  assert.equal(carol.scope.fullNotice, false, 'a dismissed notice is not forced back');
  assert.match(text, /boardUnsent && !boardSpent \? t\(dict, 'whiteboard\.boardUnsent'\)/);

  const back = client(new Set(), 'a');
  await back.open(copies.at(-1)!);
  same([back], ['own0', 'own1', 'own2', 'own3']);
});

test('only a whole board that arrives while joining may pass the limit for the others', async () => {
  const [joining, settled] = ['j', 's'].map((id) => client(new Set(), id));
  joining.scope.joiningUntil = Infinity;
  const source = client(new Set(), 'x');
  fill(source);
  source.draw('extra', 4000);
  const board = Y.encodeStateAsUpdate(source.scope.ydoc);
  assert.ok(board.length > LIMIT && board.length < JOIN_LIMIT);
  settled.scope.applyRemote(board, true);
  assert.deepEqual([settled.shapes(), joining.shapes()], [['extra'], []], 'what fits of a whole board is taken');
  assert.ok(settled.scope.docLimit.measure() <= LIMIT);
  joining.scope.applyRemote(board);
  assert.deepEqual(joining.shapes(), []);
  joining.scope.applyRemote(board, true);
  assert.deepEqual(joining.shapes(), ['extra']);
  assert.match(text, /resetMembership\(\);\s+joiningUntil = Date\.now\(\) \+ JOIN_SYNC_MS;/);
  const parts = splitDocUpdate(board, PART)!;
  for (const [whole, shapes] of [[false, []], [true, ['extra']]] as const) {
    const late = client(new Set(), 'l');
    late.scope.joiningUntil = Infinity;
    for (const part of parts) late.scope.receive('doc-part', part, 'x', whole);
    await settle([late]);
    assert.deepEqual(late.shapes(), shapes, 'the number of parts does not make an update a whole board');
  }
});

const stored = (copy: Uint8Array) => ({ load: async () => copy, follow: () => false, invalidate() {} });

test('a first join with a restored copy brings the others what they lack, together with edits of it', async () => {
  const earlier = client(new Set(), 'd1');
  earlier.draw('v');
  const copy = Y.encodeStateAsUpdate(earlier.scope.ydoc);

  const relay = new Set<any>();
  const [alice, bob] = ['a', 'b'].map((id) => client(relay, id));
  alice.draw('one');
  await settle([alice, bob]);
  const dave = client(relay, 'd2');
  await dave.enter(stored(copy));
  assert.deepEqual([dave.scope.verified, dave.scope.verifying], [true, false]);
  dave.draw('v', 20);
  dave.draw('new');
  await settle([alice, bob, dave]);
  same([alice, bob, dave], ['new', 'one', 'v']);
  assert.equal(alice.scope.yrecords.get('shape:v').props.text.length, 20);
  assert.equal(alice.scope.ydoc.store.pendingStructs, null);
  assert.equal(text.match(/verified = true;/g)?.length, 1, 'every way into the board passes the same place');
});

test('a member who reloads sends nothing when the others have everything, and only the difference when they do not', async () => {
  const relay = new Set<any>();
  const [alice, bob] = ['a', 'b'].map((id) => client(relay, id));
  for (let i = 0; i < 20; i++) alice.draw(`s${i}`, 500);
  await settle([alice, bob]);
  bob.scope.store.remove(['shape:s0']);
  bob.scope.flushToDoc(true);
  await settle([alice, bob]);
  const copy = Y.encodeStateAsUpdate(alice.scope.ydoc);
  const sizes: number[] = [];
  const enter = async (id: string, from: Uint8Array) => {
    const page = client(relay, id);
    const send = page.scope.sendDocEnvelope;
    page.scope.sendDocEnvelope = (kind: string, bytes: Uint8Array, options: unknown) => { sizes.push(bytes.length); return send(kind, bytes, options); };
    await page.enter(stored(from));
    await settle([alice, bob, page]);
    page.leave();
    relay.delete(page.scope);
    return page;
  };
  await enter('c', copy);
  assert.deepEqual(sizes, []);

  const offline = client(new Set(), 'o');
  await offline.open(copy);
  offline.draw('offline', 100);
  await enter('d', Y.encodeStateAsUpdate(offline.scope.ydoc));
  assert.equal(sizes.length, 1, 'two members answered, the difference went out once');
  assert.ok(sizes[0] < 1000, String(sizes[0]));
  assert.ok([alice, bob].every((each) => each.shapes().includes('offline')));
});

test('an offer covers what each answering member lacks of the copy, and nothing that was drawn since', () => {
  const doc = new Y.Doc();
  const add = (name: string) => doc.getMap('records').set(name, 1);
  const others = Array.from({ length: 4 }, () => new Y.Doc());
  const answer = (offer: BoardOffer, i: number) => {
    const update = offer.missing(String(i), Y.encodeStateAsUpdate(others[i]));
    if (update) for (const other of others) Y.applyUpdate(other, update);
    return update;
  };
  add('one');
  Y.applyUpdate(others[1], Y.encodeStateAsUpdate(doc));
  add('two');
  add('gone');
  for (const i of [0, 3]) Y.applyUpdate(others[i], Y.encodeStateAsUpdate(doc));
  doc.getMap('records').delete('gone');
  Y.applyUpdate(others[3], Y.encodeStateAsUpdate(doc));
  const offer = new BoardOffer(doc);
  add('later');
  assert.equal(answer(offer, 3), null);
  assert.ok(answer(offer, 0), 'a deletion is missing');
  assert.equal(others[0].getMap('records').has('gone'), false);
  const empty = new Y.Doc();
  const update = offer.missing('late', Y.encodeStateAsUpdate(empty));
  Y.applyUpdate(empty, update!);
  assert.deepEqual([...empty.getMap('records').keys()].sort(), ['later', 'one', 'two'], 'a sender with less gets more than was sent before');
  assert.equal(offer.missing('late', Y.encodeStateAsUpdate(new Y.Doc())), null);
  assert.equal(answer(offer, 1), null, 'everyone got that');
});

test('without an answer the whole restored board is sent, and not before a transfer that has begun can end', async () => {
  const earlier = client(new Set(), 'e');
  for (let i = 0; i < 5; i++) earlier.draw(`s${i}`, 500);
  const copy = Y.encodeStateAsUpdate(earlier.scope.ydoc);
  const relay = new Set<any>();
  const alice = client(relay, 'a');
  const dave = client(relay, 'd');
  const timers: [(() => void) | null, number][] = [];
  dave.scope.setTimeout = (run: () => void, wait: number) => timers.push([run, wait]);
  dave.scope.clearTimeout = (id?: number) => { if (id) timers[id - 1][0] = null; };
  await dave.enter(stored(copy));
  await settle([alice, dave]);
  assert.deepEqual(alice.shapes(), []);
  const waiting = () => timers.filter(([run]) => run).map(([, wait]) => wait);
  assert.deepEqual(waiting().filter((wait) => wait < 10), [1]);

  const [first] = splitDocUpdate(new Uint8Array(PART * 3), PART)!;
  dave.scope.receive('doc-part', first, 'a', false);
  await settle([dave]);
  assert.deepEqual(waiting().filter((wait) => wait < 10), [1], 'a large edit is not an answer');
  dave.scope.receive('doc-part', splitDocUpdate(new Uint8Array(PART * 3), PART)![0], 'a', true);
  await settle([dave]);
  assert.deepEqual(waiting().filter((wait) => wait < 10), [2]);
  timers.find(([run, wait]) => run && wait === 2)![0]!();
  await settle([alice, dave]);
  same([alice, dave], ['s0', 's1', 's2', 's3', 's4']);

  const empty = client(relay, 'n');
  await empty.enter(stored(Y.encodeStateAsUpdate(new Y.Doc())));
  assert.equal(empty.scope.offer, null, 'nothing to offer');
});

test('a member whose board claims to hold everything does not keep the difference from the others', async () => {
  const relay = new Set<any>();
  const alice = client(relay, 'a');
  alice.draw('one');
  const earlier = client(new Set(), 'e');
  earlier.draw('v');
  const dave = client(relay, 'd');
  await dave.enter(stored(Y.encodeStateAsUpdate(earlier.scope.ydoc)));
  dave.scope.offerMissing('m', Y.encodeStateAsUpdate(dave.scope.ydoc));
  await settle([alice, dave]);
  same([alice, dave], ['one', 'v']);
});

/** Members whose documents go through the real sending code, on a clock of their own. */
function timed(...ids: string[]) {
  const clock = { at: 1_000_000, timers: [] as { at: number; run: () => void }[] };
  const relay = new Set<any>();
  const members = ids.map((id) => {
    const member = client(relay, id);
    const { scope } = member;
    const deliver = scope.sendDocEnvelope;
    const log: { at: number; kind: string; bytes: number }[] = [];
    Object.assign(scope, {
      Date: { now: () => clock.at }, setTimeout: (run: () => void, wait: number) => {
        const timer = { at: clock.at + wait, run };
        clock.timers.push(timer);
        return timer;
      },
      clearTimeout: (timer: any) => { clock.timers = clock.timers.filter((other) => other !== timer); },
      DOC_PART_BYTES: 360_000, BOARD_DOC_MAX_BYTES: 64 * 360_000, BOARD_JOIN_MAX_BYTES, ANSWER_FIRST_MS: 8000, ANSWER_NEXT_MS: 25_000, DOC_FLUSH_MS: 100, flushTimer: null, splitDocUpdate, sentLog: [], reservedBytes: 0, transferSentAt: [-Infinity, -Infinity],
      RATE_WINDOW_MS: 10_000, RATE_MAX_MESSAGES: 240, RATE_MAX_BYTES: 2_400_000, RATE_OPTIONAL_SHARE: 0.6, RATE_DOC_HEADROOM: 400_000,
      bytesToB64: (bytes: Uint8Array) => bytes,
      seal: async (kind: string, body: { data: Uint8Array; board?: true }) => `${sealed.push({ kind, body }) - 1}:${'x'.repeat(Math.ceil(body.data.length * 16 / 9))}`,
    });
    const sealed: { kind: string; body: { data: Uint8Array; board?: true } }[] = [];
    const code = run(WIRE, scope);
    scope.ws = { readyState: 1, send: (message: string) => {
      const { to, payload } = JSON.parse(message);
      const { kind, body } = sealed[parseInt(payload)];
      log.push({ at: clock.at, kind, bytes: message.length });
      void deliver(kind, body.data, { to, whole: body.board });
    } };
    scope.sendDocEnvelope = code.sendDocEnvelope;
    scope.rateUsage = code.rateUsage;
    Object.assign(scope, run(NAMES, scope));
    scope.docLimit = new BoardDocLimit(scope.ydoc);
    return Object.assign(member, { log });
  });
  const pass = async (ms: number) => {
    const end = clock.at + ms;
    for (;;) {
      for (let i = 0; i < 6; i++) {
        await Promise.all(members.map(({ scope }) => scope.inbound));
        await new Promise((resolve) => setImmediate(resolve));
      }
      clock.timers.sort((a, b) => a.at - b.at);
      if (!clock.timers.length || clock.timers[0].at > end) break;
      const next = clock.timers.shift()!;
      clock.at = Math.max(clock.at, next.at);
      next.run();
    }
    clock.at = end;
  };
  return { clock, members, pass };
}

const PICTURE = { mime: 'image/png', width: 100, height: 100, data: pngPicture(100, 100, 400_000) };

function addPictures({ scope }: Client, count: number) {
  scope.ydoc.transact(() => {
    for (let i = 0; i < count; i++) scope.yassets.set(`asset:${i}`, PICTURE);
  }, 'local-restore');
}

test('strokes and pictures leave soon while a board with many pictures is on its way to a newcomer', async () => {
  const { clock, members: [alice, bob], pass } = timed('a', 'b');
  addPictures(alice, 20);
  bob.scope.joiningUntil = Infinity;
  alice.scope.boardSync.request('b');
  await pass(1000);
  assert.ok(alice.log.some(({ kind }) => kind === 'doc-part'));
  let worst = 0;
  for (let i = 0; i < 40; i++) {
    const drawn = clock.at;
    const count = alice.log.filter(({ kind }) => kind === 'doc').length;
    alice.draw(`s${i}`, 6000, false);
    while (alice.log.filter(({ kind }) => kind === 'doc').length === count) await pass(250);
    worst = Math.max(worst, alice.log.at(-1)!.at - drawn);
    await pass(500);
  }
  assert.ok(worst <= 4000, `a stroke waited ${worst} ms`);
  assert.equal(bob.scope.yassets.size, 0, 'the transfer is still running');

  alice.scope.ydoc.transact(() => alice.scope.yassets.set('asset:new', PICTURE), 'local');
  const inserted = clock.at;
  let done = false;
  void alice.scope.docQueue.then(() => { done = true; });
  while (!done) await pass(250);
  assert.ok(clock.at - inserted <= 12_000, String(clock.at - inserted));
  await pass(200_000);
  assert.equal(bob.shapes().length, 40);
  assert.equal(bob.scope.yassets.size, 21, 'neither of two transfers at once broke the other');
  for (const { at } of alice.log) {
    const window = alice.log.filter((entry) => entry.at > at - 10_000 && entry.at <= at);
    assert.ok(window.reduce((sum, { bytes }) => sum + bytes, 0) <= 2_400_000 && window.length <= 240);
  }
});

test('an idle member still sends three parts of a board in ten seconds', async () => {
  const { members: [alice, bob], pass } = timed('a', 'b');
  addPictures(alice, 20);
  bob.scope.joiningUntil = Infinity;
  alice.scope.boardSync.request('b');
  await pass(101_000);
  assert.equal(bob.scope.yassets.size, 20);
});

test('a stroke drawn right after a reload leaves at once, however many pictures the board has', async () => {
  const { clock, members: [alice, dave], pass } = timed('a', 'd');
  addPictures(alice, 15);
  dave.scope.docLimit.apply(Y.encodeStateAsUpdate(alice.scope.ydoc), 'local-restore', Infinity);
  await dave.enter(null);
  const drawn = clock.at;
  dave.draw('first');
  await pass(0);
  assert.deepEqual(dave.log.map(({ at, kind }) => [at, kind]), [[drawn, 'doc']]);
  await pass(120_000);
  assert.equal(dave.log.length, 1, 'the others have everything else');
  assert.deepEqual(alice.shapes(), ['first']);
});

test('a fetch waits until the board can be measured', () => {
  const alone = client(new Set(), 'a');
  const timers: [() => void, number][] = [];
  alone.scope.setTimeout = (run: () => void, wait: number) => timers.push([run, wait]);
  let settlesIn = 4000;
  let fits = false;
  alone.scope.docLimit = { maxBytes: LIMIT, fits: () => fits, get settlesIn() { return settlesIn; } };
  alone.scope.refetch.miss(10);
  alone.scope.scheduleRefetch();
  assert.equal(timers.length, 1);
  assert.equal(timers[0][1], 4000);
  settlesIn = 0;
  fits = true;
  timers[0][0]();
  assert.equal(alone.scope.refetch.pending, true, 'looking again is not a fetch yet');
  assert.equal(timers.length, 2);
  alone.scope.refetchTimer = undefined;
  settlesIn = 0;
  fits = false;
  alone.scope.scheduleRefetch();
  assert.equal(timers.length, 2, 'a measured board without room waits for a change');
});

test('waiting for a measurement ends as soon as a save has measured the board', () => {
  const alone = client(new Set(), 'a');
  const timers: ((() => void) | null)[] = [];
  const waits: number[] = [];
  alone.scope.setTimeout = (run: () => void, wait: number) => { waits.push(wait); return timers.push(run); };
  alone.scope.clearTimeout = (id?: number) => { if (id) timers[id - 1] = null; };
  let settlesIn = 5000;
  let fits = false;
  alone.scope.docLimit = { maxBytes: LIMIT, fits: () => fits, get settlesIn() { return settlesIn; } };
  alone.scope.refetch.miss(10);
  alone.scope.scheduleRefetch();
  alone.scope.scheduleRefetch();
  assert.deepEqual(waits, [5000]);
  settlesIn = 0;
  fits = true;
  alone.scope.noteBoardSize(10);
  assert.equal(timers[0], null);
  assert.equal(waits.length, 2);
  assert.ok(waits[1] < 1000);
  alone.scope.noteBoardSize(10);
  assert.equal(waits.length, 2, 'a fetch that is due is not put off');
});

test('a member who cleared the board and reloaded can still tell an older copy what was deleted', async () => {
  installMemoryIdb();
  const key = await boardLocalKey(await hkdfKey(crypto.getRandomValues(new Uint8Array(32))));
  for (const order of ['the older copy joins later', 'the older copy is there first']) {
    let relay = new Set<any>();
    const [alice, dave] = ['a', 'd'].map((id) => client(relay, id));
    const channel = order.length.toString(16).padStart(64, '0');
    alice.scope.snapshot = new BoardSnapshot(key, channel);
    alice.draw('secret');
    await alice.scope.persistLocalBoard();
    await settle([alice, dave]);
    const old = Y.encodeStateAsUpdate(dave.scope.ydoc);
    dave.leave();
    alice.clear();
    await settle([alice]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const copy = await new BoardSnapshot(key, channel).load();
    assert.ok(copy);
    assert.equal(Buffer.from(copy!).includes('xxxxxxxxxx'), false, 'the copy holds nothing of what was cleared');

    relay = new Set<any>();
    const back = client(relay, 'a2');
    const late = client(relay, 'd2');
    const joins = [() => back.enter(new BoardSnapshot(key, channel)), () => late.enter(stored(old))];
    if (order.endsWith('first')) joins.reverse();
    for (const join of joins) { await join(); await settle([back, late]); }
    same([back, late], []);
  }
});

test('forgetting an emptied board or wiping the device deletes its copy for good', async () => {
  installMemoryIdb();
  const key = await boardLocalKey(await hkdfKey(crypto.getRandomValues(new Uint8Array(32))));
  const channel = 'f'.repeat(64);
  const pause = () => new Promise((resolve) => setTimeout(resolve, 20));
  for (const forget of [() => clearLocalBoard(channel), async () => { await forgetLocalBoards(); allowLocalBoards(); }]) {
    const alice = client(new Set(), 'a');
    Object.assign(alice.scope, { keepsRecords: true, heldPass: undefined, roomPass: () => undefined, onForgotten: undefined });
    const page = run(['stopKeepingRecords', 'flushLocalBoardOnLeave'], alice.scope);
    alice.scope.snapshot = new BoardSnapshot(key, channel);
    alice.draw('secret');
    alice.clear();
    await pause();
    assert.ok(await loadLocalBoard(channel));
    void alice.scope.persistLocalBoard();
    page.stopKeepingRecords();
    await forget();
    page.flushLocalBoardOnLeave();
    await pause();
    assert.equal(await loadLocalBoard(channel), null);
  }
});

test('a board emptied while a save is running is saved once more', async () => {
  const alice = client(new Set(), 'a');
  const saves: Uint8Array[] = [];
  let release!: () => void;
  alice.draw('secret');
  alice.scope.snapshot = { follow: () => false, clear: async () => {}, save: (update: Uint8Array) => { saves.push(update); return new Promise<void>((resolve) => { release = resolve; }); } };
  const running = alice.scope.persistLocalBoard();
  alice.clear();
  assert.equal(saves.length, 1);
  release();
  await running;
  assert.equal(alice.scope.persistTimer, 1, 'the next save is scheduled');
  void alice.scope.persistLocalBoard();
  const reopened = new Y.Doc();
  Y.applyUpdate(reopened, saves[1]);
  assert.deepEqual([reopened.getMap('records').size, reopened.store.clients.size > 0], [0, true]);
});

test('someone who fills a joining member to the brim cannot keep what that member draws from newcomers', async () => {
  const relay = new Set<any>();
  const alice = client(relay, 'a');
  alice.scope.joiningUntil = Infinity;
  const spam = new Y.Doc();
  let k = 0;
  for (;;) {
    const before = Y.encodeStateVector(spam);
    const name = `shape:${String(k++).padStart(20, '0')}`;
    spam.getMap('records').set(name, 1);
    spam.getMap('records').delete(name);
    alice.scope.applyRemote(Y.encodeStateAsUpdate(spam, before), true);
    if (alice.scope.docLimit.refused) break;
  }
  const filled = alice.scope.docLimit.measure();
  assert.ok(filled > JOIN_LIMIT - 200 && filled <= JOIN_LIMIT, String(filled));
  alice.draw('hers', 1000);
  const carol = client(relay, 'c');
  await carol.open(null);
  await settle([alice, carol]);
  same([carol], ['hers']);
  assert.equal(carol.scope.boardUnsent, false);
  assert.equal(carol.scope.fullNotice, true);
  assert.ok(carol.scope.docLimit.measure() <= JOIN_LIMIT);
  assert.deepEqual([carol.scope.refetch.pending, carol.scope.refetchTimer], [true, undefined], 'what cannot fit is not fetched over and over');

  carol.draw('own', 1000);
  const dora = client(relay, 'e');
  alice.leave();
  await dora.open(null);
  await settle([carol, dora]);
  same([dora], ['hers', 'own']);

  const bob = client(relay, 'b');
  alice.rejoin();
  await settle([alice, bob]);
  assert.deepEqual(bob.shapes().includes('hers'), true, 'a reconnect brings the strokes to those who are there');
});
