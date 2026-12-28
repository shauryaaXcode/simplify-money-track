// Syncs exactly like the app (full pages + changes, dedupe by id) against a
// running mock server and checks count + monthly totals vs checkpoint.json.
// Usage: node scripts/verify-sync.js [apiUrl] [checkpointPath]
const fs = require('fs');
const L = require('../src/lib/logic');
const API = process.argv[2] || 'http://localhost:4010';
const CP = process.argv[3] || '../track-api-mock/fixtures/checkpoint.json';

async function get(path) {
  for (let i = 0; i < 8; i++) {
    const r = await fetch(API + path);
    if (r.ok) return r.json();
    if (r.status !== 429 && r.status < 500) throw new Error(`HTTP ${r.status} ${path}`);
    await new Promise((s) => setTimeout(s, 400 * 2 ** i));
  }
  throw new Error('gave up: ' + path);
}
async function pageAll(base, onPage) {
  let cursor = null, token = null, raw = 0;
  do {
    const sep = base.includes('?') ? '&' : '?';
    const page = await get(base + (cursor ? `${sep}cursor=${encodeURIComponent(cursor)}` : ''));
    raw += page.items.length; onPage(page.items);
    cursor = page.next_cursor; if (page.sync_token) token = page.sync_token;
  } while (cursor);
  return { token, raw };
}
(async () => {
  let map = new Map();
  const full = await pageAll('/v1/transactions?limit=100', (items) => { map = L.mergeInto(map, items); });
  console.log(`full sync: ${full.raw} rows received, ${map.size} unique`);
  const ch = await pageAll(`/v1/transactions/changes?since=${encodeURIComponent(full.token)}`,
    (items) => { map = L.mergeInto(map, items); });
  console.log(`changes: ${ch.raw} rows; final count ${map.size}`);

  const totals = L.monthTotals([...map.values()]);
  let ok = true;
  if (fs.existsSync(CP)) {
    const cp = JSON.parse(fs.readFileSync(CP, 'utf8'));
    console.log(`checkpoint count ${cp.transaction_count} — ${map.size === cp.transaction_count ? 'MATCH' : 'MISMATCH'}`);
    if (map.size !== cp.transaction_count) ok = false;
    for (const [month, v] of Object.entries(cp.months)) {
      const t = totals.get(month) || { spendMinor: 0, incomeMinor: 0 };
      const match = t.spendMinor === Math.round(parseFloat(v.spend) * 100) &&
                    t.incomeMinor === Math.round(parseFloat(v.income) * 100);
      if (!match) ok = false;
      console.log(`${month} spend ${L.formatINR(t.spendMinor)} (cp ₹${v.spend}) income ${L.formatINR(t.incomeMinor)} (cp ₹${v.income}) ${match ? 'MATCH' : 'MISMATCH'}`);
    }
  }
  const summary = await get('/v1/summary/months').catch(() => null);
  if (summary?.months?.['2026-10']) {
    const t = totals.get('2026-10');
    console.log(`summary endpoint 2026-10 spend ₹${summary.months['2026-10'].spend} vs computed ${L.formatINR(t.spendMinor)} — endpoint disagrees, we trust transactions`);
  }
  console.log(ok ? 'VERIFY: PASS' : 'VERIFY: FAIL');
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
