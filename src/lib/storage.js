// Two-slot, checksummed persistence helpers.
//
// Why two slots? If Android kills the app while a new cache is being
// written, the previous complete cache must still be readable. We always
// write the inactive slot. On launch we validate both slots and choose the
// newest valid generation, so a torn/corrupt newest write falls back safely.

function checksum(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function isStoredShape(value) {
  return !!value
    && Array.isArray(value.txns)
    && Array.isArray(value.accounts)
    && (value.syncToken === null || typeof value.syncToken === 'string')
    && (value.syncedAt === null || Number.isFinite(value.syncedAt));
}

function encodeStored(data, generation, savedAt = Date.now()) {
  if (!isStoredShape(data)) throw new Error('Refusing to persist invalid Track cache');
  const body = JSON.stringify(data);
  return JSON.stringify({
    version: 2,
    generation,
    savedAt,
    checksum: checksum(body),
    body,
  });
}

function decodeStored(raw) {
  if (!raw) return null;
  try {
    const envelope = JSON.parse(raw);
    // Legacy v1 cache was the data object itself.
    if (isStoredShape(envelope)) {
      return { data: envelope, generation: 0, savedAt: envelope.syncedAt || 0, legacy: true };
    }
    if (!envelope || envelope.version !== 2 || typeof envelope.body !== 'string') return null;
    if (checksum(envelope.body) !== envelope.checksum) return null;
    const data = JSON.parse(envelope.body);
    if (!isStoredShape(data)) return null;
    return {
      data,
      generation: Number.isFinite(envelope.generation) ? envelope.generation : 0,
      savedAt: Number.isFinite(envelope.savedAt) ? envelope.savedAt : 0,
      legacy: false,
    };
  } catch {
    return null;
  }
}

function chooseStored(candidates) {
  const valid = candidates
    .map((candidate, slot) => {
      const decoded = decodeStored(candidate);
      return decoded ? { ...decoded, slot } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.generation - a.generation || b.savedAt - a.savedAt);
  return valid[0] || null;
}

module.exports = { checksum, isStoredShape, encodeStored, decodeStored, chooseStored };
