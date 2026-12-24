import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { beginWipeEpoch, endWipeEpoch, isWipeInProgress } from '../src/lib/appWipe';
import { loadNotifyPref, saveNotifyPref } from '../src/lib/chatAttention';
import { dropWithdrawal, forgetPushSubscriptionForRoom, loadPushRevocationInfo, storePushRevocationInfo } from '../src/lib/pushClient';
import { roomSecret } from '../src/lib/roomAccess';
import { forgetRoom, type RoomEntry } from '../src/lib/roomVault';
import { generateVapidKeys } from '../src/lib/webPush';
import Chat from '../party/chat';

const PASSWORD = 'correct horse battery staple';
const MUTE = 'encrypt.click:chat-push-mute:alpha';
const mine = { endpoint: 'https://fcm.googleapis.com/fcm/send/device', tag: 'D'.repeat(22) };
const theirs = { endpoint: 'https://fcm.googleapis.com/fcm/send/other', tag: 'X'.repeat(22) };
const room: RoomEntry = { id: 'chat:alpha', kind: 'chat', roomId: 'alpha', mode: 'live', label: 'Alpha', createdAt: 1, lastSeen: 1 };

const originals = new Map<string, PropertyDescriptor | undefined>();
function install(name: string, value: unknown) {
  if (!originals.has(name)) originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

function memoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  };
}

type Relay = Awaited<ReturnType<typeof startRelay>>;
let relay: Relay;
let online = true;

/** The real room server behind a WebSocket that speaks to it in memory, with one member left in the room. */
async function startRelay() {
  const vapid = await generateVapidKeys();
  const rooms = new Map<string, ReturnType<typeof open>>();
  const frames: any[] = [];
  function open(name: string) {
    const connections: any[] = [];
    const stored = new Map<string, unknown>();
    const server = new Chat({
      name,
      env: { VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey },
      getConnections: () => connections.values(),
      storage: {
        get: async (key: string) => stored.get(key), put: async (key: string, value: unknown) => { stored.set(key, value); },
        delete: async (key: string) => stored.delete(key), list: async () => new Map(), deleteAll: async () => stored.clear(),
        setAlarm: async () => {}, deleteAlarm: async () => {},
      },
    } as any);
    const connect = (receive: (message: string) => void = () => {}, closed: (code: number) => void = () => {}) => {
      const leave = () => {
        if (!connections.includes(conn)) return;
        connections.splice(connections.indexOf(conn), 1);
        server.onClose(conn);
      };
      const conn: any = {
        id: crypto.randomUUID(), state: null as unknown,
        setState(value: unknown) { this.state = value; }, send: receive,
        close(code: number) { leave(); closed(code); },
      };
      connections.push(conn);
      server.onConnect(conn);
      return { send: (message: unknown) => server.onMessage(typeof message === 'string' ? message : JSON.stringify(message), conn), leave };
    };
    return { stored, connect };
  }
  const at = (name: string) => rooms.get(name) ?? rooms.set(name, open(name)).get(name)!;

  class Socket extends EventTarget {
    static OPEN = 1;
    readyState = 0;
    binaryType = 'blob';
    private link: ReturnType<ReturnType<typeof open>['connect']> | null = null;
    constructor(url: string | URL) {
      super();
      const channel = new URL(url).pathname.split('/').at(-1)!;
      setTimeout(() => {
        if (!online) return this.end(1006);
        this.readyState = 1;
        this.dispatchEvent(new Event('open'));
        this.link = at(channel).connect(
          (data) => setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data })), 0),
          (code) => this.end(code),
        );
      }, 0);
    }
    private end(code: number) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.dispatchEvent(Object.assign(new Event('close'), { code, reason: '', wasClean: true }));
    }
    send(message: string) { frames.push(JSON.parse(message)); void this.link?.send(message); }
    close(code = 1000) { this.link?.leave(); this.end(code); }
  }

  const { token, channel } = await roomSecret(PASSWORD, 'alpha', 'chat');
  const join = { type: 'join', token, config: { mode: 'live', authMode: 'password', createdAt: 1, v: 3 } };
  const heard: any[] = [];
  const member = at(channel).connect((data) => heard.push(JSON.parse(data)));
  await member.send(join);
  await member.send({ type: 'push-subscribe', ...theirs });
  const device = at(channel).connect();
  await device.send(join);
  await device.send({ type: 'push-subscribe', ...mine });
  device.leave();
  heard.length = 0;
  const targets = () => (at(channel).stored.get('push-endpoints') as { endpoint: string }[]).map((item) => item.endpoint);
  assert.equal(targets().length, 2);
  return { Socket, frames, heard, member, targets, rooms, channel };
}

beforeEach(async () => {
  online = true;
  relay = await startRelay();
  install('WebSocket', relay.Socket);
  install('localStorage', memoryStorage());
  install('sessionStorage', memoryStorage());
  install('location', { host: 'app.test', protocol: 'https:' });
  install('navigator', {});
  storePushRevocationInfo('alpha', mine);
  saveNotifyPref(localStorage, 'alpha', true);
  localStorage.setItem('encrypt.click:chat-push-tag:alpha', mine.tag);
  saveNotifyPref(localStorage, 'other', true);
  localStorage.setItem('encrypt.click:chat-push-tag:other', 'O'.repeat(22));
});

afterEach(() => {
  relay.member.leave();
  if (isWipeInProgress()) endWipeEpoch();
  for (const [name, before] of originals) {
    if (before) Object.defineProperty(globalThis, name, before);
    else Reflect.deleteProperty(globalThis, name);
  }
  originals.clear();
});

test('forgetting a room that shares its subscription withdraws the registration, also from a locked room', async () => {
  for (const locked of [false, true]) {
    if (locked) {
      await relay.member.send({ type: 'push-subscribe', ...theirs });
      await relay.member.send({ type: 'lock' });
      relay.heard.length = 0;
    }
    const { pushEnded } = await forgetRoom(room, PASSWORD);
    assert.equal(await pushEnded, true);
    assert.deepEqual(relay.targets(), [theirs.endpoint]);
    assert.deepEqual(relay.frames.map((frame) => frame.type), ['push-unsubscribe']);
    assert.deepEqual(relay.heard, [], 'the other members see nobody come or go');
    assert.equal(localStorage.getItem(MUTE), null);
    assert.equal(loadNotifyPref(localStorage, 'alpha'), false);
    relay.member.leave();
    relay = await startRelay();
    install('WebSocket', relay.Socket);
    storePushRevocationInfo('alpha', mine);
    saveNotifyPref(localStorage, 'alpha', true);
  }
});

test('the password this tab joined with is enough', async () => {
  sessionStorage.setItem('chat-pw:alpha', PASSWORD);
  assert.equal(await (await forgetRoom(room)).pushEnded, true);
  assert.deepEqual(relay.targets(), [theirs.endpoint]);
});

test('a withdrawal that did not reach the relay is reported and kept for the next visit', async () => {
  assert.equal(await (await forgetRoom(room)).pushEnded, false);
  assert.equal(relay.targets().length, 2);
  assert.deepEqual(JSON.parse(localStorage.getItem(MUTE)!), mine);

  assert.equal(await (await forgetRoom(room, 'a password the room no longer uses')).pushEnded, false, 'still pending the second time');
  for (const [name, { stored }] of relay.rooms) if (name !== relay.channel) assert.equal(stored.size, 0, 'a wrong password must not create a room');

  online = false;
  assert.equal(await (await forgetRoom(room, PASSWORD)).pushEnded, false);
  assert.deepEqual(JSON.parse(localStorage.getItem(MUTE)!), mine);
  online = true;
  assert.equal(await (await forgetRoom(room, PASSWORD)).pushEnded, true);
  assert.deepEqual(relay.targets(), [theirs.endpoint]);
  assert.equal(localStorage.getItem(MUTE), null);
  assert.equal(await (await forgetRoom(room)).pushEnded, true, 'nothing is left to withdraw');
});

test('a registration on record is withdrawn or reported although notifications are off', async () => {
  saveNotifyPref(localStorage, 'alpha', false);
  assert.equal(await (await forgetRoom(room)).pushEnded, false);
  assert.deepEqual(JSON.parse(localStorage.getItem(MUTE)!), mine);
  assert.equal(relay.targets().length, 2);

  const again = { endpoint: mine.endpoint, tag: 'E'.repeat(22) };
  storePushRevocationInfo('alpha', again);
  assert.equal(await (await forgetRoom(room)).pushEnded, false);
  assert.deepEqual(JSON.parse(localStorage.getItem(MUTE)!), again, 'the latest registration is the one to withdraw');

  storePushRevocationInfo('alpha', mine);
  assert.equal(await (await forgetRoom(room, PASSWORD)).pushEnded, true);
  assert.deepEqual(relay.targets(), [theirs.endpoint]);
  assert.equal(localStorage.getItem(MUTE), null);
  assert.equal(loadPushRevocationInfo('alpha'), null);
});

test('the record of a registration is never missing while a room is being forgotten', async () => {
  let atCache: string | null = null;
  install('caches', { open: async () => { atCache = localStorage.getItem(MUTE); throw new Error('no cache'); } });
  await forgetPushSubscriptionForRoom('alpha');
  assert.deepEqual(JSON.parse(atCache!), mine, 'a tab closed here can still withdraw later');
  assert.equal(loadPushRevocationInfo('alpha'), null);
});

test('a full storage keeps the old record until the relay confirms', async () => {
  const { setItem } = localStorage;
  localStorage.setItem = () => { throw new Error('quota'); };
  assert.equal(await (await forgetRoom(room)).pushEnded, false);
  assert.deepEqual(loadPushRevocationInfo('alpha'), mine);
  assert.equal(await (await forgetRoom(room, PASSWORD)).pushEnded, true);
  assert.equal(loadPushRevocationInfo('alpha'), null);
  localStorage.setItem = setItem;
});

test('a confirmation leaves the record of a newer registration alone', async () => {
  const { pushEnded } = await forgetRoom(room, PASSWORD);
  const newer = { endpoint: mine.endpoint, tag: 'E'.repeat(22) };
  storePushRevocationInfo('alpha', newer);
  assert.equal(await pushEnded, true);
  assert.equal(localStorage.getItem(MUTE), null);
  assert.deepEqual(loadPushRevocationInfo('alpha'), newer);
});

test('no warning for a room whose mute was confirmed, or whose subscription is gone', async () => {
  saveNotifyPref(localStorage, 'alpha', false);
  dropWithdrawal('alpha', { tag: mine.tag });
  assert.equal(await (await forgetRoom(room)).pushEnded, true);

  storePushRevocationInfo('alpha', mine);
  saveNotifyPref(localStorage, 'alpha', true);
  saveNotifyPref(localStorage, 'other', false);
  install('caches', { open: async () => ({ keys: async () => [] }) });
  assert.equal(await (await forgetRoom(room)).pushEnded, true, 'the browser subscription itself was dropped');
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(localStorage.getItem(MUTE), null);
});

test('a wipe that starts during a withdrawal stops it without leaving a record', async () => {
  const { pushEnded } = await forgetRoom(room, PASSWORD);
  localStorage.clear();
  beginWipeEpoch();
  assert.equal(await pushEnded, false);
  assert.equal(localStorage.length, 0);
  assert.equal(relay.frames.length, 0);
});

function component(path: string, names: string[], state: Record<string, unknown>) {
  const text = readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const code = names.map((name) => new RegExp(`^  (?:async )?function ${name}\\([\\s\\S]*?^  \\}$`, 'm').exec(text)![0]).join('\n');
  const scope = createContext({ dict: {}, t: (_: unknown, key: string) => key, tApp: (_: unknown, key: string) => key, tick: async () => {}, headingEl: null, forgetRoom, ...state }) as Record<string, any>;
  runInContext(transformSync(code, { loader: 'ts' }).code, scope);
  return scope;
}

async function until(done: () => boolean) {
  for (let i = 0; i < 400 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(done());
}

test('the room list withdraws, and warns only when it could not', async () => {
  const list = component('../src/components/tools/MyRooms.svelte', ['forget'], { rooms: [room], notice: '', error: 'old', confirming: room.id });
  await list.forget(room);
  assert.equal(list.rooms.length, 0);
  await until(() => list.error !== '');
  assert.deepEqual([list.notice, list.error], ['', 'rooms.forgottenPushLeft']);

  sessionStorage.setItem('chat-pw:alpha', PASSWORD);
  list.rooms = [room];
  await list.forget(room);
  await until(() => relay.targets().length === 1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual([list.notice, list.error], ['rooms.forgotten', '']);
});

test('the save dialog mutes the open chat first, then withdraws with the password of the room', async () => {
  const order: string[] = [];
  const dialog = component('../src/components/tools/SaveRoomButton.svelte', ['forget'], {
    entry: room, busy: false, message: '', tone: 'ok', variant: 'icon', password: ` ${PASSWORD} `,
    onforget: async () => { order.push(localStorage.getItem('encrypt.click:chat-push-tag:alpha') ? 'muted with its tag' : 'muted too late'); },
  });
  await dialog.forget();
  assert.deepEqual(order, ['muted with its tag']);
  assert.deepEqual([dialog.entry, dialog.busy, dialog.message, dialog.tone], [null, false, 'rooms.forgotten', 'ok']);
  await until(() => relay.targets().length === 1);

  storePushRevocationInfo('alpha', mine);
  saveNotifyPref(localStorage, 'alpha', true);
  Object.assign(dialog, { entry: room, password: '', onforget: undefined });
  await dialog.forget();
  await until(() => dialog.tone === 'warn');
  assert.equal(dialog.message, 'rooms.forgottenPushLeft');
});

test('the save dialog tells the open room when it is saved again or could not be forgotten', async () => {
  let told = 0;
  let stored: RoomEntry | null = room;
  const results: Record<string, [string, string]> = { saved: ['a', 'ok'], cancelled: ['b', 'warn'] };
  const dialog = component('../src/components/tools/SaveRoomButton.svelte', ['save', 'forget'], {
    entry: room, busy: false, message: '', tone: 'ok', variant: 'icon', password: '', kind: 'chat', roomId: 'alpha', mode: 'live', label: 'Alpha', secret: null, host: '', MESSAGES: results,
    onforget: undefined, onsaved: () => { told++; }, forgetRoom: async () => { throw new Error('blocked'); },
    saveRoom: async () => 'saved', getRoom: async () => stored, vaultState: async () => 'names',
  });
  await dialog.forget();
  assert.deepEqual([told, dialog.entry, dialog.tone], [1, room, 'error']);
  await dialog.save(false);
  assert.equal(told, 2);
  stored = null;
  dialog.saveRoom = async () => 'cancelled';
  await dialog.save(false);
  assert.equal(told, 2, 'a room that is not saved stays forgotten');
});

test('a mute that never had a registration leaves no trace of a forgotten room', async () => {
  localStorage.removeItem('encrypt.click:chat-push-revoke:alpha');
  localStorage.setItem(MUTE, JSON.stringify({ tag: mine.tag }));
  assert.equal(await (await forgetRoom(room, PASSWORD)).pushEnded, true);
  assert.equal(localStorage.getItem(MUTE), null);
});
