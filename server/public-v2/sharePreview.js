import { HTML_SECURITY_POLICY } from '../../shared/security-policy.mjs';
import { parsePublicBookKey } from './contracts.js';
import { knownBookPreview } from './knownBooks.js';
import { sanitizePublicCoverUrl } from './metadata.js';

const ORIGIN = 'https://mybookshelf.cloud';
const FALLBACK_IMAGE = `${ORIGIN}/og/site.png`;
const FALLBACK_TITLE = 'MyBookshelf — Your next read';
const FALLBACK_DESCRIPTION = 'Find a book and check your library.';
const PREVIEW_BOT = /WhatsApp|facebookexternalhit|Facebot|Twitterbot|Slackbot|TelegramBot|Discordbot|LinkedInBot|Applebot|vkShare|Pinterest|Embedly|Quora|Outbrain|W3C_Validator/i;

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => (
  char === '&' ? '&amp;' : char === '<' ? '&lt;' : char === '>' ? '&gt;' : char === '"' ? '&quot;' : '&#39;'
));

export function isPreviewBot(userAgent) {
  return typeof userAgent === 'string' && PREVIEW_BOT.test(userAgent);
}

export function renderSharePreviewHtml({ title, description, image, url, card }) {
  const t = escapeHtml(title || FALLBACK_TITLE);
  const d = escapeHtml(description || FALLBACK_DESCRIPTION);
  const img = escapeHtml(image || FALLBACK_IMAGE);
  const canonical = escapeHtml(url || ORIGIN + '/');
  const cardType = escapeHtml(card || (image && image !== FALLBACK_IMAGE ? 'summary' : 'summary_large_image'));
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${t}</title>
  <meta name="description" content="${d}">
  <meta name="robots" content="noindex, follow">
  <meta property="og:site_name" content="MyBookshelf">
  <meta property="og:type" content="website">
  <meta property="og:title" content="${t}">
  <meta property="og:description" content="${d}">
  <meta property="og:image" content="${img}">
  <meta property="og:url" content="${canonical}">
  <meta name="twitter:card" content="${cardType}">
  <meta name="twitter:title" content="${t}">
  <meta name="twitter:description" content="${d}">
  <meta name="twitter:image" content="${img}">
</head>
<body>
  <main><h1>${t}</h1><p>${d}</p><p><a href="${canonical}">Open on MyBookshelf</a></p></main>
</body>
</html>
`;
}

async function resolvePreviewBook(bookKey, bookService, timeoutMs) {
  const parsed = parsePublicBookKey(bookKey);
  if (!parsed) return null;
  const known = knownBookPreview(bookKey);
  if (known) return known;
  // Never hit a live library catalog just to render a link preview card.
  if (parsed.kind === 'catalog' || typeof bookService?.resolve !== 'function') return null;
  let timer;
  try {
    const book = await Promise.race([
      bookService.resolve(bookKey),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); }),
    ]);
    if (!book?.title) return null;
    const coverUrl = sanitizePublicCoverUrl(book.coverUrl);
    return {
      bookKey: book.bookKey || bookKey,
      title: String(book.title).trim().slice(0, 300),
      authors: Array.isArray(book.authors) ? book.authors.filter(Boolean).slice(0, 5) : [],
      ...(coverUrl ? { coverUrl } : {}),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Serves lightweight Open Graph / Twitter Card HTML for shared book and
 * library-book links (/app/books/:bookKey and /select/:slug?book=:bookKey).
 * Always cookie-free, `noindex, follow`, and never reflects ?q=, ?find=, or
 * campaign params.
 */
export function createSharePreviewHandler({ bookService, directory, timeoutMs = 2500, alwaysServe = false } = {}) {
  return async function handleSharePreview(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (!alwaysServe && !isPreviewBot(req.get('user-agent'))) return next();

    const path = req.path || '';
    const bookMatch = /^\/app\/books\/([^/]+)$/.exec(path);
    const selectMatch = /^\/select\/([^/]+)$/.exec(path);
    if (!bookMatch && !selectMatch) return next();

    let rawBookKey = null;
    let slug = null;
    if (bookMatch) {
      try { rawBookKey = decodeURIComponent(bookMatch[1]); } catch { rawBookKey = null; }
    } else if (selectMatch) {
      if (typeof req.query?.book !== 'string' || !req.query.book.trim()) return next();
      rawBookKey = req.query.book.trim();
      try { slug = decodeURIComponent(selectMatch[1]); } catch { slug = null; }
    }

    const parsed = rawBookKey ? parsePublicBookKey(rawBookKey) : null;
    const book = parsed ? await resolvePreviewBook(rawBookKey, bookService, timeoutMs) : null;
    const library = slug && typeof directory?.resolveSelection === 'function' ? directory.resolveSelection(slug) : null;

    let title = FALLBACK_TITLE;
    let description = FALLBACK_DESCRIPTION;
    let image = FALLBACK_IMAGE;
    let card = 'summary_large_image';
    let url = `${ORIGIN}/`;

    if (parsed) {
      url = selectMatch && slug
        ? `${ORIGIN}/select/${encodeURIComponent(slug)}?book=${encodeURIComponent(rawBookKey)}`
        : `${ORIGIN}/app/books/${encodeURIComponent(rawBookKey)}`;
    }
    if (book) {
      const byline = book.authors?.length ? ` by ${book.authors[0]}` : '';
      title = library ? `${book.title} — ${library.name} | MyBookshelf` : `${book.title}${byline} | MyBookshelf`;
      const word = library?.country === 'IN' ? 'catalogue' : 'catalog';
      description = library
        ? `Check whether ${library.name} lists “${book.title}” in its ${word}.`
        : `Check whether your library lists “${book.title}”${byline} in its catalog.`;
      if (book.coverUrl) {
        image = book.coverUrl;
        card = 'summary';
      }
    } else if (library) {
      title = `${library.name} | MyBookshelf`;
      description = `Search and check books at ${library.name} on MyBookshelf.`;
    }

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('X-Robots-Tag', 'noindex, follow');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', HTML_SECURITY_POLICY);
    res.setHeader('Cache-Control', book ? 'public, max-age=0, s-maxage=3600' : 'no-cache');
    return res.status(200).send(renderSharePreviewHtml({ title, description, image, url, card }));
  };
}
