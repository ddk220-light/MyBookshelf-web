// Short links: mybookshelf.cloud/go/<slug> answers 302 to a page of this site
// with campaign tags (docs/SHORT_LINKS.md). This module is the one definition
// of what a short link may be. The server's handler and the agents' tool
// (tools/short-links/add.mjs) both use it, so a link the tool accepts is a
// link the handler serves, and nothing else is.
//
// A link is { to, source, medium, campaign, content? }: an on-site path and
// the four campaign values. It never holds a host, a query of its own, a
// person's name, an email address or search text.

export const SHORT_LINK_ORIGIN = 'https://mybookshelf.cloud';
export const SHORT_LINK_PREFIX = '/go/';

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SLUG_MIN_LENGTH = 2;
export const SLUG_MAX_LENGTH = 32;

// Never links: words a reader could mistake for part of the site, and the
// values a broken template prints. `unknown` names the fallback campaign.
export const RESERVED_SLUGS = Object.freeze([
  'go', 'api', 'app', 'admin', 'new', 'add', 'edit', 'index', 'test', 'null', 'undefined',
  'www', 'assets', 'static', 'robots', 'sitemap', 'favicon', 'unknown', 'health',
]);

// Where an unknown, reserved, malformed or broken link lands. The typed slug
// is never forwarded.
export const UNKNOWN_DESTINATION = '/?utm_source=short-link&utm_medium=redirect&utm_campaign=unknown';
// `/go` alone.
export const HOME_DESTINATION = '/';

const UTM_VALUE_PATTERN = /^[a-z0-9][a-z0-9_.-]{0,59}$/;
const PAGE_SLUG = '[a-z0-9]+(?:-[a-z0-9]+)*';
const MAX_PATH_LENGTH = 160;
// The whole allow-list of destinations. No host, `//`, query, fragment, dot
// segment, /api, /app or /go can match.
const PATH_PATTERN = new RegExp(`^/(?:(?:libraries|books|guides)(?:/${PAGE_SLUG})?|select/${PAGE_SLUG}|about|how-it-works|open-source|support)?$`);

const UTM_FIELDS = Object.freeze([['source', 'utm_source'], ['medium', 'utm_medium'], ['campaign', 'utm_campaign'], ['content', 'utm_content']]);

export function isValidSlug(slug) {
  return typeof slug === 'string'
    && slug.length >= SLUG_MIN_LENGTH && slug.length <= SLUG_MAX_LENGTH
    && SLUG_PATTERN.test(slug) && !RESERVED_SLUGS.includes(slug);
}

export function isAllowedPath(to) {
  return typeof to === 'string' && to.length <= MAX_PATH_LENGTH && PATH_PATTERN.test(to);
}

// Returns a list of problems in plain words; an empty list means the link is valid.
export function validateLink(link) {
  if (!link || typeof link !== 'object' || Array.isArray(link)) return ['The link is not an object.'];
  const problems = [];
  if (!isAllowedPath(link.to)) problems.push('"to" must be an on-site page: /, /libraries, /books, /guides, one page under them, /select/<library>, /about, /how-it-works, /open-source or /support, with no host, query or fragment.');
  for (const [field] of UTM_FIELDS) {
    const value = link[field];
    if (field === 'content' && (value === undefined || value === null || value === '')) continue;
    if (typeof value !== 'string' || !UTM_VALUE_PATTERN.test(value)) problems.push(`"${field}" must be 1 to 60 of a-z, 0-9, "_", "." and "-", starting with a letter or digit.`);
  }
  return problems;
}

export function isValidLink(link) {
  return validateLink(link).length === 0;
}

// The Location of a valid link: the path, then utm_source, utm_medium,
// utm_campaign and, when there is one, utm_content, in that order. Byte for
// byte the long address the marketing registry holds, without the origin.
export function destinationFor(link) {
  const params = new URLSearchParams();
  for (const [field, name] of UTM_FIELDS) {
    if (field === 'content' && !link.content) continue;
    params.set(name, link[field]);
  }
  return `${link.to}?${params}`;
}

// The same, or null when the link is not valid. For callers that must never
// send a reader anywhere else.
export function safeDestinationFor(link) {
  return isValidLink(link) ? destinationFor(link) : null;
}

// One store item: [to, source, medium, campaign, content]; content is '' when
// there is none.
export function toStoredValue(link) {
  return [link.to, link.source, link.medium, link.campaign, link.content || ''];
}

// A link from a store item or a bundled entry, or null when its shape is wrong.
// The result still has to pass validateLink.
export function fromStoredValue(value) {
  if (!Array.isArray(value) || value.length < 4 || value.length > 5 || !value.every(part => typeof part === 'string')) return null;
  const [to, source, medium, campaign, content = ''] = value;
  return content ? { to, source, medium, campaign, content } : { to, source, medium, campaign };
}

export function shortUrlFor(slug) {
  return `${SHORT_LINK_ORIGIN}${SHORT_LINK_PREFIX}${slug}`;
}

// Reads a long campaign address (https://mybookshelf.cloud/...?utm_...) into a
// link. Throws, in plain words, unless the short link would land on exactly
// that address.
export function parseLongUrl(url) {
  let parsed;
  try { parsed = new URL(String(url)); } catch { throw new Error('Not a web address.'); }
  if (parsed.protocol !== 'https:' || parsed.host !== 'mybookshelf.cloud' || parsed.username || parsed.password)
    throw new Error(`Only ${SHORT_LINK_ORIGIN} addresses can have a short link.`);
  if (parsed.hash) throw new Error('The address has a fragment (#...); short links cannot carry one.');
  const names = [...parsed.searchParams.keys()];
  const known = UTM_FIELDS.map(([, name]) => name);
  const extra = names.filter(name => !known.includes(name));
  if (extra.length) throw new Error('Only utm_source, utm_medium, utm_campaign and utm_content can be carried.');
  if (new Set(names).size !== names.length) throw new Error('A campaign value appears twice.');
  const link = { to: parsed.pathname };
  for (const [field, name] of UTM_FIELDS) {
    const value = parsed.searchParams.get(name);
    if (value !== null && value !== '') link[field] = value;
  }
  const problems = validateLink(link);
  if (problems.length) throw new Error(problems.join(' '));
  if (`${SHORT_LINK_ORIGIN}${destinationFor(link)}` !== String(url))
    throw new Error(`The short link would land on ${SHORT_LINK_ORIGIN}${destinationFor(link)}, which is not the address given.`);
  return link;
}
