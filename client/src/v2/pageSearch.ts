// A search typed into the box on a public library page (/libraries/<slug>;
// tools/seo/shelf-pages.mjs searchBox, owner decisions of 4 December 2026).
//
// The page sends the reader to /select/<slug>#find=<text> (its script,
// /page-search.js, puts the text behind "#", which is never sent to a
// server), or, without scripts, to /select/<slug>?find=<text> (a plain GET
// form). The name is never `q`: Google Analytics reads that as a site search.
//
// Here the text is read once, at the app's first render and before the
// account check, and kept in same-tab memory; in the same step the address is
// replaced (a React Router `replace` navigation, never a raw
// history.replaceState) by /select/<slug> without it. From then on the text
// is in no address, no history entry and no browser storage. /select/<slug>
// (ui/library/SelectLibraryLink.tsx) takes it from this memory after the
// library is chosen, so a remount in between (the account check ending,
// React's development double effects) loses nothing. A reload finds nothing
// here and simply opens the library.
import { useLayoutEffect } from 'react';
import { useLocation, useNavigate, type Location } from 'react-router-dom';

export const PAGE_SEARCH_PARAM = 'find';
export const PAGE_SEARCH_MAX = 100;

type Address = Pick<Location, 'pathname' | 'search' | 'hash'>;
const SELECT_PATH = /^\/select\/[^/]+\/?$/;
// Bidirectional controls can reorder what a reader sees; they are dropped.
// The zero-width joiner and non-joiner (U+200C, U+200D) are kept: Hindi,
// Bengali, Malayalam, Kannada and other Indian-language spellings need them.
const BIDI_CONTROLS = /[؜‎‏‪-‮⁦-⁩]/g;

/**
 * The typed text as the search will use it: one line, control characters and
 * bidirectional controls removed, spaces collapsed, composed (NFC), at most
 * 100 characters counted by code point. Always plain text: nothing here is
 * ever read as markup or as part of an address.
 */
export function cleanPageSearchText(raw: string | null | undefined): string {
  const text = (raw || '').normalize('NFC').replace(/\s+/gu, ' ').replace(/\p{Cc}/gu, '').replace(BIDI_CONTROLS, '').replace(/ {2,}/g, ' ').trim();
  return Array.from(text).slice(0, PAGE_SEARCH_MAX).join('').trim();
}

/**
 * What an address carries: `present` when it has `find` (after "#" or "?");
 * `text` is the cleaned text, or null for an empty box. The first value
 * counts, and the fragment wins over the query. A shared book link (`book=`)
 * is never a search: its `find` is only taken out.
 */
export function readPageSearch(search: string, hash: string): { present: boolean; text: string | null; book: boolean } {
  const query = new URLSearchParams(search);
  const fragment = new URLSearchParams(hash.replace(/^#/, ''));
  const present = fragment.has(PAGE_SEARCH_PARAM) || query.has(PAGE_SEARCH_PARAM);
  const book = query.has('book');
  if (!present || book) return { present, text: null, book };
  return { present, text: cleanPageSearchText(fragment.has(PAGE_SEARCH_PARAM) ? fragment.get(PAGE_SEARCH_PARAM) : query.get(PAGE_SEARCH_PARAM)) || null, book };
}

/** The address without `find`: the path, the other query values and the rest of the fragment. */
export function addressWithoutPageSearch(address: Address): string {
  const query = new URLSearchParams(address.search);
  query.delete(PAGE_SEARCH_PARAM);
  const raw = address.hash.replace(/^#/, '');
  let hash = '';
  if (raw) {
    const fragment = new URLSearchParams(raw);
    if (fragment.has(PAGE_SEARCH_PARAM)) { fragment.delete(PAGE_SEARCH_PARAM); hash = fragment.toString() ? '#' + fragment : ''; }
    else hash = '#' + raw;
  }
  return address.pathname + (query.toString() ? '?' + query : '') + hash;
}

/** A waiting search: `text` is null when the box was sent empty. */
export type PageSearch = { text: string | null };
// Same-tab memory only, for the moments between the first render and the
// library being chosen. Dropped after two minutes if nothing took it, so a
// later visit to the same library link never runs an old search.
const KEEP_MS = 120_000;
let waiting: { path: string; text: string | null; at: number } | null = null;
const pathKey = (pathname: string) => pathname.replace(/\/$/, '');

/**
 * Reads `find` from a /select/<slug> address into memory. True when the
 * address carries it (and so must be replaced).
 */
export function capturePageSearch(address: Address): boolean {
  if (!SELECT_PATH.test(address.pathname)) return false;
  const read = readPageSearch(address.search, address.hash);
  if (!read.present) return false;
  if (!read.book) waiting = { path: pathKey(address.pathname), text: read.text, at: Date.now() };
  return true;
}

/** The search waiting for this /select/<slug>, without removing it. */
export function peekPageSearch(pathname: string): PageSearch | undefined {
  if (!waiting || waiting.path !== pathKey(pathname) || Date.now() - waiting.at > KEEP_MS) return undefined;
  return { text: waiting.text };
}

/** The search waiting for this /select/<slug>; it is forgotten here. */
export function takePageSearch(pathname: string): PageSearch | undefined {
  const found = peekPageSearch(pathname);
  if (found) waiting = null;
  return found;
}

export function forgetPageSearch(): void { waiting = null; }

/** `isbn` for 10 or 13 digits (a last X allowed) once spaces and hyphens are gone; else `text`. Never the text itself. */
export function pageSearchKind(text: string): 'isbn' | 'text' {
  return /^(?:\d{13}|\d{9}[\dXx])$/.test(text.replace(/[\s-]/g, '')) ? 'isbn' : 'text';
}

/**
 * Takes `find` out of a /select/<slug> address as soon as it is seen: into
 * memory first, then one `replace` navigation to the same page without it
 * (history state kept). Used at the app's root (main.tsx), so it runs before
 * the account check, and by /select itself.
 */
export function usePageSearchAddress(): void {
  const location = useLocation();
  const navigate = useNavigate();
  useLayoutEffect(() => {
    if (!capturePageSearch(location)) return;
    navigate(addressWithoutPageSearch(location), { replace: true, state: location.state });
  }, [location, navigate]);
}

/** Renders nothing: see usePageSearchAddress. */
export function PageSearchAddress(): null {
  usePageSearchAddress();
  return null;
}
