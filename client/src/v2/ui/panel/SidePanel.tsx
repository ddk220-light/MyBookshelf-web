import { useEffect, useRef, type KeyboardEvent, type MouseEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAccountSession } from '../../auth/AccountSessionProvider';
import { useLibrary } from '../../context';
import { trapTab } from '../home/dialogFocus';
import { ChevronGlyph, CloseGlyph, LibraryGlyph, PersonIcon } from '../home/homeIcons';
import type { ReportOrigin } from './ReportProblemPage';
import { useMessages } from '../../i18n';
import { LanguageSection } from './LanguageSwitch';

/**
 * The left side panel (language, library, account, help). A modal
 * dialog: focus stays inside, Escape and the backdrop close it, and focus
 * returns to the control that opened it. Back closes it too (the home screen
 * opens it as a history entry). "Change" hands over to the library pop-up.
 */
export function SidePanel({ open, onClose, returnFocus, onChangeLibrary, report }: {
  open: boolean; onClose: () => void; returnFocus?: () => HTMLElement | null; onChangeLibrary: () => void; report?: ReportOrigin;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { session, signOut } = useAccountSession();
  const { library, loadingLibrary } = useLibrary();
  const m = useMessages(), p = m.panel;
  // A problem report names the screen under the panel: results or the shelf.
  const reportScreen = (useLocation().state as { search?: unknown } | null)?.search ? 'search' : 'shelf';
  const signedIn = session.status === 'authenticated' && Boolean(session.user);
  // Accounts switched off or not answering: nothing here could work, so the
  // reader simply carries on as a guest without account buttons.
  const accountsAvailable = signedIn || !session.availability;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      dialog.querySelector<HTMLElement>('.side-panel-close')?.focus();
    }
    if (!open && dialog.open) {
      dialog.close();
      returnFocus?.()?.focus();
    }
  }, [open, returnFocus]);

  const trap = (event: KeyboardEvent<HTMLDialogElement>) => trapTab(event, ref.current);
  // The dialog box is the panel itself, so a click on the dialog element outside its box is the backdrop.
  const backdrop = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.target !== ref.current) return;
    const box = ref.current.getBoundingClientRect();
    if (event.clientX > box.right || event.clientX < box.left || event.clientY < box.top || event.clientY > box.bottom) onClose();
  };

  return <dialog ref={ref} className="side-panel" aria-labelledby="settings-title" onKeyDown={trap} onClick={backdrop}
    onCancel={event => { event.preventDefault(); onClose(); }} onClose={() => { if (open) onClose(); }}>
    {open && <>
      <div className="settings-header">
        <h1 id="settings-title">{p.title}</h1>
        <button type="button" className="side-panel-close" aria-label={m.common.close} onClick={onClose}><CloseGlyph /></button>
      </div>
      <p className="settings-intro">{p.intro}</p>
      <LanguageSection />
      <section className="panel-section" aria-labelledby="panel-library">
        <h2 id="panel-library">{p.myLibrary}</h2>
        <div className="panel-library">
          <span className="panel-library-icon" aria-hidden="true"><LibraryGlyph size={20} strokeWidth={1.8} /></span>
          <span className="panel-library-name">{library ? <><strong>{library.name}</strong>{library.city && <span>{library.city}</span>}</> : <strong>{loadingLibrary ? m.common.loading : p.noneChosen}</strong>}</span>
          <button type="button" className="home-text-button" aria-haspopup="dialog" aria-label={library ? p.changeLibrary : p.chooseLibrary} onClick={onChangeLibrary}>{library ? m.common.change : p.choose}</button>
        </div>
        <p>{p.libraryLine}</p>
      </section>
      {accountsAvailable && <section className="panel-section panel-account" aria-labelledby="panel-account">
        <h2 id="panel-account">{p.account}</h2>
        {signedIn ? <>
          <div className="panel-person"><span className="panel-avatar" aria-hidden="true"><PersonIcon size={20} /></span><span className="panel-email">{session.user!.email}</span></div>
          <button type="button" className="home-button home-button-outline panel-button" onClick={() => { void signOut(); }}>{p.logOut}</button>
          <Link className="panel-row panel-row-plain" to="/app/settings/account">{p.accountSettings}<ChevronGlyph /></Link>
        </> : <>
          <p>{p.accountLine}</p>
          <div className="settings-account-buttons">
            <Link className="home-button panel-button" to="/app/account/sign-up" state={{ signUpFrom: 'panel' }}>{p.createAccount}</Link>
            <Link className="home-button home-button-outline panel-button" to="/app/account/sign-in">{p.logIn}</Link>
          </div>
        </>}
      </section>}
      <section className="panel-section" aria-labelledby="panel-reviews">
        <h2 id="panel-reviews">{m.reviews.myReviewsHeading}</h2>
        <Link className="panel-row panel-row-plain" to="/app/reviews">{p.myReviews}<ChevronGlyph /></Link>
      </section>
      <nav className="panel-links" aria-label={p.helpNav}>
        <h2>{p.helpHeading}</h2>
        <Link className="panel-row" to="/app/help">{p.howItWorks}<ChevronGlyph /></Link>
        <Link className="panel-row" to="/app/report" state={report || { reportScreen }}>{p.report}<ChevronGlyph /></Link>
        <Link className="panel-row" to="/app/privacy">{p.privacy}<ChevronGlyph /></Link>
        <Link className="panel-row" to="/app/terms">{p.terms}<ChevronGlyph /></Link>
        <a className="panel-row" href="/about">{p.about}<ChevronGlyph /></a>
      </nav>
    </>}
  </dialog>;
}
