const { test } = require('node:test');
const assert = require('node:assert');
const { createSyncEngine } = require('../src/lib/sync');
const { mergeInto, normalize } = require('../src/lib/logic');

const raw = (id, over = {}) => ({
  id,
  account_id: 'acc_1',
  occurred_at: '2026-10-01T00:00:00Z',
  direction: 'debit',
  amount_minor: 1000,
  currency: 'INR',
  merchant: 'TEST',
  category: 'FOOD',
  status: 'POSTED',
  updated_at: '2026-10-01T01:00:00Z',
  ...over,
});
const current = () => ({
  txns: [normalize(raw('old'))],
  accounts: [{ id: 'acc_1', nickname: 'Main' }],
  syncToken: 'token-old',
  syncedAt: 1,
  generation: 1,
});

test('racing syncs share one in-flight operation', async () => {
  let accountCalls = 0;
  const engine = createSyncEngine({
    mergeInto,
    saveStored: async (next) => next,
    getJson: async (path) => {
      if (path === '/v1/accounts') {
        accountCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { items: current().accounts };
      }
      return { items: [], next_cursor: null, sync_token: 'token-new' };
    },
  });
  const first = engine.sync(current());
  const second = engine.sync(current());
  assert.strictEqual(first, second);
  const result = await first;
  assert.strictEqual(accountCalls, 1);
  assert.strictEqual(result.syncToken, 'token-new');
});

test('expired sync token falls back to full sync', async () => {
  const paths = [];
  const engine = createSyncEngine({
    mergeInto,
    saveStored: async (next) => next,
    getJson: async (path) => {
      paths.push(path);
      if (path === '/v1/accounts') return { items: current().accounts };
      if (path.includes('since=token-old')) {
        const error = new Error('expired');
        error.status = 410;
        throw error;
      }
      if (path.startsWith('/v1/transactions?')) {
        return { items: [raw('fresh')], next_cursor: null, sync_token: 'snapshot' };
      }
      return { items: [], next_cursor: null, sync_token: 'token-fresh' };
    },
  });
  const result = await engine.sync(current());
  assert.strictEqual(result.mode, 'full');
  assert.deepStrictEqual(result.txns.map((t) => t.id), ['fresh']);
  assert.strictEqual(result.syncToken, 'token-fresh');
  assert.ok(paths.some((path) => path.startsWith('/v1/transactions?limit=100')));
});

test('failure halfway through full sync never saves over visible data', async () => {
  let saves = 0;
  const before = current();
  before.syncToken = null;
  const engine = createSyncEngine({
    mergeInto,
    saveStored: async (next) => { saves += 1; return next; },
    getJson: async (path) => {
      if (path === '/v1/accounts') return { items: before.accounts };
      if (!path.includes('cursor=')) {
        return { items: [raw('page-one')], next_cursor: 'next', sync_token: 'snapshot' };
      }
      throw new Error('server killed mid-sync');
    },
  });
  await assert.rejects(engine.sync(before), /server killed/);
  assert.strictEqual(saves, 0);
  assert.deepStrictEqual(before.txns.map((t) => t.id), ['old']);
});

test('incremental tombstone removes the deleted transaction', async () => {
  const engine = createSyncEngine({
    mergeInto,
    saveStored: async (next) => next,
    getJson: async (path) => {
      if (path === '/v1/accounts') return { items: current().accounts };
      return {
        items: [{ id: 'old', deleted: true, updated_at: '2026-10-02T00:00:00Z' }],
        next_cursor: null,
        sync_token: 'token-new',
      };
    },
  });
  const result = await engine.sync(current());
  assert.strictEqual(result.mode, 'incremental');
  assert.strictEqual(result.txns.length, 0);
});
