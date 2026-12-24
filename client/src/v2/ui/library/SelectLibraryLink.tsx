import { useEffect, useRef } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { publicApi, PublicApiError } from '../../api';
import { safeBookReturn, type LibraryNavigation } from '../../bookNavigation';
import { useLibrary } from '../../context';
import { libraryParams, trackEvent } from '../../googleTag';
import { currentMessages, useMessages } from '../../i18n';
import { handOffLegacyText } from '../../legacyHandoff';
import { PAGE_SEARCH_PARAM, pageSearchKind, peekPageSearch, readPageSearch, takePageSearch, usePageSearchAddress } from '../../pageSearch';
import type { LegacyArrival } from '../legacyRedirects';

/** Where a shared library link goes after choosing the library: the book in ?book=, an allowed ?next=, or the shelf. */
export function selectionTarget(search: string, navigation: LibraryNavigation | null): string {
  const params = new URLSearchParams(search);
  // A library page's search text (pageSearch.ts) is never part of a target either.
  params.delete(PAGE_SEARCH_PARAM);
  const sharedBook = params.get('book');
  const sharedReturn = withCampaign(sharedBook ? safeBookReturn('/app/books/' + encodeURIComponent(sharedBook) + '?' + params) : null, params);
  const next = params.get('next');
  // Search, Libraries and Settings are no longer pages in the one-shelf app: they all start on the shelf.
  // A ?q= is never carried on: search text stays out of the address.
  const nextBook = next && next.startsWith('/app/books/') ? safeBookReturn(next) : null;
  return safeBookReturn(navigation?.after) || sharedReturn || nextBook || '/';
}

// A shared answer's campaign values (share.ts) stay on the book's address, so
// the Google tag's page view after the library is chosen still counts the
// visit as coming from a share. Only these four names, with plain values.
const CAMPAIGN = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'];
function withCampaign(path: string | null, params: URLSearchParams): string | null {
  if (!path) return path;
  const campaign = new URLSearchParams();
  for (const name of CAMPAIGN) {
    const value = params.get(name);
    if (value && /^[a-z0-9_-]{1,40}$/.test(value)) campaign.set(name, value);
  }
  return campaign.size ? path + (path.includes('?') ? '&' : '?') + campaign : path;
}

export type LibraryLinkNotice = 'missing' | 'unavailable';
/** `searched`: the reader typed a book on a library page, and that search still ran. */
export const libraryLinkMessage = (notice: LibraryLinkNotice, m = currentMessages(), searched = false) => notice === 'missing'
  ? (searched ? m.frame.libraryLinkMissingSearch : m.frame.libraryLinkMissing) : (searched ? m.frame.libraryLinkUnavailableSearch : m.frame.libraryLinkUnavailable);

/**
 * History state for the shelf after a library page's search box: the search
 * is started once from the hand-off (`legacy: 'search'`), counted as
 * `library_page`, and takes the place of this entry so Back returns to the
 * library page in one press. Never the text itself.
 */
export type PageSearchArrival = LegacyArrival & { pageSearch?: true; libraryLink?: LibraryLinkNotice };

/**
 * A shared library link or a library guide page's link (/select/<slug>), in
 * the one-shelf app: the library is chosen without asking and the reader
 * goes on to the book or the shelf (plan Phase 7, row 31: it replaces a
 * previously chosen library; the saved shelf is untouched). A link that
 * does not resolve lands on the shelf with the existing "link not found"
 * notice.
 *
 * A search typed into a library page's box arrives here as #find= (or ?find=
 * without scripts). pageSearch.ts takes it out of the address into same-tab
 * memory at once; when the library is chosen the text is handed to the shelf,
 * which runs the search (legacyHandoff.ts), and this entry is replaced by the
 * shelf. If the link cannot be opened the reader's typing is not lost: the
 * book search still runs, with a notice that says so. An empty box opens the
 * library with the search bar focused. The text is in no address, history
 * entry, storage or event.
 */
export function SelectLibraryLink() {
  const { slug } = useParams();
  const m = useMessages();
  const navigate = useNavigate();
  const location = useLocation();
  const { selectLibrary, state } = useLibrary();
  const target = useRef(selectionTarget(location.search, location.state as LibraryNavigation | null));
  const select = useRef(selectLibrary);
  select.current = selectLibrary;
  const chosen = useRef(state.selectedLibraryId);
  chosen.current = state.selectedLibraryId;
  usePageSearchAddress();
  const pathname = useRef(location.pathname);
  pathname.current = location.pathname;
  // While waiting, the reader sees what is being looked for (text node only).
  const typed = peekPageSearch(location.pathname)?.text ?? readPageSearch(location.search, location.hash).text;

  useEffect(() => {
    const controller = new AbortController();
    // The typed text, taken from memory only when it is used, so a remount before then still finds it.
    const fail = (notice: LibraryLinkNotice) => {
      const page = takePageSearch(pathname.current);
      const state: PageSearchArrival = page?.text && handOffLegacyText('search', page.text) ? { libraryLink: notice, legacy: 'search', pageSearch: true } : { libraryLink: notice };
      navigate('/', { replace: true, state });
    };
    if (!slug) { fail('missing'); return; }
    publicApi.resolveLibraryLink(slug, controller.signal).then(async library => {
      if (controller.signal.aborted) return;
      const before = chosen.current;
      if (await select.current(library).catch(() => false) && before !== library.id) trackEvent('select_library', { ...libraryParams(library), method: 'link' });
      if (controller.signal.aborted) return;
      const page = takePageSearch(pathname.current);
      if (page?.text && handOffLegacyText('search', page.text)) {
        // Which library and whether an ISBN or words were typed; never the text.
        trackEvent('page_search', { ...libraryParams(library), query_kind: pageSearchKind(page.text) });
        const state: PageSearchArrival = { legacy: 'search', pageSearch: true };
        navigate('/', { replace: true, state });
      } else if (page) {
        const state: PageSearchArrival = { legacy: 'focus-search' };
        navigate('/', { replace: true, state });
      } else navigate(target.current, { replace: true });
    }).catch(error => {
      if (controller.signal.aborted) return;
      fail(error instanceof PublicApiError && [400, 404].includes(error.status) ? 'missing' : 'unavailable');
    });
    return () => controller.abort();
  }, [slug, navigate]);

  return <section className="page-section"><p role="status">{typed ? m.results.lookingFor(typed, null) : m.frame.openingLibraryLink}</p></section>;
}
