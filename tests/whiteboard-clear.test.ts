import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as Y from 'yjs';
import { Store } from '@quickdrawjs/core';
import { BOARD_ASSET_BYTES, assetBytes } from '../src/lib/whiteboardRecords';
import { syncAnswerDelay } from '../src/lib/whiteboardSyncElection';
import {
  BoardDocLimit, BoardRefetch, BoardSnapshot, BoardSyncQueue, DocPartAssembler, MAX_DOC_PARTS, admittedAsset, admittedShape, guardBoardDoc, liveBoard, mergeBoardImport, readBoardImport, splitDocUpdate,
} from '../src/lib/whiteboardSync';

const text = readFileSync(new URL('../src/components/tools/Whiteboard.svelte', import.meta.url), 'utf8');
const source = ts.createSourceFile('board.ts', /<script lang="ts">([\s\S]*?)<\/script>/.exec(text)![1], ts.ScriptTarget.ES2022, true);
const NAMES = [
  'setupYjs', 'openDoc', 'applyRemote', 'restoreLocalBoard', 'boardHasContent', 'docUsed', 'scheduleSyncAnswer', 'scheduleRefetch', 'noteBoardSize', 'noteBoardFull', 'markFull', 'boardFullText', 'megabytes', 'docHasContent', 'captureLocalUpdate', 'persistLocalBoard', 'exportBoard', 'scheduleLocalPersist', 'clearAll',
  'scheduleFlush', 'flushToDoc', 'shareAsset', 'releaseAsset', 'boardAssetBytes', 'toAssetRecord', 'fromAssetRecord', 'dropRefusedImages', 'queueDocUpdate', 'sendDocUpdate', 'docParts', 'enterBoard',
];
const code = source.statements.filter((node) => ts.isFunctionDeclaration(node) && NAMES.includes(node.name?.text ?? '')).map((node) => node.getText(source));
assert.equal(code.length, NAMES.length);
const js = ts.transpileModule(code.join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

const PART = 900;
const LIMIT = 64 * PART;
const SYNC_LIMIT = MAX_DOC_PARTS * PART;
class SmallLimit extends BoardDocLimit {
  constructor(doc: Y.Doc) { super(doc, LIMIT); }
}

type Client = ReturnType<typeof client>;

/** Whiteboard.svelte without its canvas, connected through `relay`, which passes documents on in order. */
function client(relay: Set<any>, id: string) {
  const store = new Store();
  const scope: Record<string, any> = {
    Y, BoardDocLimit: SmallLimit, guardBoardDoc, admittedShape, admittedAsset, assetBytes, liveBoard, mergeBoardImport, splitDocUpdate: (update: Uint8Array) => splitDocUpdate(update, PART),
    syncAnswerDelay: (...args: Parameters<typeof syncAnswerDelay>) => (syncAnswerDelay(...args) === null ? null : 0), DOC_PART_BYTES: PART, BOARD_ASSET_BYTES, BOARD_DOC_MAX_BYTES: LIMIT, BOARD_SYNC_MAX_BYTES: SYNC_LIMIT, RATE_MAX_MESSAGES: 1e9, RATE_MAX_BYTES: 1e12, RATE_DOC_HEADROOM: 0, DOC_FLUSH_MS: 1e6, LOCAL_PERSIST_MS: 1e6, BOARD_BACKUP_MAX_BYTES: SYNC_LIMIT, dict: {}, t: (_: unknown, key: string) => key, roomId: 'team',
    LOCAL_ORIGIN: 'local', IMPORT_ORIGIN: 'import', RESTORE_ORIGIN: 'local-restore', PRUNE_ORIGIN: 'prune',
    store, editor: { clearBoard: () => store.clear(), fitContent() {} }, dirty: new Set(), flushTimer: 1, pendingFit: false, snapshot: null, destroyed: false, persistTimer: null, persistingLocal: false, persistAgain: false,
    ydoc: undefined, yrecords: undefined, yassets: undefined, ychat: undefined, docLimit: undefined, stopStoreListener: undefined, entryCount: 0,
    boardFull: false, boardSpent: false, fullNotice: false, boardUnsent: false, joiningUntil: 0, serverPresence: 2, verifying: false, refetch: new BoardRefetch(), refetchTimer: undefined, docQueue: Promise.resolve(), assembler: new DocPartAssembler(),
    rateUsage: () => ({ count: 0, bytes: 0 }), showNotice() {}, boardFullNotice() {}, refreshSavedChat() {}, focusBoard() {}, peers: { left: () => false },
    cryptoKey: {}, verified: true, ws: {}, onlineUsers: [], myConnId: id, menuOpen: false, appMode: false, onHaptic: undefined, pendingClear: null, clearConfirmOpen: false, needsPassword: false, roomFull: false, lockedOut: false,
    genId: () => id, clearTimeout: () => {}, setTimeout: () => 1,
    sent: 0,
    receive: (kind: string, bytes: Uint8Array, from: string) => {
      if (kind === 'doc') return scope.applyRemote(bytes);
      const result = scope.assembler.accept(from, bytes);
      if (result?.update) scope.applyRemote(result.update, true);
    },
    sendDocEnvelope: async (kind: string, bytes: Uint8Array, to?: string) => {
      if (!scope.ws) return;
      if (kind === 'doc' || !(bytes[9] | bytes[10])) scope.sent++;
      for (const other of relay) if (other !== scope && other.ws && (!to || other.myConnId === to)) other.receive(kind, bytes, id);
    },
  };
  scope.boardSync = new BoardSyncQueue((task) => { scope.docQueue = scope.docQueue.then(task); }, async (to) => {
    scope.flushToDoc();
    await scope.sendDocUpdate(Y.encodeStateAsUpdate(scope.ydoc), to || undefined);
  });
  Object.assign(scope, new Function('scope', `with (scope) { {\n${js}\nreturn { ${NAMES.join(', ')} };\n} }`)(scope));
  scope.setupYjs();
  relay.add(scope);
  const answered = () => { for (const other of relay) if (other !== scope && other.ws) other.scheduleSyncAnswer(id); };
  return {
    scope,
    draw: (name: string, size = 10) => {
      store.put({ id: `shape:${name}`, typeName: 'shape', type: 'text', x: 0, y: 0, rot: 0, z: 1, props: { text: 'x'.repeat(size), color: 'black', size: 'm' } } as any);
      scope.flushToDoc(true);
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
      scope.snapshot = { load: async () => copy, follow: () => false, invalidate() {} };
      scope.joiningUntil = Infinity;
      await scope.restoreLocalBoard();
      answered();
    },
    shapes: () => [...scope.yrecords.keys()].map((key: string) => key.slice(6)).sort(),
  };
}

async function settle(clients: Client[]) {
  for (let i = 0; i < 20; i++) await Promise.all(clients.map(({ scope }) => scope.docQueue.then(() => new Promise((resolve) => setImmediate(resolve)))));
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
  source.draw('extra', 5000);
  const board = Y.encodeStateAsUpdate(source.scope.ydoc);
  assert.ok(board.length > LIMIT && board.length < SYNC_LIMIT);
  settled.scope.applyRemote(board, true);
  assert.deepEqual(settled.shapes(), []);
  joining.scope.applyRemote(board);
  assert.deepEqual(joining.shapes(), []);
  joining.scope.applyRemote(board, true);
  assert.deepEqual(joining.shapes(), ['extra']);
  assert.match(text, /resetMembership\(\);\s+joiningUntil = Date\.now\(\) \+ JOIN_SYNC_MS;/);
  assert.match(text, /if \(result\.update\) applyRemote\(result\.update, true\);/);
});

test('a first join with a restored copy brings that copy to the others, together with edits of it', async () => {
  const earlier = client(new Set(), 'd1');
  earlier.draw('v');
  const copy = Y.encodeStateAsUpdate(earlier.scope.ydoc);

  const relay = new Set<any>();
  const [alice, bob] = ['a', 'b'].map((id) => client(relay, id));
  alice.draw('one');
  await settle([alice, bob]);
  const dave = client(relay, 'd2');
  Object.assign(dave.scope, { verified: false, verifying: true });
  await dave.open(copy);
  dave.scope.enterBoard();
  assert.deepEqual([dave.scope.verified, dave.scope.verifying], [true, false]);
  dave.draw('v', 20);
  dave.draw('new');
  await settle([alice, bob, dave]);
  same([alice, bob, dave], ['new', 'one', 'v']);
  assert.equal(alice.scope.yrecords.get('shape:v').props.text.length, 20);
  assert.equal(alice.scope.ydoc.store.pendingStructs, null);

  const sent = () => [alice, bob, dave].reduce((sum, { scope }) => sum + scope.sent, 0);
  const before = sent();
  dave.scope.enterBoard();
  for (const id of ['fresh', 'alone']) {
    const empty = client(relay, id);
    Object.assign(empty.scope, { verified: false, verifying: true });
    if (id === 'alone') { empty.scope.serverPresence = 1; empty.draw('x'); }
    await settle([empty]);
    empty.scope.enterBoard();
    await settle([alice, bob, dave, empty]);
    assert.equal(empty.scope.sent, 0, 'nothing to send, or nobody to send it to');
  }
  assert.equal(sent(), before);
  assert.equal(text.match(/verified = true;/g)?.length, 1, 'every way into the board passes the same place');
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
