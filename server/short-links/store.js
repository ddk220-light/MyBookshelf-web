// The outreach links' store: one Vercel Edge Config store, read whole, at most
// once a minute per instance (docs/SHORT_LINKS.md). `getAll()` never rejects:
// when the store cannot be read it answers the last good copy, or nothing, and
// the bundled links (shared/short-links.json) keep working. With no
// EDGE_CONFIG setting there is no store, no network call and no log line.

export const STORE_TTL_MS = 60_000;
export const STORE_TIMEOUT_MS = 1_500;
export const STORE_UNAVAILABLE_LOG = 'short-link-store-unavailable';

const EMPTY = Object.freeze({});

async function loadFromEdgeConfig(connectionString) {
  // Loaded on first use, so an app without the setting never loads the client.
  const { createClient } = await import('@vercel/edge-config');
  return createClient(connectionString).getAll();
}

export function createShortLinkStore({
  connectionString = process.env.EDGE_CONFIG,
  load = connectionString ? () => loadFromEdgeConfig(connectionString) : null,
  ttlMs = STORE_TTL_MS,
  timeoutMs = STORE_TIMEOUT_MS,
  now = Date.now,
  log = (line) => console.warn(line),
} = {}) {
  if (typeof load !== 'function') return { enabled: false, getAll: async () => EMPTY };

  let items = EMPTY;      // The last good copy.
  let checkedAt = null;   // When the store was last asked, whatever the answer.
  let pending = null;

  async function refresh() {
    let timer;
    try {
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs); });
      const loaded = await Promise.race([Promise.resolve().then(load), timeout]);
      if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) throw new Error('shape');
      items = loaded;
    } catch {
      // One line per failed read, at most one a minute per instance. Never
      // the slug, the store's address or the error: the connection string
      // holds the read token.
      log(STORE_UNAVAILABLE_LOG);
    } finally {
      clearTimeout(timer);
      checkedAt = now();
      pending = null;
    }
    return items;
  }

  return {
    enabled: true,
    getAll() {
      if (checkedAt !== null && now() - checkedAt < ttlMs) return Promise.resolve(items);
      pending ??= refresh();
      return pending;
    },
  };
}
