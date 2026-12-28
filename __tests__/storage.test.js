const { test } = require('node:test');
const assert = require('node:assert');
const S = require('../src/lib/storage');

const data = (token) => ({ txns: [{ id: token }], accounts: [], syncToken: token, syncedAt: 123 });

test('two-slot cache chooses newest valid generation', () => {
  const older = S.encodeStored(data('old'), 1, 1000);
  const newer = S.encodeStored(data('new'), 2, 2000);
  const chosen = S.chooseStored([older, newer, null]);
  assert.strictEqual(chosen.data.syncToken, 'new');
  assert.strictEqual(chosen.slot, 1);
});

test('killed/torn newest write falls back to previous complete cache', () => {
  const older = S.encodeStored(data('safe'), 1, 1000);
  const torn = S.encodeStored(data('partial'), 2, 2000).slice(0, 40);
  const chosen = S.chooseStored([older, torn, null]);
  assert.strictEqual(chosen.data.syncToken, 'safe');
  assert.strictEqual(chosen.generation, 1);
});

test('checksum rejects silently corrupted cache body', () => {
  const encoded = S.encodeStored(data('safe'), 1, 1000);
  const parsed = JSON.parse(encoded);
  parsed.body = parsed.body.replace('safe', 'evil');
  assert.strictEqual(S.decodeStored(JSON.stringify(parsed)), null);
});

test('legacy v1 cache still loads for migration', () => {
  const chosen = S.chooseStored([null, null, JSON.stringify(data('legacy'))]);
  assert.strictEqual(chosen.data.syncToken, 'legacy');
  assert.strictEqual(chosen.legacy, true);
});
