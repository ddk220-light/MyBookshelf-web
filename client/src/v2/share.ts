// Sharing a library's answer (plan: app-plans/improvements-ranked.md, Build C;
// follow-up 2 December 2026). A found answer's link opens the same book at the
// same library through the app's own library link
// (/select/<slug>?book=<key>, SelectLibraryLink.tsx), which runs a fresh check
// there. A not-found answer's link opens the book alone, so whoever gets it
// checks their own library. Links carry only the library's link, the book key
// and fixed campaign values: never search text.

import { currentMessages, type Messages } from './i18n';

export const SHARE_ORIGIN = 'https://mybookshelf.cloud';

/** How an answer was passed on: WhatsApp's own link, the phone's share sheet, or a copied link. */
export type ShareMethod = 'whatsapp' | 'share_sheet' | 'copy_link';
/** Only answers the check actually gave are shared; "couldn't check" never is. */
export type ShareOutcome = 'found' | 'not_found';

/** The campaign values on a shared answer's link (utm_content says which answer was shared). */
export function shareCampaign(method: ShareMethod, outcome: ShareOutcome) {
  return { utm_source: method, utm_medium: 'share', utm_campaign: 'answer_share', utm_content: outcome } as const;
}

/**
 * The address a shared answer opens. Found: the library's link with the book,
 * so a friend sees the same answer. Not found: the book's own page, so a
 * friend checks the library they use (or is asked to choose one).
 */
export function shareLink({ selectionPath, bookKey, method, outcome }: { selectionPath?: string | null; bookKey: string; method: ShareMethod; outcome: ShareOutcome }): string {
  const campaign = shareCampaign(method, outcome);
  if (outcome === 'found' && selectionPath) return SHARE_ORIGIN + selectionPath + '?' + new URLSearchParams({ book: bookKey, ...campaign });
  return SHARE_ORIGIN + '/app/books/' + encodeURIComponent(bookKey) + '?' + new URLSearchParams(campaign);
}

/**
 * The message, without its link: short enough to read in a WhatsApp
 * preview, warm, and only what the check showed. A found book "is in the
 * catalogue"; a book the check did not find "wasn't found in" it (never "isn't
 * in the library"). Never copies, due dates or "available". Indian libraries
 * say "catalogue", others "catalog".
 */
export function shareMessage(title: string, libraryName: string, outcome: ShareOutcome, country?: string | null, m: Messages = currentMessages()): string {
  const catalogue = country === 'IN' ? 'catalogue' : 'catalog';
  // "in the The Library catalogue" would read badly.
  const library = libraryName.trim().replace(/^the\s+/i, '');
  const book = `“${title.trim()}”`;
  return outcome === 'found'
    ? m.share.messageFound(book, library, catalogue)
    : m.share.messageNotFound(book, library, catalogue);
}

/** The message with its link, as WhatsApp sends it. */
export function shareText(title: string, libraryName: string, link: string, outcome: ShareOutcome, country?: string | null, m: Messages = currentMessages()): string {
  return shareMessage(title, libraryName, outcome, country, m) + ' ' + link;
}

/** WhatsApp's own share address (wa.me/?text=): the person chooses the chat in WhatsApp. */
export function whatsappHref(text: string): string {
  return 'https://wa.me/?text=' + encodeURIComponent(text);
}

/** Whether this browser has a share sheet (navigator.share). */
export function canShareSheet(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
}
