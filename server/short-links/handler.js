import bundledLinks from '../../shared/short-links.json' with { type: 'json' };
import {
  HOME_DESTINATION, UNKNOWN_DESTINATION, fromStoredValue, isValidSlug, safeDestinationFor,
} from '../../shared/short-links.mjs';
import { createShortLinkStore } from './store.js';

// GET /go/<slug>: 302 to a page of this site with its campaign tags
// (docs/SHORT_LINKS.md). Mounted with `app.use('/go', ...)` before the account
// routes and the legacy-cookie middleware, so an answer never sets a cookie.
//
// - The bundled links (shared/short-links.json) are looked up first and win;
//   then the store. A bundled slug never asks the store.
// - The Location is built only from a link that passes the shared allow-list
//   (an on-site path and plain campaign values), whatever the store holds:
//   never another site.
// - The short address's own query is dropped, and a slug that is unknown,
//   reserved or malformed is never forwarded or logged.
// - 302, so a link can be corrected later. Known links may be kept by the CDN
//   for five minutes; everything else is `no-store`.

const KNOWN_CACHE = 'public, max-age=0, s-maxage=300';

function own(object, key) {
  return object && Object.hasOwn(object, key) ? object[key] : undefined;
}

function bundledLink(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const { to, source, medium, campaign, content } = entry;
  return content ? { to, source, medium, campaign, content } : { to, source, medium, campaign };
}

// '/', '/ig', '/IG/' -> '', 'ig', 'ig'. Not decoded: a valid slug needs no
// encoding, so anything with '%' or a second '/' is simply not a slug.
function slugFrom(path) {
  const rest = String(path ?? '').replace(/^\//, '').replace(/\/$/, '');
  return rest.toLowerCase();
}

export function createShortLinkHandler({ bundled = bundledLinks, store = createShortLinkStore() } = {}) {
  async function destination(slug) {
    if (slug === '') return { location: HOME_DESTINATION, known: false };
    if (!isValidSlug(slug)) return { location: UNKNOWN_DESTINATION, known: false };
    let link = bundledLink(own(bundled, slug));
    if (!link) {
      let items = null;
      try { items = await store.getAll(); } catch { /* The store wrapper never rejects; an injected one might. */ }
      link = fromStoredValue(own(items, slug));
    }
    const location = link ? safeDestinationFor(link) : null;
    return location ? { location, known: true } : { location: UNKNOWN_DESTINATION, known: false };
  }

  return async function shortLinks(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let location = UNKNOWN_DESTINATION, known = false;
    try { ({ location, known } = await destination(slugFrom(req.path))); } catch { /* The fallback, never an error page. */ }
    res.statusCode = 302;
    res.setHeader('Location', location);
    res.setHeader('Cache-Control', known ? KNOWN_CACHE : 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Length', '0');
    res.end();
  };
}
