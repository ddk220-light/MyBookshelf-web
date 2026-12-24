import type { FormEvent, KeyboardEvent } from 'react';
import { useMessages } from '../../i18n';
import type { BookSearchFilters } from '../../types';

export const ADVANCED_SEARCH_PANEL_ID = 'advanced-search-panel';

export const SEARCH_LANGUAGES: ReadonlyArray<{ code: string; label: string }> = [
  { code: 'eng', label: 'English' },
  { code: 'hin', label: 'Hindi (हिन्दी)' },
  { code: 'tam', label: 'Tamil (தமிழ்)' },
  { code: 'mar', label: 'Marathi (मराठी)' },
  { code: 'ben', label: 'Bengali (বাংলা)' },
  { code: 'tel', label: 'Telugu (తెలుగు)' },
  { code: 'mal', label: 'Malayalam (മലയാളം)' },
  { code: 'kan', label: 'Kannada (ಕನ್ನಡ)' },
  { code: 'guj', label: 'Gujarati (ગુજરાતી)' },
  { code: 'ori', label: 'Odia (ଓଡ଼ିଆ)' },
  { code: 'pan', label: 'Punjabi (ਪੰਜਾਬੀ)' },
  { code: 'asm', label: 'Assamese (অসমীয়া)' },
  { code: 'san', label: 'Sanskrit (संस्कृत)' },
  { code: 'urd', label: 'Urdu (اردو)' },
  { code: 'spa', label: 'Spanish (Español)' },
  { code: 'jpn', label: 'Japanese (日本語)' },
  { code: 'tha', label: 'Thai (ไทย)' },
];

export function cleanBookFilters(filters: BookSearchFilters): BookSearchFilters {
  const out: BookSearchFilters = {};
  if (filters.title?.trim()) out.title = filters.title.trim();
  if (filters.author?.trim()) out.author = filters.author.trim();
  if (filters.isbn?.trim()) out.isbn = filters.isbn.trim();
  if (filters.subject?.trim()) out.subject = filters.subject.trim();
  if (filters.language?.trim()) out.language = filters.language.trim();
  return out;
}

export function countActiveFilters(filters: BookSearchFilters): number {
  return Object.keys(cleanBookFilters(filters)).length;
}

export function languageLabelFor(code: string): string {
  return SEARCH_LANGUAGES.find(item => item.code === code)?.label || code;
}

/**
 * Expandable Option A Advanced Search panel placed beneath the main search bar.
 * Keeps all typed values strictly in component/tab memory — never in URLs,
 * localStorage, or analytics.
 */
export function AdvancedSearchPanel({
  open,
  filters,
  onChange,
  onSubmit,
  onClear,
  onClose,
}: {
  open: boolean;
  filters: BookSearchFilters;
  onChange: (next: BookSearchFilters) => void;
  onSubmit: () => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const m = useMessages();
  if (!open) return null;

  const set = (key: keyof BookSearchFilters, value: string) => onChange({ ...filters, [key]: value });
  const submit = (event: FormEvent) => { event.preventDefault(); onSubmit(); };
  const keyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      onClose();
    }
  };
  const hasAny = countActiveFilters(filters) > 0;

  return <form id={ADVANCED_SEARCH_PANEL_ID} className="advanced-search-panel" aria-label={m.search.advancedHeading} onSubmit={submit} onKeyDown={keyDown}>
    <div className="advanced-search-grid">
      <label className="advanced-field">
        <span>{m.search.fieldTitle}</span>
        <input type="text" value={filters.title || ''} onChange={e => set('title', e.target.value)}
          placeholder={m.search.fieldTitlePlaceholder} maxLength={160} autoComplete="off" spellCheck={false} enterKeyHint="search" />
      </label>
      <label className="advanced-field">
        <span>{m.search.fieldAuthor}</span>
        <input type="text" value={filters.author || ''} onChange={e => set('author', e.target.value)}
          placeholder={m.search.fieldAuthorPlaceholder} maxLength={120} autoComplete="off" spellCheck={false} enterKeyHint="search" />
      </label>
      <label className="advanced-field">
        <span>{m.search.fieldIsbn}</span>
        <input type="text" inputMode="numeric" value={filters.isbn || ''} onChange={e => set('isbn', e.target.value)}
          placeholder={m.search.fieldIsbnPlaceholder} maxLength={32} autoComplete="off" spellCheck={false} enterKeyHint="search" />
      </label>
      <label className="advanced-field">
        <span>{m.search.fieldSubject}</span>
        <input type="text" value={filters.subject || ''} onChange={e => set('subject', e.target.value)}
          placeholder={m.search.fieldSubjectPlaceholder} maxLength={100} autoComplete="off" spellCheck={false} enterKeyHint="search" />
      </label>
      <label className="advanced-field">
        <span>{m.search.fieldLanguage}</span>
        <select value={filters.language || ''} onChange={e => set('language', e.target.value)}>
          <option value="">{m.search.anyLanguage}</option>
          {SEARCH_LANGUAGES.map(lang => <option key={lang.code} value={lang.code}>{lang.label}</option>)}
        </select>
      </label>
    </div>
    <div className="advanced-search-actions">
      <button type="submit" className="home-button advanced-search-submit">{m.search.applyFilters}</button>
      {hasAny && <button type="button" className="home-text-button" onClick={onClear}>{m.search.clearFilters}</button>}
    </div>
  </form>;
}
