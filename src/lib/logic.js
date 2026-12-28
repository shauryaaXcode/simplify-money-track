// Pure domain logic — no React Native imports, so it runs in Node tests too.

const IST = 'Asia/Kolkata';
const monthFmt = new Intl.DateTimeFormat('en-CA', { timeZone: IST, year: 'numeric', month: '2-digit' });
const dayFmt = new Intl.DateTimeFormat('en-IN', { timeZone: IST, day: 'numeric', month: 'short', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('en-IN', { timeZone: IST, hour: 'numeric', minute: '2-digit', hour12: true });
const monthLabelFmt = new Intl.DateTimeFormat('en-IN', { timeZone: IST, month: 'long', year: 'numeric' });

/** "2026-10" for a timestamp, in India time — not UTC. A txn at 00:30 IST
 *  on 1 Nov is still 31 Oct in UTC; slicing the ISO string puts it in the
 *  wrong month. */
const monthKeyCache = new Map();
function monthKeyIST(ts) {
  // Intl formatting is the expensive part when grouping thousands of rows.
  // Cache by IST calendar day (UTC+5:30); the month cannot change within it.
  const istDay = Math.floor((ts + 19800000) / 86400000);
  let key = monthKeyCache.get(istDay);
  if (!key) {
    const parts = monthFmt.formatToParts(new Date(ts));
    const y = parts.find((p) => p.type === 'year').value;
    const m = parts.find((p) => p.type === 'month').value;
    key = `${y}-${m}`;
    monthKeyCache.set(istDay, key);
  }
  return key;
}
function monthLabel(key) {
  const [y, m] = key.split('-').map(Number);
  return monthLabelFmt.format(new Date(Date.UTC(y, m - 1, 15)));
}
function formatDayIST(ts) { return dayFmt.format(new Date(ts)); }
function formatTimeIST(ts) { return timeFmt.format(new Date(ts)); }

/** Exact money: minor units in, Indian grouping out. Never floats for sums. */
function formatINR(minor) {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(Math.round(minor));
  const rupees = Math.floor(abs / 100);
  const paise = String(abs % 100).padStart(2, '0');
  return `${sign}₹${rupees.toLocaleString('en-IN')}.${paise}`;
}
function formatForeign(minor, currency) {
  try {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(minor / 100);
  } catch { return `${currency} ${(minor / 100).toFixed(2)}`; }
}

/** Parse a decimal string like "516.49" to exact minor units without floats. */
function decimalStringToMinor(s) {
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(s).trim());
  if (!m) return null;
  const minor = parseInt(m[2], 10) * 100 + parseInt((m[3] || '').padEnd(2, '0') || '0', 10);
  return m[1] ? -minor : minor;
}

/**
 * Normalise one raw API record. The API serves two shapes:
 *  modern: {id, account_id, occurred_at ISO, direction, amount_minor, currency,
 *           merchant, category, status, updated_at, fx?, counterparty?}
 *  legacy: {id, account:"4821", txn_time epoch-seconds, amount:"516.49",
 *           type:"DR"|"CR", merchant_name, category, status, linked_account?}
 * Returns null for records we cannot safely interpret (never guesses money).
 */
function normalize(raw) {
  if (!raw || raw.id == null) return null;
  if (raw.deleted) return { id: String(raw.id), deleted: true, updatedAt: Date.parse(raw.updated_at) || 0 };

  let accountId, ts, direction, amountMinor, currency, merchant, updatedAt, ownTransfer = false, fxInrMinor = null;

  if (raw.txn_time != null || raw.merchant_name != null) {
    accountId = raw.account ? `acc_${raw.account}` : null;
    ts = typeof raw.txn_time === 'number' ? raw.txn_time * 1000 : Date.parse(raw.txn_time);
    direction = raw.type === 'DR' ? 'debit' : raw.type === 'CR' ? 'credit' : null;
    amountMinor = decimalStringToMinor(raw.amount);
    currency = 'INR';
    merchant = raw.merchant_name;
    updatedAt = ts; // legacy rows carry no updated_at; treat occurrence as version
    ownTransfer = !!raw.linked_account;
  } else {
    accountId = raw.account_id || null;
    ts = Date.parse(raw.occurred_at);
    direction = raw.direction === 'debit' || raw.direction === 'credit' ? raw.direction : null;
    amountMinor = Number.isInteger(raw.amount_minor) ? raw.amount_minor : null;
    currency = raw.currency || 'INR';
    merchant = raw.merchant;
    updatedAt = Date.parse(raw.updated_at) || ts;
    ownTransfer = !!(raw.counterparty && raw.counterparty.type === 'OWN_ACCOUNT');
    if (raw.fx && Number.isInteger(raw.fx.inr_minor)) fxInrMinor = raw.fx.inr_minor;
  }
  if (!accountId || !direction || amountMinor == null || !Number.isFinite(ts)) return null;

  const category = raw.category || null;
  // Category TRANSFER in this API marks movement between the user's own
  // accounts (incl. credit-card bill payment). TRANSFERS_OUT is money sent
  // to another person — that IS spending. Trust explicit markers first.
  if (category === 'TRANSFER') ownTransfer = true;

  return {
    id: String(raw.id), accountId, ts, direction,
    amountMinor: Math.abs(amountMinor), currency, fxInrMinor,
    // INR value used for totals: fx conversion when provided, else amount.
    inrMinor: currency === 'INR' ? Math.abs(amountMinor) : fxInrMinor,
    merchant: (merchant && String(merchant).trim()) || 'Unknown',
    category, status: String(raw.status || 'POSTED').toUpperCase(),
    ownTransfer, updatedAt: Number.isFinite(updatedAt) ? updatedAt : ts,
  };
}

/** Merge incoming records into a Map by id. Latest updated_at wins;
 *  tombstones delete. Returns a new Map; input untouched. */
function mergeInto(existing, rawList) {
  const map = new Map(existing);
  for (const raw of rawList) {
    const t = normalize(raw);
    if (!t) continue;
    const old = map.get(t.id);
    if (t.deleted) {
      if (!old || t.updatedAt >= old.updatedAt) map.delete(t.id);
      continue;
    }
    if (!old || t.updatedAt >= old.updatedAt) map.set(t.id, t);
  }
  return map;
}

const COUNTED = new Set(['POSTED']); // PENDING shown, not totalled; see README

/** Monthly spent/earned in exact INR minor units.
 *  Own-account transfers count as neither. Credits (salary, refunds)
 *  count as earned — that is the definition the checkpoint uses. */
function monthTotals(txns) {
  const out = new Map();
  for (const t of txns) {
    if (t.ownTransfer || !COUNTED.has(t.status) || t.inrMinor == null) continue;
    const key = monthKeyIST(t.ts);
    let row = out.get(key);
    if (!row) { row = { month: key, spendMinor: 0, incomeMinor: 0, count: 0 }; out.set(key, row); }
    if (t.direction === 'debit') row.spendMinor += t.inrMinor; else row.incomeMinor += t.inrMinor;
    row.count += 1;
  }
  return out;
}

/** Newest-first sections: [{month, label, spendMinor, incomeMinor, data}] */
function buildSections(txns) {
  const totals = monthTotals(txns);
  const byMonth = new Map();
  const sorted = [...txns].sort((a, b) => b.ts - a.ts || (a.id < b.id ? 1 : -1));
  for (const t of sorted) {
    const key = monthKeyIST(t.ts);
    if (!byMonth.has(key)) byMonth.set(key, []);
    byMonth.get(key).push(t);
  }
  return [...byMonth.keys()].sort().reverse().map((month) => ({
    month, label: monthLabel(month),
    spendMinor: totals.get(month)?.spendMinor || 0,
    incomeMinor: totals.get(month)?.incomeMinor || 0,
    data: byMonth.get(month),
  }));
}

/**
 * Explain exactly how a displayed month total was formed. This powers the
 * "Why this total?" sheet: finance users should be able to audit a number,
 * not just trust it.
 */
function explainTransactions(txns) {
  const out = {
    spendMinor: 0, incomeMinor: 0,
    spendCount: 0, incomeCount: 0,
    ownTransferCount: 0, ownTransferMinor: 0,
    pendingCount: 0, pendingMinor: 0,
    missingFxCount: 0, foreignCount: 0, refundCount: 0, refundMinor: 0,
    spendCategories: [],
  };
  const categories = new Map();
  for (const t of txns) {
    const inr = t.inrMinor;
    if (t.ownTransfer) {
      out.ownTransferCount += 1;
      if (inr != null) out.ownTransferMinor += inr;
      continue;
    }
    if (!COUNTED.has(t.status)) {
      out.pendingCount += 1;
      if (inr != null) out.pendingMinor += inr;
      continue;
    }
    if (inr == null) {
      out.missingFxCount += 1;
      continue;
    }
    if (t.currency !== 'INR') out.foreignCount += 1;
    if (t.direction === 'debit') {
      out.spendMinor += inr;
      out.spendCount += 1;
      const category = String(t.category || 'UNCATEGORISED').trim() || 'UNCATEGORISED';
      const row = categories.get(category) || { category, count: 0, minor: 0 };
      row.count += 1;
      row.minor += inr;
      categories.set(category, row);
    } else {
      out.incomeMinor += inr;
      out.incomeCount += 1;
      if (String(t.category || '').toUpperCase().includes('REFUND')) {
        out.refundCount += 1;
        out.refundMinor += inr;
      }
    }
  }
  out.spendCategories = [...categories.values()]
    .sort((a, b) => b.minor - a.minor || a.category.localeCompare(b.category));
  return out;
}

function searchTxns(txns, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return txns;
  return txns.filter((t) =>
    t.merchant.toLowerCase().includes(q) ||
    (t.category || '').toLowerCase().includes(q) ||
    String(Math.round((t.inrMinor ?? t.amountMinor) / 100)) === q.replace(/[₹,]/g, ''));
}

module.exports = { monthKeyIST, monthLabel, formatDayIST, formatTimeIST, formatINR, formatForeign, decimalStringToMinor, normalize, mergeInto, monthTotals, buildSections, explainTransactions, searchTxns };
