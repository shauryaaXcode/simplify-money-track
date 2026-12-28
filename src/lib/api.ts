import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
// @ts-ignore - plain JS pure logic, shared with Node tests
import { mergeInto } from './logic';
// @ts-ignore - plain JS pure logic, shared with Node tests
import { chooseStored, encodeStored } from './storage';
// @ts-ignore - plain JS pure logic, shared with Node tests
import { createSyncEngine } from './sync';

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

const LEGACY_STORE_KEY = 'track.v1';
const STORE_KEYS = ['track.v2.slot0', 'track.v2.slot1'];
type Stored = {
  txns: Txn[]; accounts: Account[]; syncToken: string | null; syncedAt: number | null;
  generation?: number;
};

let activeSlot = -1;
let activeGeneration = 0;

export async function loadStored(): Promise<Stored> {
  try {
    const pairs = await AsyncStorage.multiGet([...STORE_KEYS, LEGACY_STORE_KEY]);
    const chosen = chooseStored(pairs.map(([, value]) => value));
    if (chosen) {
      activeSlot = chosen.slot < STORE_KEYS.length ? chosen.slot : -1;
      activeGeneration = chosen.generation;
      return { ...chosen.data, generation: chosen.generation };
    }
  } catch { /* unreadable cache -> start empty, sync will refill */ }
  activeSlot = -1;
  activeGeneration = 0;
  return { txns: [], accounts: [], syncToken: null, syncedAt: null, generation: 0 };
}

async function saveStored(s: Stored): Promise<Stored> {
  const generation = Math.max(activeGeneration, s.generation || 0) + 1;
  const nextSlot = activeSlot === 0 ? 1 : 0;
  const next = { ...s, generation };
  // Write only the inactive slot. If the app is killed during this write,
  // the previous slot remains complete and wins on next launch.
  await AsyncStorage.setItem(STORE_KEYS[nextSlot], encodeStored(next, generation));
  activeSlot = nextSlot;
  activeGeneration = generation;
  return next;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The mock (like real networks) randomly 500s / 429s / 503s. Retry those
 *  with backoff + Retry-After; never retry a definitive 4xx. */
async function getJson(path: string): Promise<any> {
  let lastErr: any;
  let networkFailures = 0;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      let res: Response;
      try {
        res = await fetch(`${API_URL}${path}`, { signal: controller.signal });
      } finally {
        clearTimeout(timeout);
      }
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
      // A dead connection should surface promptly so the UI can label the
      // saved data as offline; transient HTTP 5xx/429 above gets more retries.
      if (!e?.status && ++networkFailures >= 3) throw e;
      await sleep(400 * 2 ** attempt);
    }
  }
  throw lastErr || new Error('Network unavailable');
}

export type SyncResult = Stored & { mode: 'full' | 'incremental' };

const engine = createSyncEngine({ getJson, saveStored, mergeInto });

/**
 * Sync strategy (implemented in sync.js so it is unit-testable):
 * - Have a sync_token -> incremental /changes (updates + tombstones).
 * - Token rejected (410 sync_token_expired) or no token -> full sync.
 * - Full sync builds a NEW map and only replaces stored data after every
 *   page succeeded, so a mid-sync failure/kill never loses visible data.
 * - Pages overlap (duplicates across pages) -> mergeInto dedupes by id,
 *   latest updated_at wins.
 * - Concurrent calls share one in-flight sync.
 */
export function sync(current: Stored, onProgress?: (count: number) => void): Promise<SyncResult> {
  return engine.sync(current, onProgress);
}
