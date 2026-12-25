import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { LINK_BACK_MS, LINK_GRACE_MS, watchLink, type LinkState } from '../src/lib/roomLink';

test('a blink of the connection says nothing, a loss and the return are said once', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const told: LinkState[] = [];
    const link = watchLink((state) => told.push(state));
    link.update('on');
    link.update('lost');
    mock.timers.tick(LINK_GRACE_MS - 1);
    link.update('on');
    mock.timers.tick(LINK_GRACE_MS * 5);
    assert.deepEqual(told, []);

    link.update('lost');
    mock.timers.tick(LINK_GRACE_MS);
    link.update('lost');
    assert.deepEqual(told, ['lost']);
    link.update('on');
    assert.deepEqual(told, ['lost', 'back']);
    mock.timers.tick(LINK_BACK_MS);
    assert.deepEqual(told, ['lost', 'back', 'on']);
  } finally {
    mock.timers.reset();
  }
});

test('being offline is said at once, and stays said until messages can leave', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const told: LinkState[] = [];
    const link = watchLink((state) => told.push(state));
    link.update('offline');
    link.update('lost');
    assert.deepEqual(told, ['offline', 'lost']);
    link.update('on');
    link.update('lost');
    link.update('on');
    mock.timers.tick(LINK_GRACE_MS + LINK_BACK_MS);
    assert.deepEqual(told, ['offline', 'lost', 'back', 'on'], 'a blink right after the return is not a loss');
    link.update('lost');
    link.stop();
    mock.timers.tick(LINK_GRACE_MS * 2);
    assert.equal(told.length, 4);
  } finally {
    mock.timers.reset();
  }
});
