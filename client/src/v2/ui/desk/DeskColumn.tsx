import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { webLink, type ProblemScreen } from '../../api';
import { useAccountSession } from '../../auth/AccountSessionProvider';
import { useLibrary } from '../../context';
import { libraryParams, trackEvent } from '../../googleTag';
import type { PublicLibrary } from '../../types';
import { BrandMark, LibraryGlyph, PersonIcon, SearchGlyph, SettingsGlyph } from '../home/homeIcons';
import { LIBRARY_FIELD, LibraryPicker, touchScreen } from '../library/LibraryPickerDialog';
import { offeredLanguages, useMessages } from '../../i18n';
import { LanguageSwitch } from '../panel/LanguageSwitch';

/** Accounts switched off or not answering: no account controls at all (as in the side panel). */
export function useAccountsShown() {
  const { session } = useAccountSession();
  const signedIn = session.status === 'authenticated' && Boolean(session.user);
  return { signedIn, shown: signedIn || !session.availability, email: signedIn ? session.user!.email : null };
}

/** "Kotturpuram, Chennai" under the library's name: its town (and region when there is no town). */
export function libraryPlace(library: PublicLibrary): string {
  return [...new Set([library.district, library.city].filter((part): part is string => Boolean(part)))].join(', ') || library.region || '';
}

/** What a problem report opened here says about the screen beside it. */
export type ReportFrom = { reportScreen: ProblemScreen; reportBookKey?: string };

/** The chosen library: icon tile, name, place and Change library; with none chosen, Find my library. */
function LibrarySection({ onChange }: { onChange: () => void }) {
  const { library, loadingLibrary } = useLibrary();
  const catalog = library?.capabilities.catalogLink ? webLink(library.catalogUrl) : undefined;
  const m = useMessages();
  return <section className="desk-section desk-library" aria-labelledby="desk-library-heading">
    <h2 id="desk-library-heading">{m.panel.myLibrary}</h2>
    {library ? <>
      <div className="desk-library-row">
        <span className="desk-library-icon" aria-hidden="true"><LibraryGlyph size={24} strokeWidth={1.8} /></span>
        <span className="desk-library-name"><strong>{catalog ? <a href={catalog} target="_blank" rel="noreferrer" aria-label={m.common.namedNewTab(library.name)}
          onClick={() => trackEvent('catalog_open', { ...libraryParams(library), event_source: 'shelf' })}>{library.name}</a> : library.name}</strong>{libraryPlace(library) && <span>{libraryPlace(library)}</span>}</span>
      </div>
      <button type="button" className="desk-link desk-change" onClick={onChange}>{m.panel.changeLibrary}</button>
    </> : loadingLibrary ? <p className="desk-library-loading" role="status">{m.common.loading}</p>
      : <button type="button" className="home-button home-button-outline desk-find-library" onClick={onChange}>{m.home.findMyLibrary}</button>}
  </section>;
}

/** Signed out: Create account and Log in. Signed in: the email, Account settings and Log out. */
export function AccountLinks({ replace, onDone, compact = false }: { replace: boolean; onDone?: () => void; compact?: boolean }) {
  const { signOut } = useAccountSession();
  const { signedIn, email } = useAccountsShown();
  const p = useMessages().panel;
  if (signedIn) return <>
    <div className="desk-person"><span className="desk-avatar" aria-hidden="true">{(email || '?').trim().charAt(0).toUpperCase()}</span><span className="desk-email">{email}</span></div>
    <Link className="desk-link" to="/app/settings/account" replace={replace} onClick={onDone}>{p.accountSettings}</Link>
    <button type="button" className="desk-link" onClick={() => { onDone?.(); void signOut(); }}>{p.logOut}</button>
  </>;
  return <div className={'desk-account-buttons' + (compact ? ' is-compact' : '')}>
    <Link className="home-button" to="/app/account/sign-up" state={{ signUpFrom: 'desk' }} replace={replace} onClick={onDone}>{p.createAccount}</Link>
    <Link className="home-button home-button-outline" to="/app/account/sign-in" replace={replace} onClick={onDone}>{p.logIn}</Link>
  </div>;
}

/** Help, Report a problem, Privacy, Terms and About. */
export function HelpLinks({ replace, report, onDone, className = '' }: { replace: boolean; report: ReportFrom; onDone?: () => void; className?: string }) {
  const m = useMessages();
  return <nav className={'desk-help ' + className} aria-label={m.panel.helpNav}>
    <Link to="/app/help" replace={replace} onClick={onDone}>{m.desk.help}</Link>
    <Link to="/app/report" state={report} replace={replace} onClick={onDone}>{m.panel.report}</Link>
    <Link to="/app/privacy" replace={replace} onClick={onDone}>{m.panel.privacy}</Link>
    <Link to="/app/terms" replace={replace} onClick={onDone}>{m.panel.terms}</Link>
    <Link to="/app/about" replace={replace} onClick={onDone}>{m.desk.about}</Link>
  </nav>;
}

/**
 * After the picker closes, focus goes back to `target()`. The column may be
 * drawn again a little later (the chosen library replacing Find my library),
 * which would drop focus with the button it was on, so for a short while
 * focus that has been lost is put back on the current target. Focus the
 * reader has moved somewhere else is left alone.
 */
const SETTLE_MS = 1500;
function returnFocusWhenSettled(target: () => HTMLElement | null) {
  const until = performance.now() + SETTLE_MS;
  const step = () => {
    const active = document.activeElement;
    const lost = !active || active === document.body || !active.isConnected;
    const next = target();
    if (lost && next?.isConnected) next.focus();
    else if (!lost && active !== next) return;
    if (performance.now() < until) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/**
 * The library picker in the left column (DeskLibrary board): in place of the
 * library, account and reading light sections, with the shelf still beside
 * it. Escape and × close it; focus starts in the field (on a touch screen,
 * on "Libraries near me", so the keyboard waits for a tap) and goes back to
 * `returnFocus`.
 */
function ColumnPicker({ onClose, initialQuery, returnFocus }: { onClose: () => void; initialQuery?: string; returnFocus: () => HTMLElement | null }) {
  const titleId = useId(), listId = useId();
  const ref = useRef<HTMLElement>(null);
  const back = useRef(returnFocus);
  back.current = returnFocus;
  useLayoutEffect(() => {
    ref.current?.querySelector<HTMLElement>(touchScreen() ? '.library-near' : LIBRARY_FIELD)?.focus();
    return () => returnFocusWhenSettled(() => back.current());
    // Focus moves in once, when the picker opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const keyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };
  return <section ref={ref} className="desk-picker" aria-labelledby={titleId} onKeyDown={keyDown}>
    <LibraryPicker variant="column" titleId={titleId} listId={listId} onClose={onClose} initialQuery={initialQuery} />
  </section>;
}

/**
 * The permanent left column at wide widths (DeskShelf board): wordmark, My
 * library, Account (none at all when accounts are switched off), Settings
 * (the reading light lives there), and Help / Report a problem / Privacy /
 * Terms / About at the bottom. It narrows
 * while a page is open in the middle slot (DeskBook board) and widens to hold
 * the library picker (DeskLibrary board). Links open their page in the
 * middle slot; with a page already there, they take its place.
 */
export function DeskColumn({ narrow, picking, onChangeLibrary, onClosePicker, pickerQuery, pickerReturn, report, onSettings }: {
  narrow: boolean; picking: boolean; onChangeLibrary: () => void; onClosePicker: () => void; pickerQuery?: string;
  pickerReturn: () => HTMLElement | null; report: ReportFrom; onSettings: () => void;
}) {
  const { shown, signedIn } = useAccountsShown();
  const m = useMessages();
  return <aside className={'desk-column' + (narrow ? ' is-narrow' : '') + (picking ? ' is-picking' : '')} aria-label={m.desk.column}>
    <p className="desk-wordmark"><a href="/about"><BrandMark size={24} />MyBookshelf</a></p>
    {picking ? <ColumnPicker onClose={onClosePicker} initialQuery={pickerQuery} returnFocus={pickerReturn} /> : <>
      <LibrarySection onChange={onChangeLibrary} />
      {shown && <section className="desk-section desk-account" aria-labelledby="desk-account-heading">
        <h2 id="desk-account-heading">{m.panel.account}</h2>
        {!signedIn && <p className="desk-account-line">{m.desk.accountLine}</p>}
        <AccountLinks replace={narrow} />
      </section>}
      {offeredLanguages().length > 1 && <section className="desk-section desk-language" aria-labelledby="desk-language-heading">
        <h2 id="desk-language-heading">{m.language.heading}</h2>
        <LanguageSwitch labelledBy="desk-language-heading" />
      </section>}
      <div className="desk-section" style={{ gap: 4 }}>
        <Link className="desk-link desk-settings" to="/app/reviews" replace={narrow}>
          <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 3.2l2.6 5.3 5.9.85-4.25 4.15 1 5.85L12 16.6l-5.25 2.75 1-5.85L3.5 9.35l5.9-.85L12 3.2z" />
          </svg>
          {m.panel.myReviews}
        </Link>
        <button type="button" className="desk-link desk-settings" aria-haspopup="dialog" onClick={onSettings}><SettingsGlyph size={18} />{m.panel.title}</button>
      </div>
    </>}
    <HelpLinks replace={narrow} report={report} />
  </aside>;
}

/** At rail widths (640–1099 px): Settings, Library, Search, and Account quick actions. */
export function DeskRail({ onSettings, open, onLibrary, libraryOpen = false, onSearch, replace = false }: {
  onSettings: () => void; open: boolean; onLibrary?: () => void; libraryOpen?: boolean; onSearch?: () => void; replace?: boolean;
}) {
  const m = useMessages();
  const { shown, signedIn } = useAccountsShown();
  const settings = m.panel.title;
  const libraryLabel = m.panel.changeLibrary;
  return <aside className="desk-rail" aria-label="MyBookshelf">
    <button type="button" className="rail-button desk-settings" aria-label={settings} title={settings}
      aria-haspopup="dialog" aria-expanded={open} onClick={onSettings}><SettingsGlyph /></button>
    {onLibrary && <button type="button" className="rail-button desk-rail-library" aria-label={libraryLabel} title={libraryLabel}
      aria-haspopup="dialog" aria-expanded={libraryOpen} onClick={onLibrary}><LibraryGlyph size={22} strokeWidth={1.8} /></button>}
    {onSearch && <button type="button" className="rail-button desk-rail-search" aria-label={m.search.label} title={m.search.label}
      onClick={onSearch}><SearchGlyph size={22} strokeWidth={1.8} /></button>}
    {shown && <Link className="rail-button desk-rail-account" to={signedIn ? '/app/settings/account' : '/app/account/sign-in'}
      replace={replace} aria-label={signedIn ? m.panel.accountSettings : m.panel.logIn} title={signedIn ? m.panel.accountSettings : m.panel.logIn}>
      <PersonIcon size={22} strokeWidth={1.8} />
    </Link>}
  </aside>;
}
