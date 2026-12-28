// Sync engine with injected I/O so race, token-expiry and failure behaviour
// can be tested in Node without React Native or a real server.

function createSyncEngine({ getJson, saveStored, mergeInto, now = Date.now }) {
  let inFlight = null;

  async function pageAll(pathBase, onPage) {
    let cursor = null;
    let syncToken = null;
    const all = [];
    do {
      const sep = pathBase.includes('?') ? '&' : '?';
      const page = await getJson(`${pathBase}${cursor ? `${sep}cursor=${encodeURIComponent(cursor)}` : ''}`);
      const items = Array.isArray(page.items) ? page.items : [];
      all.push(...items);
      if (onPage) onPage(items);
      cursor = page.next_cursor || null;
      if (page.sync_token) syncToken = page.sync_token;
    } while (cursor);
    return { items: all, syncToken };
  }

  function sync(current, onProgress) {
    // Two syncs racing each other share the same work and result. A second
    // pull-to-refresh cannot start a competing writer.
    if (inFlight) return inFlight;

    inFlight = (async () => {
      const accountsPage = await getJson('/v1/accounts').catch(() => null);
      const accounts = accountsPage && accountsPage.items && accountsPage.items.length
        ? accountsPage.items
        : current.accounts;

      if (current.syncToken && current.txns.length) {
        try {
          const { items, syncToken } = await pageAll(
            `/v1/transactions/changes?since=${encodeURIComponent(current.syncToken)}`,
          );
          const map = mergeInto(new Map(current.txns.map((t) => [t.id, t])), items);
          const next = {
            txns: [...map.values()],
            accounts,
            syncToken: syncToken || current.syncToken,
            syncedAt: now(),
            generation: current.generation,
          };
          const saved = await saveStored(next);
          return { ...saved, mode: 'incremental' };
        } catch (e) {
          if (!e || e.status !== 410) throw e;
          // Expired token: fall through to a full sync. The old cache stays
          // visible until the full replacement is complete and saved.
        }
      }

      let map = new Map();
      const { syncToken } = await pageAll('/v1/transactions?limit=100', (items) => {
        map = mergeInto(map, items);
        if (onProgress) onProgress(map.size);
      });

      let finalToken = syncToken;
      if (syncToken) {
        const changes = await pageAll(`/v1/transactions/changes?since=${encodeURIComponent(syncToken)}`);
        map = mergeInto(map, changes.items);
        finalToken = changes.syncToken || syncToken;
      }

      const next = {
        txns: [...map.values()],
        accounts,
        syncToken: finalToken,
        syncedAt: now(),
        generation: current.generation,
      };
      const saved = await saveStored(next);
      return { ...saved, mode: 'full' };
    })().finally(() => { inFlight = null; });

    return inFlight;
  }

  return { sync };
}

module.exports = { createSyncEngine };
