// Deterministic logic benchmark. This does not claim Android FPS; it measures
// the work that happens before React Native renders the virtualised list.
const { buildSections, explainTransactions, searchTxns } = require('../src/lib/logic');

function makeTxns(count) {
  const merchants = ['SWIGGY', 'BLINKIT', 'AMAZON', 'UBER', 'ZOMATO', 'NETFLIX'];
  const categories = ['FOOD', 'GROCERIES', 'SHOPPING', 'TRAVEL', 'FOOD', 'SUBSCRIPTIONS'];
  const start = Date.UTC(2025, 9, 1);
  return Array.from({ length: count }, (_, i) => ({
    id: `txn_${i}`,
    accountId: `acc_${i % 3}`,
    ts: start + (i % 395) * 86400000 + (i % 3600) * 1000,
    direction: i % 17 === 0 ? 'credit' : 'debit',
    amountMinor: 100 + (i * 37) % 500000,
    currency: 'INR',
    fxInrMinor: null,
    inrMinor: 100 + (i * 37) % 500000,
    merchant: merchants[i % merchants.length],
    category: categories[i % categories.length],
    status: i % 101 === 0 ? 'PENDING' : 'POSTED',
    ownTransfer: i % 23 === 0,
    updatedAt: start + i,
  }));
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function measure(label, fn, runs = 15) {
  fn(); // warm up JIT / Intl formatters
  const times = [];
  for (let i = 0; i < runs; i += 1) {
    const start = process.hrtime.bigint();
    fn();
    times.push(Number(process.hrtime.bigint() - start) / 1e6);
  }
  console.log(`${label}: median ${median(times).toFixed(2)} ms, min ${Math.min(...times).toFixed(2)} ms, max ${Math.max(...times).toFixed(2)} ms (${runs} runs)`);
}

for (const count of [4686, 50000]) {
  const txns = makeTxns(count);
  console.log(`\n${count.toLocaleString('en-IN')} transactions`);
  measure('buildSections (group + totals + sort)', () => buildSections(txns));
  measure('searchTxns("swiggy")', () => searchTxns(txns, 'swiggy'));
  measure('explainTransactions (one full dataset)', () => explainTransactions(txns));
}
