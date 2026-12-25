import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GROUP_GAP_MS, dayLabel, layoutThread, nameList, needsNames, sendState, timeLeft, type ThreadRow } from '../src/lib/chatThread';

const NOON = new Date(2026, 5, 10, 12).getTime();
let n = 0;
const said = (pk: string, time = NOON, extra: Partial<ThreadRow> = {}): ThreadRow => ({ id: `m${n++}`, sender: pk, pk, mine: pk === 'me', time, ...extra });
const notice = (kind: string, who: string, time = NOON): ThreadRow => ({ id: `n${n++}`, sender: '', mine: false, time, pk: who, notice: { kind, who, key: who }, about: { name: who } });
const layout = (rows: ThreadRow[], options = {}) => layoutThread(rows, { me: 'me', now: NOON, ...options });
const ends = (rows: ThreadRow[], options = {}) => layout(rows, options).map(({ start, end }) => `${start ? '[' : ''}${end ? ']' : ''}`);

test('messages of one person form a group until somebody else speaks, a notice comes or five minutes pass', () => {
  assert.deepEqual(ends([said('a'), said('a'), said('a'), said('me'), said('a')]), ['[', '', ']', '[]', '[]']);
  assert.deepEqual(ends([said('a'), notice('left', 'b'), said('a')]), ['[]', '[]', '[]']);
  assert.deepEqual(ends([said('a'), said('a', NOON + GROUP_GAP_MS)]), ['[]', '[]']);
  assert.deepEqual(ends([said('a'), said('a', NOON, { sender: 'renamed' })]), ['[]', '[]'], 'a new name is shown');
});

test('nobody is told about themselves, and that line does not split a group', () => {
  const spots = layout([said('a'), notice('joined', 'me'), said('a'), notice('renamed', 'me')]);
  assert.deepEqual(spots.map((spot) => spot.hidden), [false, true, false, false]);
  assert.equal(spots[2].start, false);
});

test('arrivals in a row share one line, a flagged name keeps its own', () => {
  const rows = [notice('joined', 'a'), notice('joined', 'me'), notice('joined', 'b'), notice('joined', 'a'), notice('left', 'b')];
  const spots = layout(rows);
  assert.deepEqual(spots.map((spot) => spot.hidden), [false, true, true, true, false]);
  assert.deepEqual(spots[0].notices.map((row) => row.about?.name), ['a', 'b']);
  assert.deepEqual(layout(rows, { alone: (row: ThreadRow) => row.notice?.who === 'b' }).map((spot) => spot.hidden), [false, true, false, false, false]);
});

test('a day line stands before every new day, and not in a talk that is only from today', () => {
  const yesterday = NOON - 86_400_000;
  assert.deepEqual(layout([said('a'), said('a')]).map((spot) => spot.day), [false, false]);
  assert.deepEqual(layout([said('a', yesterday), said('a', yesterday), said('a')]).map((spot) => spot.day), [true, false, true]);
  assert.equal(dayLabel(NOON, 'cs', NOON), 'Dnes');
  assert.equal(dayLabel(yesterday, 'en', NOON), 'Yesterday');
  assert.match(dayLabel(NOON - 5 * 86_400_000, 'en', NOON), /Friday/);
});

test('the line for what is new moves on to the first row that is drawn', () => {
  const rows = [said('a'), notice('joined', 'me'), said('a')];
  assert.deepEqual(layout(rows, { freshFrom: rows[1].id }).map((spot) => spot.fresh), [false, false, true]);
  assert.equal(layout(rows, { freshFrom: rows[2].id })[2].start, true);
});

test('names are written out only when there is somebody to tell apart', () => {
  assert.equal(needsNames([said('a'), said('me')], 'me', ['a', 'me'], 2), false);
  assert.equal(needsNames([said('a'), said('b')], 'me', [], 2), true);
  assert.equal(needsNames([said('a')], 'me', ['b'], 2), true);
  assert.equal(needsNames([], 'me', [], 3), true);
});

test('the time left is one unit of at most three characters, with seconds only in the last minute', () => {
  for (const [seconds, label] of [[86400, '24h'], [3600, '1h'], [3599.2, '1h'], [3540, '59m'], [60.4, '2m'], [60, '1m'], [59.4, '1m'], [58.9, '59'], [0.2, '1'], [0, '0']] as const) assert.equal(timeLeft(seconds).label, label, String(seconds));
  for (let s = 0; s <= 86400; s += 7) assert.ok(timeLeft(s).label.length <= 3, String(s));
  assert.equal(timeLeft(61).running, false);
  assert.equal(timeLeft(12).running, true);
});

test('a message waits from its first moment while the connection is gone', () => {
  assert.equal(sendState({ unacked: true }, true), 'sending');
  assert.equal(sendState({ unacked: true }, false), 'waiting');
  assert.equal(sendState({ unacked: true, slow: true }, true), 'waiting');
  assert.equal(sendState({ pending: true }, true), 'waiting');
  assert.equal(sendState({ failed: true, pending: true }, true), 'failed');
  assert.equal(sendState({}, false), 'sent');
});

test('names are joined in the language of the page', () => {
  assert.equal(nameList(['Quick Crow', 'Bright Eagle'], 'en'), 'Quick Crow and Bright Eagle');
  assert.equal(nameList(['Rychlý Havran', 'Jasný Orel'], 'cs'), 'Rychlý Havran a\u00a0Jasný Orel');
});
