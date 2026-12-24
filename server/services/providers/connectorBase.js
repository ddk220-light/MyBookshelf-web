// Shared connector helpers for query sanitization, 429 Retry-After cool-off,
// bot/challenge detection and uniform HTTP failure classification.

export const COOL_OFF_DEFAULT_MS = 30_000;
export const COOL_OFF_MAX_MS = 5 * 60 * 1000;
const MAX_COOL_OFF_HOSTS = 1_000;

export const CHALLENGE_HTML = /cf-chl-|\/cdn-cgi\/challenge-platform\/|window\._cf_chl_opt|koha_fast_challenge|within\.website\/x\/cmd\/anubis|anubis_version|anubis[_-]challenge|id=["']anubis_|<title>\s*(?:Just a moment|Attention Required|Making sure you)|Making sure you(?:&#39;|')re not a bot|hashcash/i;

export function isChallengeHtml(text) {
  return typeof text === 'string' && CHALLENGE_HTML.test(text);
}

// Strips catalog query-parser syntax (`:`, `"`, `(`, `)`, `[`, `]`, `{`, `}`,
// `*`, `?`, `~`, `!`, `^`, `\`, `|`, trailing `=`, `--+`, `&`, leading `-`)
// while preserving inner apostrophes/hyphens and full Unicode letters,
// combining marks, and numbers (including all Indic scripts).
export function sanitizeCatalogTerm(term, { maxLength = 160 } = {}) {
  return String(term || '')
    .normalize('NFC')
    .replace(/\u00ad/g, '')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s*&\s*/g, ' and ')
    .replace(/\s*=\s*$/g, ' ')
    .replace(/\s*--+\s*/g, ' ')
    .replace(/[:()[\]{}*?~!^\\|"]/g, ' ')
    .replace(/(?:^|\s)-+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
    .trim();
}

export function parseRetryAfter(header, defaultMs = COOL_OFF_DEFAULT_MS, maxMs = COOL_OFF_MAX_MS, now = () => Date.now()) {
  if (header == null || header === '') return defaultMs;
  const raw = String(header).trim();
  if (/^\d+$/.test(raw)) {
    const seconds = Number(raw);
    return Math.max(1_000, Math.min(seconds * 1000, maxMs));
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - now();
    if (delta > 0) return Math.max(1_000, Math.min(delta, maxMs));
    return defaultMs;
  }
  return defaultMs;
}

export function createHostCoolOff({ defaultMs = COOL_OFF_DEFAULT_MS, maxMs = COOL_OFF_MAX_MS, now = () => Date.now() } = {}) {
  const until = new Map();
  return Object.freeze({
    has(host) {
      const at = until.get(host);
      if (at === undefined) return false;
      if (at > now()) return true;
      until.delete(host);
      return false;
    },
    remainingMs(host) {
      const at = until.get(host);
      if (at === undefined) return 0;
      const left = at - now();
      if (left > 0) return left;
      until.delete(host);
      return 0;
    },
    record(host, retryAfterHeader) {
      const ms = parseRetryAfter(retryAfterHeader, defaultMs, maxMs, now);
      until.delete(host);
      until.set(host, now() + ms);
      if (until.size > MAX_COOL_OFF_HOSTS) until.delete(until.keys().next().value);
      return ms;
    },
    assertOpen(host) {
      if (!this.has(host)) return;
      throw Object.assign(new Error('Catalog host is cooling off after rate limit'), {
        code: 'CATALOG_HOST_BUSY',
        cause: { code: 'COOL_OFF' },
      });
    },
    clear() {
      until.clear();
    },
  });
}

// Classifies an HTTP response failure consistently across connectors:
// - 401/403 or challenge HTML -> CATALOG_PROVIDER_BLOCKED (trips refusalLatch)
// - 429 (non-challenge)       -> trips coolOff -> CATALOG_HOST_BUSY:COOL_OFF
// - 5xx                       -> CATALOG_UNAVAILABLE:HTTP_<status>
// - other non-2xx             -> CATALOG_UNAVAILABLE:HTTP_<status>
// Returns null when the response is 2xx and contains no challenge markup.
export function classifyHttpFailure(response, text = response?.text || '', { host = null, latch = null, coolOff = null, label = 'Catalog' } = {}) {
  const status = Number(response?.status || 0);
  const challenge = isChallengeHtml(text);
  if (status === 401 || status === 403 || challenge) {
    if (latch && host) latch.add(host);
    return Object.assign(
      new Error(`${label} refused this public request${status ? ` (HTTP ${status})` : ''}`),
      { code: 'CATALOG_PROVIDER_BLOCKED', status, cause: { code: challenge ? 'CHALLENGE' : `HTTP_${status}` } },
    );
  }
  if (status === 429) {
    if (coolOff && host) {
      coolOff.record(host, response?.headers?.get?.('retry-after'));
      return Object.assign(
        new Error(`${label} asked us to slow down (HTTP 429)`),
        { code: 'CATALOG_HOST_BUSY', status: 429, cause: { code: 'COOL_OFF' } },
      );
    }
    if (latch && host) latch.add(host);
    return Object.assign(
      new Error(`${label} asked us to slow down (HTTP 429)`),
      { code: coolOff ? 'CATALOG_HOST_BUSY' : 'CATALOG_PROVIDER_BLOCKED', status: 429, cause: { code: coolOff ? 'COOL_OFF' : 'HTTP_429' } },
    );
  }
  if (!response?.ok) {
    return Object.assign(
      new Error(`${label} returned HTTP ${status || 'error'}`),
      { code: 'CATALOG_UNAVAILABLE', status, cause: { code: status ? `HTTP_${status}` : 'HTTP_ERROR' } },
    );
  }
  return null;
}
