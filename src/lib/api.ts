import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
// @ts-ignore - plain JS pure logic, shared with Node tests
import { mergeInto } from './logic';

export type Txn = {
  id: string; accountId: string; ts: number; direction: 'debit' | 'credit';
  amountMinor: number; currency: string; fxInrMinor: number | null; inrMinor: number | null;
  merchant: string; category: string | null; status: string; ownTransfer: boolean; updatedAt: number;
};
export type Account = { id: string; bank: string; type: string; last4: string; nickname: string };

// Android emulator reaches the host at 10.0.2.2. On a real phone set
// EXPO_PUBLIC_API_URL=http://<your-lan-ip>:4010 (see README).
export const API_URL =
  process.env.EXPO_PUBLIC_API_URL ||
  (Platform.OS === 'android' ? 'http://10.0.2.2:4010' : 'http://localhost:4010');

const STORE_KEY = 'track.v1';
type Stored = { txns: Txn[]; accounts: Account[]; syncToken: string | null; syncedAt: number | null };

export async function loadStored(): Promise<Stored> {
  try {
    const raw = await AsyncStorage.getItem(STORE_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* corrupt cache -> start empty, sync will refill */ }
  return { txns: [], accounts: [], syncToken: null, syncedAt: null };
}
async function saveStored(s: Stored) {
  await AsyncStorage.setItem(STORE_KEY, JSON.stringify(s));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The mock (like real networks) randomly 500s / 429s / 503s. Retry those
 *  with backoff + Retry-After; never retry a definitive 4xx. */
async function getJson(path: string): Promise<any> {
  let lastErr: any;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const res = await fetch(`${API_URL}${path}`);
      if (res.ok) return await res.json();
      const body = await res.text();
      const err: any = new Error(`HTTP ${res.status}: ${body.slice(0, 120)}`);
      err.status = res.status;
      if (res.status !== 429 && res.status < 500) throw err;
      lastErr = err;
      const retryAfter = Number(res.headers.get('Retry-After'));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 400 * 2 ** attempt);
    } catch (e: any) {
      if (e && e.status && e.status !== 429 && e.status < 500) throw e;
      lastErr = e;
      await sleep(400 * 2 ** attempt);
    }
  }
  throw lastErr || new Error('Network unavailable');
}

async function pageAll(pathBase: string, onPage?: (items: any[]) => void) {
  let cursor: string | null = null;
  let syncToken: string | null = null;
  const all: any[] = [];
  do {
    const sep = pathBase.includes('?') ? '&' : '?';
    const page = await getJson(`${pathBase}${cursor ? `${sep}cursor=${encodeURIComponent(cursor)}` : ''}`);
    const items = Array.isArray(page.items) ? page.items : [];
    all.push(...items);
    onPage?.(items);
    cursor = page.next_cursor || null;
    if (page.sync_token) syncToken = page.sync_token;
  } while (cursor);
  return { items: all, syncToken };
}

export type SyncResult = Stored & { mode: 'full' | 'incremental' };

let inFlight: Promise<SyncResult> | null = null;

/**
 * Sync strategy:
 * - Have a sync_token -> incremental /changes (updates + tombstones).
 * - Token rejected (410 sync_token_expired) or no token -> full sync.
 * - Full sync builds a NEW map and only replaces stored data after every
 *   page succeeded, so a mid-sync failure/kill never loses visible data.
 * - Pages overlap (duplicates across pages) -> mergeInto dedupes by id,
 *   latest updated_at wins.
 * - Concurrent calls share one in-flight sync.
 */
export function sync(current: Stored, onProgress?: (count: number) => void): Promise<SyncResult> {
  if (inFlight) return inFlight;
  inFlight = (async (): Promise<SyncResult> => {
    const accountsPage = await getJson('/v1/accounts').catch(() => null);
    const accounts: Account[] = accountsPage?.items?.length ? accountsPage.items : current.accounts;

    if (current.syncToken && current.txns.length) {
      try {
        const { items, syncToken } = await pageAll(
          `/v1/transactions/changes?since=${encodeURIComponent(current.syncToken)}`);
        const map = mergeInto(new Map(current.txns.map((t) => [t.id, t])), items);
        const next: Stored = { txns: [...map.values()], accounts, syncToken: syncToken || current.syncToken, syncedAt: Date.now() };
        await saveStored(next);
        return { ...next, mode: 'incremental' };
      } catch (e: any) {
        if (e?.status !== 410) throw e; // real failure: keep old data, surface error
        // 410: token expired -> fall through to full sync
      }
    }

    let map = new Map<string, Txn>();
    const { syncToken } = await pageAll('/v1/transactions?limit=100', (items) => {
      map = mergeInto(map, items);
      onProgress?.(map.size);
    });
    // Apply changes since the snapshot token so updates/deletions land too.
    let finalToken = syncToken;
    if (syncToken) {
      const ch = await pageAll(`/v1/transactions/changes?since=${encodeURIComponent(syncToken)}`);
      map = mergeInto(map, ch.items);
      finalToken = ch.syncToken || syncToken;
    }
    const next: Stored = { txns: [...map.values()], accounts, syncToken: finalToken, syncedAt: Date.now() };
    await saveStored(next);
    return { ...next, mode: 'full' };
  })().finally(() => { inFlight = null; });
  return inFlight;
}
