import { useMessages } from '../../i18n';
import { LanguageRow } from '../panel/LanguageSwitch';

/**
 * Cold open: nothing saved yet (SuggestFirstOpen and DeskSuggestFirst
 * boards). "Ready to search" and one line stand above a larger search bar,
 * which both searches and, on phones and the rail, scans; there are no
 * separate buttons and no empty shelves (owner decisions,
 * docs/plans/2026-11-14-desktop-and-shelf-suggestions.md). The top bar draws
 * this above the search bar; the five suggested books stand below it.
 */
export function EmptyShelf() {
  const m = useMessages();
  return <div className="empty-shelf">
    <h1>{m.home.readyToSearch}</h1>
    <p>{m.home.coldLine}</p>
    {/* The language choice is easy to find on a first visit (plan: language choice). */}
    <LanguageRow />
  </div>;
}
