import type { FormEvent } from 'react';
import { useMessages } from '../../i18n';
import { ADVANCED_SEARCH_PANEL_ID } from './AdvancedSearchPanel';
import { BarcodeGlyph, CloseGlyph, SearchGlyph, SlidersGlyph } from './homeIcons';

export const SHELF_SEARCH_ID = 'shelf-search';

/**
 * The search bar that is always at the top of the home screen, with an
 * optional expandable Filters toggle and the scan button inside it. The home
 * screen holds the typed text in memory only: never in the URL, history state
 * or browser storage. `active` is true while results (or a search) are shown;
 * × then also goes back to the shelf. Without `onScan` (desktop widths) there
 * is no scan button: a typed ISBN still goes straight to the book.
 */
export function SearchBar({ value, onChange, onSubmit, onClear, onScan, active = false, filtersOpen = false, activeFilterCount = 0, onToggleFilters }: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
  onClear: () => void;
  onScan?: (opener: HTMLElement) => void;
  active?: boolean;
  filtersOpen?: boolean;
  activeFilterCount?: number;
  onToggleFilters?: () => void;
}) {
  const m = useMessages();
  const submit = (event: FormEvent) => { event.preventDefault(); onSubmit(value); };
  const filtersLabel = filtersOpen
    ? m.search.filtersOpen
    : activeFilterCount > 0
      ? m.search.filtersCount(activeFilterCount)
      : m.search.filtersClosed;
  return <form className={'search-bar' + (active ? ' search-bar-active' : '') + (onScan ? '' : ' search-bar-no-scan')} role="search" onSubmit={submit}>
    <span className="search-bar-icon" aria-hidden="true"><SearchGlyph /></span>
    <input id={SHELF_SEARCH_ID} type="search" aria-label={m.search.label} placeholder={m.search.placeholder} value={value}
      onChange={event => onChange(event.target.value)} maxLength={160} autoComplete="off" spellCheck={false} enterKeyHint="search" />
    {(value || active) && <button type="button" className="search-bar-clear" aria-label={active ? m.search.clearAndBack : m.search.clear} onClick={onClear}><CloseGlyph size={20} /></button>}
    {onToggleFilters && <button type="button" className={'search-bar-filters' + (filtersOpen || activeFilterCount > 0 ? ' is-on' : '')}
      aria-label={filtersLabel} aria-expanded={filtersOpen} aria-controls={ADVANCED_SEARCH_PANEL_ID} onClick={onToggleFilters}>
      <SlidersGlyph size={17} />
      <span className="search-bar-filters-text">{m.search.filters}{activeFilterCount > 0 ? ` · ${activeFilterCount}` : ''}</span>
    </button>}
    {onScan && <button type="button" className="search-bar-scan" aria-label={m.search.scan} onClick={event => onScan(event.currentTarget)}><BarcodeGlyph /></button>}
  </form>;
}
