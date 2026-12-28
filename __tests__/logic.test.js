const { test } = require('node:test');
const assert = require('node:assert');
const L = require('../src/lib/logic');

const modern = (over = {}) => ({ id: 't1', account_id: 'acc_1', occurred_at: '2026-10-31T19:00:00Z', direction: 'debit', amount_minor: 123456, currency: 'INR', merchant: 'SWIGGY', category: 'FOOD', status: 'POSTED', updated_at: '2026-10-31T20:00:00Z', ...over });

test('IST month: 19:00Z on 31 Oct is 00:30 IST on 1 Nov', () => {
  assert.strictEqual(L.monthKeyIST(Date.parse('2026-10-31T19:00:00Z')), '2026-11');
  assert.strictEqual(L.monthKeyIST(Date.parse('2026-10-31T18:29:00Z')), '2026-10');
});

test('Indian money formatting, exact paise', () => {
  assert.strictEqual(L.formatINR(123456789), '₹12,34,567.89');
  assert.strictEqual(L.formatINR(100), '₹1.00');
  assert.strictEqual(L.formatINR(5), '₹0.05');
  assert.strictEqual(L.formatINR(-250050), '-₹2,500.50');
});

test('legacy schema normalises: epoch seconds, decimal string, DR/CR', () => {
  const t = L.normalize({ id: '115509', account: '4821', txn_time: 1774981380, amount: '516.49', type: 'DR', merchant_name: 'BLINKIT', category: 'GROCERIES', status: 'POSTED' });
  assert.strictEqual(t.accountId, 'acc_4821');
  assert.strictEqual(t.amountMinor, 51649);
  assert.strictEqual(t.direction, 'debit');
  assert.strictEqual(t.ts, 1774981380000);
});

test('decimal strings never go through floats', () => {
  assert.strictEqual(L.decimalStringToMinor('0.29'), 29);
  assert.strictEqual(L.decimalStringToMinor('21579.63'), 2157963);
  assert.strictEqual(L.decimalStringToMinor('763'), 76300);
  assert.strictEqual(L.decimalStringToMinor('abc'), null);
});

test('own transfers excluded; transfers to people are spending', () => {
  const own = L.normalize(modern({ id: 'a', category: 'TRANSFER', counterparty: { type: 'OWN_ACCOUNT', account_id: 'acc_2' } }));
  const person = L.normalize(modern({ id: 'b', category: 'TRANSFERS_OUT', merchant: 'UPI/RAHUL' }));
  const totals = L.monthTotals([own, person]);
  assert.strictEqual(totals.get('2026-11').spendMinor, 123456);
});

test('USD uses fx INR value for totals, keeps original for display', () => {
  const t = L.normalize(modern({ currency: 'USD', amount_minor: 1000, fx: { inr_minor: 86661 } }));
  assert.strictEqual(t.inrMinor, 86661);
  assert.strictEqual(t.amountMinor, 1000);
});

test('dedupe: same id twice appears once, latest updated_at wins', () => {
  let map = L.mergeInto(new Map(), [modern(), modern()]);
  assert.strictEqual(map.size, 1);
  map = L.mergeInto(map, [modern({ amount_minor: 999, updated_at: '2026-11-01T00:00:00Z' })]);
  assert.strictEqual(map.get('t1').amountMinor, 999);
  // stale update must not overwrite newer truth
  map = L.mergeInto(map, [modern({ amount_minor: 111, updated_at: '2026-10-01T00:00:00Z' })]);
  assert.strictEqual(map.get('t1').amountMinor, 999);
});

test('tombstone deletes; pending shown but not totalled', () => {
  let map = L.mergeInto(new Map(), [modern()]);
  map = L.mergeInto(map, [{ id: 't1', deleted: true, updated_at: '2026-11-02T00:00:00Z' }]);
  assert.strictEqual(map.size, 0);
  const pending = L.normalize(modern({ status: 'PENDING' }));
  assert.strictEqual(L.monthTotals([pending]).size, 0);
  assert.strictEqual(L.buildSections([pending])[0].data.length, 1);
});

test('credits incl. refunds count as earned; null category/merchant safe', () => {
  const refund = L.normalize(modern({ id: 'r', direction: 'credit', category: 'REFUND', amount_minor: 50000 }));
  const odd = L.normalize(modern({ id: 'o', category: null, merchant: '  ' }));
  assert.strictEqual(odd.merchant, 'Unknown');
  assert.strictEqual(L.monthTotals([refund]).get('2026-11').incomeMinor, 50000);
});

test('search by merchant and category, case-insensitive', () => {
  const a = L.normalize(modern()); const b = L.normalize(modern({ id: 'x', merchant: 'BLINKIT', category: 'GROCERIES' }));
  assert.strictEqual(L.searchTxns([a, b], 'swiggy').length, 1);
  assert.strictEqual(L.searchTxns([a, b], 'groceries').length, 1);
  assert.strictEqual(L.searchTxns([a, b], '').length, 2);
});

test('Why this total explains inclusions and exclusions exactly', () => {
  const rows = [
    L.normalize(modern({ id: 'spend', amount_minor: 10000 })),
    L.normalize(modern({ id: 'salary', direction: 'credit', category: 'SALARY', amount_minor: 500000 })),
    L.normalize(modern({ id: 'refund', direction: 'credit', category: 'REFUND', amount_minor: 2500 })),
    L.normalize(modern({ id: 'own', category: 'TRANSFER', amount_minor: 70000 })),
    L.normalize(modern({ id: 'pending', status: 'PENDING', amount_minor: 3000 })),
    L.normalize(modern({ id: 'usd', category: 'SUBSCRIPTIONS', currency: 'USD', amount_minor: 1000, fx: { inr_minor: 86661 } })),
    L.normalize(modern({ id: 'nofx', currency: 'USD', amount_minor: 1000 })),
  ];
  const why = L.explainTransactions(rows);
  assert.strictEqual(why.spendMinor, 96661);
  assert.strictEqual(why.incomeMinor, 502500);
  assert.strictEqual(why.spendCount, 2);
  assert.strictEqual(why.incomeCount, 2);
  assert.strictEqual(why.ownTransferCount, 1);
  assert.strictEqual(why.pendingCount, 1);
  assert.strictEqual(why.foreignCount, 1);
  assert.strictEqual(why.missingFxCount, 1);
  assert.strictEqual(why.refundMinor, 2500);
  assert.deepStrictEqual(why.spendCategories, [
    { category: 'SUBSCRIPTIONS', count: 1, minor: 86661 },
    { category: 'FOOD', count: 1, minor: 10000 },
  ]);
  assert.strictEqual(
    why.spendCategories.reduce((sum, row) => sum + row.minor, 0),
    why.spendMinor,
  );
});
