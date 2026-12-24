import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as Y from 'yjs';
import { Store } from '@quickdrawjs/core';
import { compareEdition, nextEdition } from '../src/lib/whiteboardProtocol';
import { BOARD_ASSET_BYTES, assetBytes } from '../src/lib/whiteboardRecords';
import { SYNC_BACKUP_SLOTS, SYNC_BACKUP_STEP_MS, syncAnswerDelay } from '../src/lib/whiteboardSyncElection';
import {
  BoardDocLimit, BoardRefetch, BoardSyncQueue, DOC_PART_BYTES, DocPartAssembler, admittedAsset, admittedShape, guardBoardDoc, mergeBoardImport, ownBoardContent, rebuiltBoard, splitDocUpdate,
} from '../src/lib/whiteboardSync';

const text = readFileSync(new URL('../src/components/tools/Whiteboard.svelte', import.meta.url), 'utf8');
const source = ts.createSourceFile('board.ts', /<script lang="ts">([\s\S]*?)<\/script>/.exec(text)![1], ts.ScriptTarget.ES2022, true);
const NAMES = [
  'setupYjs', 'openDoc', 'applyRemote', 'startOver', 'correctOlderBoard', 'scheduleRefetch', 'noteBoardSize', 'noteBoardFull', 'docHasContent', 'scheduleLocalPersist', 'clearAll',
  'scheduleFlush', 'flushToDoc', 'shareAsset', 'releaseAsset', 'boardAssetBytes', 'toAssetRecord', 'fromAssetRecord', 'dropRefusedImages', 'queueDocUpdate', 'sendDocUpdate', 'docParts',
];
const code = source.statements.filter((node) => ts.isFunctionDeclaration(node) && NAMES.includes(node.name?.text ?? '')).map((node) => node.getText(source));
assert.equal(code.length, NAMES.length);
const js = ts.transpileModule(code.join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

const LIMIT = 60_000;
class SmallLimit extends BoardDocLimit {
  constructor(doc: Y.Doc) { super(doc, LIMIT); }
}

type Client = ReturnType<typeof client>;

/** Whiteboard.svelte without its canvas, connected through `relay`, which passes documents on in order. */
function client(relay: Set<any>, id: string) {
  const store = new Store();
  const scope: Record<string, any> = {
    Y, BoardDocLimit: SmallLimit, guardBoardDoc, admittedShape, admittedAsset, assetBytes, compareEdition, nextEdition, mergeBoardImport, ownBoardContent, rebuiltBoard, splitDocUpdate, syncAnswerDelay,
    SYNC_BACKUP_SLOTS, SYNC_BACKUP_STEP_MS, DOC_PART_BYTES, BOARD_ASSET_BYTES, BOARD_DOC_MAX_BYTES: LIMIT, RATE_MAX_MESSAGES: 1e9, RATE_MAX_BYTES: 1e12, RATE_DOC_HEADROOM: 0, DOC_FLUSH_MS: 1e6, CORRECTION_MS: 30_000,
    LOCAL_ORIGIN: 'local', IMPORT_ORIGIN: 'import', RESTORE_ORIGIN: 'local-restore', PRUNE_ORIGIN: 'prune',
    store, editor: { clearBoard: () => store.clear(), fitContent() {} }, dirty: new Set(), flushTimer: 1, pendingFit: false, snapshot: null, destroyed: false, persistTimer: null, persistingLocal: false, persistAgain: false,
    ydoc: undefined, yrecords: undefined, yassets: undefined, ychat: undefined, docLimit: undefined, boardEdition: '', sendFloor: '', stopStoreListener: undefined, entryCount: 0,
    boardFull: false, fullNotice: false, refetch: new BoardRefetch(), refetchTimer: undefined, correctedAt: 0, docQueue: Promise.resolve(), assembler: new DocPartAssembler(),
    rateUsage: () => ({ count: 0, bytes: 0 }), showNotice() {}, boardFullText: () => 'full', boardFullNotice() {}, refreshSavedChat() {}, focusBoard() {}, peers: { left: () => false },
    cryptoKey: {}, verified: true, ws: {}, onlineUsers: [], myConnId: id, menuOpen: false, appMode: false, onHaptic: undefined, pendingClear: null, clearConfirmOpen: false, needsPassword: false, roomFull: false, lockedOut: false,
    genId: () => id, clearTimeout: () => {}, setTimeout: () => 1,
    sendDocEnvelope: async (_kind: string, bytes: Uint8Array, edition: string) => {
      if (scope.ws) for (const other of relay) if (other !== scope && other.ws) other.applyRemote(id, bytes, edition);
    },
  };
  scope.boardSync = new BoardSyncQueue((task) => { scope.docQueue = scope.docQueue.then(task); }, async () => {
    scope.flushToDoc();
    await scope.sendDocUpdate(Y.encodeStateAsUpdate(scope.ydoc));
  });
  Object.assign(scope, new Function('scope', `with (scope) { {\n${js}\nreturn { ${NAMES.join(', ')} };\n} }`)(scope));
  scope.setupYjs();
  relay.add(scope);
  return {
    scope,
    draw: (name: string, size = 10) => {
      store.put({ id: `shape:${name}`, typeName: 'shape', type: 'text', x: 0, y: 0, rot: 0, z: 1, props: { text: 'x'.repeat(size), color: 'black', size: 'm' } } as any);
      scope.flushToDoc(true);
    },
    clear: () => { scope.clearAll(); scope.pendingClear?.(); scope.pendingClear = null; },
    sync: () => scope.boardSync.request(''),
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
    assert.equal(scope.boardEdition, clients[0].scope.boardEdition);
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

test('clearing a board filled up with deleted entries makes it usable again for everyone', async () => {
  const relay = new Set<any>();
  const [alice, bob, carol] = ['a', 'b', 'c'].map((id) => client(relay, id));
  const all = [alice, bob, carol];
  alice.draw('one');
  bob.draw('two');
  await settle(all);
  same(all, ['one', 'two']);
  for (const each of all) fill(each);
  alice.draw('big', 5000);
  await settle(all);
  assert.deepEqual(bob.shapes(), ['one', 'two']);
  assert.equal(bob.scope.fullNotice, true);

  bob.clear();
  await settle(all);
  // Bob never got to see it, so clearing did not delete it, and now it reaches everyone.
  same(all, ['big']);
  assert.notEqual(alice.scope.boardEdition, '');
  for (const each of all) assert.ok(each.scope.docLimit.measure() < 6000);
  alice.draw('after', 9000);
  carol.draw('too');
  await settle(all);
  same(all, ['after', 'big', 'too']);
  bob.scope.store.undo();
  bob.scope.flushToDoc(true);
  await settle(all);
  same(all, ['after', 'big', 'one', 'too', 'two']);
});

test('an ordinary clear keeps the document and with it what others draw at the same moment', async () => {
  const relay = new Set<any>();
  const [alice, bob] = ['a', 'b'].map((id) => client(relay, id));
  alice.draw('old');
  await settle([alice, bob]);
  alice.clear();
  bob.draw('new');
  await settle([alice, bob]);
  same([alice, bob], ['new']);
  assert.equal(alice.scope.boardEdition, '');
});

test('nobody is left on the older document: late strokes move along, returning members switch', async () => {
  const relay = new Set<any>();
  const [alice, bob, carol] = ['a', 'b', 'c'].map((id) => client(relay, id));
  const all = [alice, bob, carol];
  alice.draw('old');
  await settle(all);
  carol.scope.ws = null;
  for (const each of all) fill(each);
  alice.draw('big', 5000);
  await settle(all);

  bob.draw('late');
  bob.clear();
  alice.draw('meanwhile');
  await settle(all);
  same([alice, bob], ['big', 'meanwhile']);

  carol.draw('offline');
  await settle(all);
  carol.scope.ws = {};
  carol.sync();
  await settle(all);
  same(all, ['big', 'meanwhile', 'offline']);
});

test('members who clear at the same time end up on one board', async () => {
  const relay = new Set<any>();
  const [alice, bob] = ['a', 'b'].map((id) => client(relay, id));
  for (const each of [alice, bob]) { fill(each); each.scope.boardFull = true; }
  alice.clear();
  bob.clear();
  alice.draw('a');
  bob.draw('b');
  await settle([alice, bob]);
  same([alice, bob], ['a', 'b']);
});

test('a broken update under a newer edition does not take own drawings away', async () => {
  const relay = new Set<any>();
  const [alice, bob] = ['a', 'b'].map((id) => client(relay, id));
  alice.draw('mine');
  await settle([alice, bob]);
  const edition = nextEdition('');
  for (const each of [alice, bob]) each.scope.applyRemote('m', new Uint8Array([9, 9, 9]), edition);
  await settle([alice, bob]);
  same([alice, bob], ['mine']);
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
