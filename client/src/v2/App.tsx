import {lazy,Suspense,useEffect,useLayoutEffect,useRef,useState} from 'react';
import { Link, Navigate, Route, Routes,useLocation,useNavigate } from 'react-router-dom';
import {AccountSessionProvider,useAccountSession} from './auth/AccountSessionProvider';
import {DeletionReceiptProvider,useDeletionReceipt} from './auth/DeletionReceiptProvider';
import {safeAccountReturn} from './auth/accountClient';
import {EmailChangePage,ProviderReturnPage,CompleteProfilePage} from './ui/account/AccountPages';
import {AccountPage,ChangeEmailPage,ChangePasswordPage,DeleteAccountPage} from './ui/account/AccountScreens';
import {AccountEntryGate} from './ui/account/AccountEntryGate';
import { LibraryStateProvider } from './context';
import { AppFrame } from './ui/AppFrame';
import { ContentDetailPage } from './ui/content/ContentDetailPage';
import { OneShelfRoot } from './OneShelfRoot';
import { HomeScreen } from './ui/home/HomeScreen';
import { ShelfBookPage } from './ui/book/ShelfBookPage';
import { BookReviewsPage } from './reviews/BookReviewsPage';
import { MyReviewsPage } from './reviews/MyReviewsPage';
import { SelectLibraryLink } from './ui/library/SelectLibraryLink';
import { CreateAccountPage, DeletionDonePage, LogInPage, MagicLinkPage, NewPasswordPage, ResetRequestPage, VerifyEmailPage, WelcomePage } from './ui/account/OneShelfAccountPages';
import { ReportProblemPage } from './ui/panel/ReportProblemPage';
import { BookAlertConfirmPage, BookAlertStopPage } from './ui/panel/BookAlertPages';
import { AboutPage, HelpPage, PrivacyPage, TermsPage } from './ui/panel/PolicyPages';
import { LibrariesRedirect, SearchRedirect, SettingsRedirect } from './ui/legacyRedirects';
import { ACCOUNT_ENTRY_PATH } from './ui/desk/layoutMode';

// The owner-only admin view (plan section 6): its own chunk, linked from no
// screen, noindex. The server answers 404 to anyone but the owner.
const AdminPage = lazy(() => import('./ui/admin/AdminPage'));

function NativeAppNotice() {
  return <section className="page-section prose"><h1>Find your next read</h1><p>No sign-in needed.</p><Link className="button-link" to="/">Open my reading shelf</Link></section>;
}

function NotFoundPage() {
  // The frame's "My reading shelf" link above the heading leads back.
  return <section className="page-section prose"><h1>Page not found</h1></section>;
}

const CHECKING_DELAY_MS = 1200;

/**
 * Quiet warm-paper frame while /api/account/session resolves on cold open.
 * Only reveals "Checking your account…" if bootstrap actually stalls past
 * CHECKING_DELAY_MS, eliminating the cold-open flash for normal visits while
 * keeping the escape hatch reachable on slow or offline connections.
 */
function CheckingAccountGate({ onContinueGuest }: { onContinueGuest: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), CHECKING_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  return <div className="app-backdrop"><div className="app-frame one-shelf-frame">
    {slow && <section className="page-section"><p role="status">Checking your account…</p><button type="button" onClick={onContinueGuest}>Continue using this browser</button></section>}
  </div></div>;
}

export function AnonymousWebApp() {
  return <AccountSessionProvider disabledMeansGuest><DeletionReceiptProvider><IdentityApp/></DeletionReceiptProvider></AccountSessionProvider>;
}
function IdentityApp(){
  const {session,continueGuest}=useAccountSession(),navigate=useNavigate(),location=useLocation();
  const prior=useRef<string|null>(null),current=session.status==='authenticated'?session.user?.id||null:null;
  const entryMode=ACCOUNT_ENTRY_PATH.test(location.pathname);
  const {receipt}=useDeletionReceipt();
  const redirect=prior.current!==null&&prior.current!==current&&!entryMode;
  // Navigation renders in a transition, so a fast deletion reply can end the
  // session before the move to the receipt page has rendered. An identity
  // ended by its own deletion always lands on the receipt page, never the shelf.
  const redirectTo=redirect&&receipt?.identity===prior.current?'/app/account/deletion':'/';
  const incomplete=session.status==='authenticated'&&session.needsProfileCompletion&&!entryMode;
  useLayoutEffect(()=>{if(redirect)navigate(redirectTo,{replace:true,state:null});else if(incomplete)navigate('/app/account/complete-profile?returnTo='+encodeURIComponent(safeAccountReturn(location.pathname+location.search)),{replace:true,state:null});prior.current=current;},[current,redirect,redirectTo,incomplete,navigate,location.pathname,location.search]);
  if(redirect||incomplete)return <p role="status">Updating your account…</p>;
  // Mount forms only after bootstrap selects their repository, so a typed
  // public search is not replaced by the checking→guest transition.
  if(session.status==='checking'&&!entryMode)return <CheckingAccountGate onContinueGuest={continueGuest}/>;
  const key=entryMode?'account-entry':session.epoch;
  return <LibraryStateProvider key={key} entryMode={entryMode}><OneShelfRoot><AppFrame><Routes>{appRoutes()}</Routes></AppFrame></OneShelfRoot></LibraryStateProvider>;
}

// The one-shelf app (plan 3.1): the home screen (shelf, search, scan, library
// pop-up and side panel) at the root, the book page, the side panel's pages and the
// account screens. Old addresses redirect (plan Phase 12): Search, Libraries
// and Settings are overlays on the shelf now. There is one account screen
// (plan B6); the older full settings and the "Bring books over" step (the
// merge is automatic now, B5) redirect to it and to the shelf.
// Called as a function (not rendered as a component) so <Routes> sees the
// <Route> elements directly.
function appRoutes() {
  return <>
    <Route path="/select/:slug" element={<SelectLibraryLink />} />
    <Route path="/select" element={<SelectLibraryLink />} />
    <Route path="/" element={<HomeScreen />} />
    <Route path="/app" element={<Navigate to="/" replace />} />
    <Route path="/app/shelf" element={<Navigate to="/" replace />} />
    <Route path="/app/search" element={<SearchRedirect />} />
    <Route path="/app/libraries" element={<LibrariesRedirect />} />
    <Route path="/app/settings" element={<SettingsRedirect />} />
    <Route path="/app/settings/account" element={<AccountPage />}/>
    <Route path="/app/settings/account/email" element={<ChangeEmailPage />}/>
    <Route path="/app/settings/account/password" element={<ChangePasswordPage />}/>
    <Route path="/app/settings/account/delete" element={<DeleteAccountPage />}/>
    <Route path="/app/settings/account/more" element={<Navigate to="/app/settings/account" replace />} />
    <Route path="/app/account/sign-in" element={<AccountEntryGate key="signin" allowProviders warm><LogInPage /></AccountEntryGate>}/>
    <Route path="/app/account/sign-up" element={<AccountEntryGate key="signup" needsEmail allowProviders warm><CreateAccountPage /></AccountEntryGate>}/>
    <Route path="/app/account/magic-link" element={<AccountEntryGate key="magic-link"><MagicLinkPage /></AccountEntryGate>}/>
    <Route path="/app/account/welcome" element={<WelcomePage />}/>
    <Route path="/app/account/verify" element={<AccountEntryGate key="verify"><VerifyEmailPage /></AccountEntryGate>}/>
    <Route path="/app/account/forgot-password" element={<AccountEntryGate key="forgot" needsEmail><ResetRequestPage /></AccountEntryGate>}/>
    <Route path="/app/account/reset-password" element={<AccountEntryGate key="reset"><NewPasswordPage /></AccountEntryGate>}/>
    <Route path="/app/account/email-change" element={<EmailChangePage/>}/>
    <Route path="/app/account/return" element={<ProviderReturnPage/>}/>
    <Route path="/app/account/complete-profile" element={<CompleteProfilePage/>}/>
    <Route path="/app/account/deletion" element={<DeletionDonePage />}/>
    <Route path="/app/account/import" element={<Navigate to="/" replace />}/>
    <Route path="/app/books/:bookKey/reviews" element={<BookReviewsPage />} />
    <Route path="/app/books/:bookKey" element={<ShelfBookPage />} />
    <Route path="/app/reviews" element={<MyReviewsPage />} />
    <Route path="/app/read/:contentKey" element={<ContentDetailPage />} />
    <Route path="/app/report" element={<ReportProblemPage />} />
    <Route path="/app/alerts/confirm" element={<BookAlertConfirmPage />} />
    <Route path="/app/alerts/stop" element={<BookAlertStopPage />} />
    <Route path="/app/privacy" element={<PrivacyPage />} />
    <Route path="/app/terms" element={<TermsPage />} />
    <Route path="/app/about" element={<AboutPage />} />
    <Route path="/app/help" element={<HelpPage />} />
    <Route path="/app/admin" element={<Suspense fallback={<p role="status">Loading…</p>}><AdminPage /></Suspense>} />
    <Route path="/find" element={<Navigate to="/" replace />} />
    <Route path="/privacy" element={<Navigate to="/app/privacy" replace />} />
    <Route path="/login" element={<NativeAppNotice />} />
    <Route path="/connect" element={<NativeAppNotice />} />
    <Route path="*" element={<NotFoundPage />} />
  </>;
}
