import { forwardRef, useId } from 'react';
import { BookFormatGlyph, DashGlyph, ExternalGlyph, FoundGlyph, NotCheckedGlyph, PinGlyph } from '../home/homeIcons';
import type { CardAnswer, LibraryCardModel } from './useLibraryAnswer';
import { MAX_CATALOG_MATCHES, type CatalogMatch, type CheckReason } from '../../api';
import { currentMessages, useMessages, type Messages } from '../../i18n';
import { AnswerShareRow, type ShareTarget } from './AnswerShareRow';

const AUTHOR_SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'phd', 'md', 'dr']);
const normalizeAuthor = (value: string) => value.normalize('NFKD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').normalize('NFC')
  .replace(/[\u200c\u200d]/g, '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
function familyName(name: string): string | null {
  const part = name.includes(',') ? name.split(',')[0] : name;
  const words = normalizeAuthor(part).split(' ').filter(word => word && !AUTHOR_SUFFIXES.has(word) && !/^\d+$/.test(word));
  return words.length ? words[words.length - 1] : null;
}

/**
 * Splits ranked catalog rows into primary matches and different-author title
 * collisions (e.g. another author's book sharing the title). Rows with no
 * author metadata stay in primary; if no row matches the book's author, every
 * row stays in primary so nothing is hidden.
 */
export function splitAuthorMatches(matches: readonly CatalogMatch[], bookAuthors?: readonly string[]): { primary: CatalogMatch[]; other: CatalogMatch[] } {
  const capped = matches.slice(0, MAX_CATALOG_MATCHES);
  const wanted = new Set((bookAuthors || []).map(familyName).filter((name): name is string => Boolean(name && name.length >= 2)));
  if (!wanted.size) return { primary: capped, other: [] };
  const matchesAuthor = (row: CatalogMatch) => {
    if (!row.author?.trim()) return false;
    const have = new Set(normalizeAuthor(row.author).split(' '));
    return [...wanted].some(name => have.has(name));
  };
  if (!capped.some(matchesAuthor)) return { primary: capped, other: [] };
  const primary: CatalogMatch[] = [];
  const other: CatalogMatch[] = [];
  for (const row of capped) {
    if (!row.author?.trim() || matchesAuthor(row)) primary.push(row);
    else other.push(row);
  }
  return { primary, other };
}

// Words for each answer (plan A3, the wording table). `unconfirmed` (the
// catalog answered but did not prove this book) reads as "Couldn't check
// right now", never as "not found", and offers no Try again. Each helper
// takes the messages of a language (the current one by default).
export function answerLabel(answer: CardAnswer, m: Messages = currentMessages()): string {
  switch (answer) {
    case 'found': return m.answer.found;
    case 'not_found': return m.answer.notFound;
    case 'checking': return m.answer.checking;
    case 'unsupported': return m.answer.unsupported;
    default: return m.answer.couldntCheck;
  }
}

/** The sentence under "Checking your library…", true to the library's own time limit. */
export function checkingDescription(slow = false, m: Messages = currentMessages()): string {
  return m.answer.checkingDescription(slow);
}

function description(answer: CardAnswer, m: Messages): string | undefined {
  if (answer === 'not_found') return m.answer.notFoundDescription;
  if (answer === 'unconfirmed') return m.answer.unconfirmedDescription;
  return undefined;
}

/**
 * The sentence under "Couldn’t check right now", true to why the check
 * could not answer. Only a check that ran out of time says the catalog did
 * not answer in time. `busy` (other checks were already waiting for this
 * catalog and its turn came too late) never blames the reader. A reader's
 * check has no request cap, so `budget` gets the general sentence. `details`
 * (the book's details could not be read) never blames the library. Every
 * reason ends by saying the book may still be there.
 */
export function unknownDescription(reason?: CheckReason, m: Messages = currentMessages()): string {
  const a = m.answer;
  switch (reason) {
    case 'timeout': return a.reasonTimeout + a.notMissing;
    case 'blocked': return a.reasonBlocked + a.notMissing;
    case 'unsupported':
    case 'unrecognized':
    case 'configuration': return a.reasonUnsupported + a.notMissing;
    case 'busy': return a.reasonBusy + a.notMissing;
    // The book's details could not be read, so the catalog was not searched.
    case 'details': return a.reasonDetails + a.notMissing;
    case 'unavailable': return a.reasonUnavailable + a.notMissing;
    default: return a.reasonOther + a.notMissing;
  }
}

type LinkKind = Extract<LibraryCardModel, { kind: 'library' }>['catalogLinkKind'];

/** The catalog link's words say where it goes: the book's own record, a search, or the catalog. */
export function catalogLinkText(answer: CardAnswer, kind: LinkKind, m: Messages = currentMessages()): string {
  const a = m.answer;
  if (answer === 'checking') return a.catalogInstead;
  if (answer === 'unsupported') return a.catalogOpen;
  if (answer === 'unknown' || answer === 'unconfirmed') return a.catalogShort;
  if (answer === 'not_found') return kind === 'search' ? a.catalogSearchYourself : a.catalogOpen;
  return kind === 'record' ? a.catalogRecord
    : kind === 'search' ? a.catalogSearch : a.catalogOpen;
}

export const LibraryAnswerCard = forwardRef<HTMLDivElement, { model: LibraryCardModel; onFindLibrary: () => void;
  /** A link to the library's catalog was followed (counted only). */
  onCatalog?: () => void;
  /** Shown only with a found or not-found answer: pass the answer on. */
  share?: ShareTarget;
  /** The book's own authors, used to collapse different-author title collisions. */
  bookAuthors?: readonly string[] }>(
  function LibraryAnswerCard({ model, onFindLibrary, onCatalog, share, bookAuthors }, ref) {
    const matchesId = useId();
    const m = useMessages();
    if (model.kind === 'none') return <section className="library-ask" aria-labelledby="library-ask-heading">
      <h2 id="library-ask-heading">{m.answer.askTitle}</h2>
      <button type="button" className="home-button home-button-outline library-ask-button" aria-haspopup="dialog" onClick={onFindLibrary}><PinGlyph />{m.answer.findMyLibrary}</button>
    </section>;
    const { answer, name, place, catalogUrl, catalogLinkKind, retry, slowCatalog, reason, matches } = model;
    const label = answerLabel(answer, m);
    const tone = answer === 'found' ? 'found' : answer === 'not_found' ? 'not-found' : 'grey';
    const caption = name && place && !name.includes(place) ? name + ' · ' + place : name;
    // A link-only library has no answer to show: no heading and no status mark.
    const linkOnly = answer === 'unsupported';
    const text = answer === 'checking' ? checkingDescription(slowCatalog, m) : linkOnly ? label
      : answer === 'unknown' ? unknownDescription(reason, m) : description(answer, m);
    const { primary: primaryMatches, other: otherMatches } = answer === 'found' && matches && matches.length > 0
      ? splitAuthorMatches(matches, bookAuthors)
      : { primary: [] as CatalogMatch[], other: [] as CatalogMatch[] };
    const renderMatch = (match: CatalogMatch, index: number) => <li key={index}>
      {match.url || catalogUrl
        ? <a href={match.url || catalogUrl} target="_blank" rel="noopener noreferrer" onClick={onCatalog}>{match.title}<span className="visually-hidden">{m.common.opensNewTab}</span></a>
        : <span>{match.title}</span>}
      {match.author && <span className="library-answer-match-author">{match.author}</span>}
      <span className="library-answer-match-icon" aria-hidden="true"><BookFormatGlyph size={15} /></span>
    </li>;
    return <div ref={ref} tabIndex={-1} className={'library-answer library-answer-' + tone} role="group" aria-label={label}
      aria-busy={answer === 'checking' || undefined} data-answer={answer}>
      {!linkOnly && <h2><span className="library-answer-icon" aria-hidden="true">
        {answer === 'found' ? <FoundGlyph /> : answer === 'not_found' ? <DashGlyph /> : <NotCheckedGlyph />}
      </span>{label}</h2>}
      {caption && <p className="library-answer-name">{caption}</p>}
      {answer === 'checking' && <span className="library-answer-progress" aria-hidden="true" />}
      {text && <p>{text}</p>}
      {primaryMatches.length > 0 && <>
        <p id={matchesId}>{m.answer.inCatalog}</p>
        <ul className="library-answer-matches" aria-labelledby={matchesId}>
          {primaryMatches.map(renderMatch)}
        </ul>
        {otherMatches.length > 0 && <details className="library-answer-other">
          <summary>{m.answer.otherMatches(otherMatches.length)}</summary>
          <ul className="library-answer-matches">
            {otherMatches.map(renderMatch)}
          </ul>
        </details>}
      </>}
      <div className="library-answer-actions">
        {retry && <button type="button" className="home-text-button" onClick={retry}>{m.common.tryAgain}</button>}
        {catalogUrl && <a className="library-answer-catalog" href={catalogUrl} target="_blank" rel="noopener noreferrer" onClick={onCatalog}>
          {catalogLinkText(answer, catalogLinkKind, m)}<ExternalGlyph size={16} strokeWidth={2} /><span className="visually-hidden">{m.common.opensNewTab}</span>
        </a>}
        {(answer === 'found' || answer === 'not_found') && <button type="button" className="home-text-button" onClick={onFindLibrary} aria-haspopup="dialog">
          {answer === 'found' ? m.answer.changeLibrary : m.answer.tryAnother}
        </button>}
      </div>
      {(answer === 'found' || answer === 'not_found') && share && <AnswerShareRow target={share} outcome={answer} />}
      {catalogUrl?.startsWith('http:') && <p>{m.answer.insecure}</p>}
    </div>;
  });
