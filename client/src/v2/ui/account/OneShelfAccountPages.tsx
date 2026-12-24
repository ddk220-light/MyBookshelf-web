import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, type Location } from 'react-router-dom';
import { useAccountSession } from '../../auth/AccountSessionProvider';
import { AccountApiError, accountRequest, safeAccountReturn } from '../../auth/accountClient';
import { useAccountEntryPending } from '../../auth/entryReadiness';
import { useLinkToken } from '../../auth/linkToken';
import { useDeletionReceipt } from '../../auth/DeletionReceiptProvider';
import { useLibrary } from '../../context';
import { firstTimeFor, signUpSource, trackEvent } from '../../googleTag';
import { currentMessages, useMessages } from '../../i18n';
import { TickGlyph } from '../home/homeIcons';
import { FormAlert } from '../panel/PanelPage';
import { AccountForm, AccountScreen } from './AccountPages';
import { PasswordInput } from './PasswordInput';
import { ProviderEntry } from './ProviderEntry';
import { markSignIn } from '../../storage/guestMerge';

// The account entry screens (production-ready boards CreateAccount, LogIn and
// Welcome; plan B1 to B4 and B10). Every password field has an eye button and
// no rules beyond the maximum length; each error is one short line.

/** The longest password the account service accepts (server accounts/validation.js). */
export const PASSWORD_MAX = 128;
/**
 * The account service still requires a private name at sign-up (PRD AC-02);
 * the form does not ask for one (plan 4.7: accounts hold the email, password,
 * shelf, library and Viewed before), so it sends this fixed word.
 */
export const ACCOUNT_NAME_PLACEHOLDER = 'Reader';

export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** How a failed account request reads to the reader. */
export type Failure = 'offline' | 'limited' | 'unavailable' | 'other';
export function failureOf(error: unknown): Failure {
  if (!(error instanceof AccountApiError)) return 'other';
  if (error.status === 429 || error.code === 'RATE_LIMITED') return 'limited';
  if (error.code === 'NETWORK_ERROR' || error.code === 'INVALID_RESPONSE' || error.status >= 500 || error.status === 0) return 'offline';
  if (error.code === 'ACCOUNT_UNAVAILABLE') return 'unavailable';
  return 'other';
}

/**
 * Where an email typed on one account screen travels to the next (Log in →
 * Forgot password, a failed reset → Log in): router state only, never the
 * address or browser storage.
 */
export type EntryState = { email?: string; from?: 'verify' | 'reset' | 'link' };
export function stateEmail(location: Location): string {
  const email = (location.state as EntryState | null)?.email;
  return typeof email === 'string' && email.length <= 254 ? email : '';
}

export function Field({ label, error, errorId, children }: { label: string; error?: ReactNode; errorId?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return <div className="account-v2-field">
    <label htmlFor={id}>{label}</label>
    {children(id)}
    {error && <FormAlert id={errorId}>{error}</FormAlert>}
  </div>;
}

export function Done({ children }: { children: ReactNode }) {
  return <button type="button" className="home-button sent-button" aria-disabled="true" aria-live="polite"><span className="tick-pop"><TickGlyph /></span>{children}</button>;
}

export function useAlive() {
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  return alive;
}

export function failureAlert(failure: Failure | null, retry: () => void, m = currentMessages()) {
  if (failure === 'offline') return <FormAlert offline action={<button type="button" className="home-text-button" onClick={retry}>{m.common.tryAgain}</button>}>{m.account.couldntConnect}</FormAlert>;
  if (failure === 'limited') return <FormAlert>{m.account.tooManyTries}</FormAlert>;
  if (failure === 'unavailable') return <FormAlert>{m.account.unavailable}</FormAlert>;
  return null;
}

type LogInError = 'credentials' | 'verify' | Failure | null;

/**
 * Log in (LogIn board): "Email me a log-in link" first, the password as the
 * second way. One email field serves both; Enter in the email field asks for
 * the link, Enter in the password field logs in with the password.
 */
export function LogInPage() {
  const entryPending = useAccountEntryPending();
  const { refresh, prepareSignIn } = useAccountSession();
  const navigate = useNavigate(), location = useLocation();
  const [email, setEmail] = useState(() => stateEmail(location));
  const [busy, setBusy] = useState<'link' | 'password' | null>(null);
  const [error, setError] = useState<LogInError>(null);
  const [emailInvalid, setEmailInvalid] = useState(false);
  const [linkSentTo, setLinkSentTo] = useState('');
  const [resent, setResent] = useState(false);
  const [verifySent, setVerifySent] = useState(false);
  const [providerError, setProviderError] = useState<string | null>(null);
  const linkForm = useRef<HTMLFormElement>(null), passwordForm = useRef<HTMLFormElement>(null);
  const emailInput = useRef<HTMLInputElement>(null);
  const typedEmail = useRef('');
  const alive = useAlive();
  const ids = { link: useId(), password: useId(), email: useId() };
  const m = useMessages(), a = m.account;
  const typed = () => email.trim();

  const sendLink = async (address: string) => {
    if (busy || entryPending) return;
    if (!EMAIL.test(address) || address.length > 254) { setEmailInvalid(true); emailInput.current?.focus(); return; }
    setBusy('link'); setError(null); setEmailInvalid(false);
    // The books saved here join this account on their own once its link is opened here.
    markSignIn(address);
    try {
      await accountRequest('/magic-link', { method: 'POST', body: { email: address } });
      if (!alive.current) return;
      if (linkSentTo) setResent(true); else setLinkSentTo(address);
    } catch (failure) {
      if (!alive.current) return;
      const kind = failureOf(failure);
      if (kind === 'other') setEmailInvalid(true); else setError(kind);
    } finally {
      if (alive.current) setBusy(null);
    }
  };

  const logIn = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || entryPending) return;
    const address = typed(), password = String(new FormData(event.currentTarget).get('password') || '');
    if (!address || !password) { setError('credentials'); return; }
    typedEmail.current = address;
    setBusy('password'); setError(null); setVerifySent(false); setEmailInvalid(false);
    prepareSignIn();
    markSignIn(address);
    try {
      const result = await accountRequest<{ returnTo?: string }>('/sign-in', { method: 'POST',
        body: { email: address, password, returnTo: safeAccountReturn(new URLSearchParams(location.search).get('returnTo')) } });
      if (!alive.current) return;
      const checked = await refresh(true);
      if (!alive.current) return;
      if (checked.status !== 'authenticated') throw new AccountApiError('NETWORK_ERROR', 'Couldn’t connect.');
      trackEvent('login', { method: 'password' });
      // The books in this browser join the account on their own (plan B5).
      navigate(safeAccountReturn(result.returnTo || null), { replace: true, state: null });
    } catch (failure) {
      if (!alive.current) return;
      const code = failure instanceof AccountApiError ? failure.code : '';
      setError(code === 'INVALID_CREDENTIALS' ? 'credentials' : code === 'VERIFY_EMAIL_REQUIRED' ? 'verify' : failureOf(failure));
    } finally {
      if (alive.current) setBusy(null);
    }
  };
  const resendVerification = async () => {
    if (!typedEmail.current) return;
    try {
      await accountRequest('/resend-verification', { method: 'POST', body: { email: typedEmail.current } });
      if (alive.current) setVerifySent(true);
    } catch (failure) { if (alive.current) setError(failureOf(failure)); }
  };

  if (linkSentTo) return <AccountScreen title={a.checkEmail}>
    <p>{a.linkOnWay}</p>
    <p className="account-v2-email"><strong>{linkSentTo}</strong></p>
    <p className="account-fine">{a.linkOnce}</p>
    {failureAlert(error === 'offline' || error === 'limited' || error === 'unavailable' ? error : null, () => { void sendLink(linkSentTo); }, m)}
    {resent ? <Done>{a.linkSent}</Done> : <button type="button" className="home-button home-button-outline" disabled={busy === 'link'} onClick={() => { void sendLink(linkSentTo); }}>{busy === 'link' ? a.sending : a.sendAgain}</button>}
    <button type="button" className="home-text-button account-v2-link" onClick={() => { setLinkSentTo(''); setResent(false); setError(null); }}>{a.usePassword}</button>
  </AccountScreen>;

  const wrong = error === 'credentials';
  const emailError = emailInvalid ? a.checkTheEmail : undefined;
  return <AccountScreen title={a.logIn} busy={Boolean(busy)}>
    <p className="account-lede">{a.logInLede}</p>
    <ProviderEntry disabled={Boolean(busy) || entryPending} onError={setProviderError} />
    {providerError && <FormAlert>{providerError}</FormAlert>}
    <form ref={linkForm} id={ids.link} className="account-v2-stack" aria-label={a.linkForm} noValidate
      onSubmit={event => { event.preventDefault(); void sendLink(typed()); }}>
      <div className="account-v2-field">
        <label htmlFor={ids.email}>{a.email}</label>
        <input ref={emailInput} id={ids.email} name="email" type="email" autoComplete="email" maxLength={254} required value={email}
          onChange={event => { setEmail(event.target.value); if (emailInvalid) setEmailInvalid(false); }}
          aria-invalid={wrong || emailInvalid || undefined} aria-describedby={emailError ? 'login-email-error' : wrong ? 'login-error' : undefined} />
        {emailError && <FormAlert id="login-email-error">{emailError}</FormAlert>}
      </div>
      <button type="submit" className="home-button" disabled={Boolean(busy) || entryPending}>{busy === 'link' ? a.sending : a.emailMeLink}</button>
      <p className="account-fine">{a.linkFine}</p>
    </form>
    <div className="account-divider"><span aria-hidden="true" />{a.orPassword}<span aria-hidden="true" /></div>
    <form ref={passwordForm} id={ids.password} className="account-v2-stack" aria-label={a.passwordForm} noValidate onSubmit={event => { void logIn(event); }}>
      <Field label={a.password}>{id => <PasswordInput id={id} name="password" autoComplete="current-password" required
        aria-invalid={wrong || undefined} aria-describedby={wrong ? 'login-error' : undefined} />}</Field>
      {wrong && <FormAlert id="login-error">{a.wrong}</FormAlert>}
      {error === 'verify' && (verifySent ? <FormAlert action={<span className="form-alert-done"><TickGlyph size={18} />{a.linkSent}</span>}>{a.notVerified}</FormAlert>
        : <FormAlert action={<button type="button" className="home-text-button" onClick={() => { void resendVerification(); }}>{a.sendLink}</button>}>{a.notVerified}</FormAlert>)}
      {failureAlert(error === 'credentials' || error === 'verify' ? null : error, () => passwordForm.current?.requestSubmit(), m)}
      {error === 'other' && <FormAlert>{a.couldntLogIn}</FormAlert>}
      <button type="submit" className="home-button home-button-outline" disabled={Boolean(busy) || entryPending}>{busy === 'password' ? a.loggingIn : a.logInWithPassword}</button>
      {error !== 'offline' && <Link className="home-text-button account-v2-link account-start" to="/app/account/forgot-password" state={{ email: typed() } satisfies EntryState}>{a.forgot}</Link>}
    </form>
    <p className="account-switch">{a.newHere} <Link to="/app/account/sign-up" state={{ signUpFrom: 'log_in' }}>{a.createAnAccount}</Link></p>
  </AccountScreen>;
}

type CreateErrors = { email?: 'invalid' | 'used'; password?: 'long' };

/** Create account (CreateAccount board): a welcome, email, password, what happens next. */
export function CreateAccountPage() {
  const entryPending = useAccountEntryPending();
  const [busy, setBusy] = useState(false);
  const [fields, setFields] = useState<CreateErrors>({});
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sentTo, setSentTo] = useState('');
  const [sentKind, setSentKind] = useState<'verify' | 'link'>('verify');
  const [resent, setResent] = useState(false);
  const [providerError, setProviderError] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const alive = useAlive();
  const m = useMessages(), a = m.account;
  // Google Analytics: the form shown (once per history entry) and where from;
  // each try and how it ended. Never the email.
  const location = useLocation();
  useEffect(() => {
    if (firstTimeFor('sign_up_start ' + location.key)) trackEvent('sign_up_start', { event_source: signUpSource(location.state) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);
  const submitted = (outcome: 'sent' | 'fix_email' | 'fix_password' | 'used' | 'error') => trackEvent('sign_up_submit', { outcome });
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || entryPending) return;
    const data = new FormData(event.currentTarget);
    const email = String(data.get('email') || '').trim(), password = String(data.get('password') || '');
    const next: CreateErrors = {};
    if (!EMAIL.test(email) || email.length > 254) next.email = 'invalid';
    // No rules: any password, as long as one character is typed.
    if (!password) next.password = undefined;
    else if ([...password].length > PASSWORD_MAX) next.password = 'long';
    setFields(next); setFailure(null);
    if (next.email || next.password || !password) {
      submitted(next.email ? 'fix_email' : 'fix_password');
      event.currentTarget.querySelector<HTMLInputElement>(next.email ? 'input[name="email"]' : 'input[name="password"]')?.focus();
      return;
    }
    setBusy(true);
    markSignIn(email);
    try {
      await accountRequest('/sign-up', { method: 'POST', body: { name: ACCOUNT_NAME_PLACEHOLDER, email, password } });
      submitted('sent');
      if (alive.current) { setSentKind('verify'); setSentTo(email); }
    } catch (error) {
      const code = error instanceof AccountApiError ? error.code : '';
      submitted(code === 'USER_ALREADY_EXISTS' || code === 'EMAIL_IN_USE' ? 'used' : code === 'INVALID_INPUT' ? (error instanceof Error && /characters or fewer/i.test(error.message) ? 'fix_password' : 'fix_email') : 'error');
      if (!alive.current) return;
      // The service answers a used email like a new one (PRD AC-02), so "used"
      // appears only if it ever reports the address as taken.
      if (code === 'USER_ALREADY_EXISTS' || code === 'EMAIL_IN_USE') setFields({ email: 'used' });
      else if (code === 'INVALID_INPUT' && error instanceof Error && /characters or fewer/i.test(error.message)) setFields({ password: 'long' });
      else if (code === 'INVALID_INPUT') setFields({ email: 'invalid' });
      else setFailure(failureOf(error) === 'other' ? 'offline' : failureOf(error));
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const sendMagicLink = async () => {
    if (busy || entryPending) return;
    const input = form.current?.querySelector<HTMLInputElement>('input[name="email"]');
    const email = String(input?.value || '').trim();
    if (!EMAIL.test(email) || email.length > 254) {
      setFields({ email: 'invalid' }); setFailure(null); submitted('fix_email'); input?.focus();
      return;
    }
    setFields({}); setFailure(null); setBusy(true);
    markSignIn(email);
    try {
      await accountRequest('/magic-link', { method: 'POST', body: { email } });
      submitted('sent');
      if (alive.current) { setSentKind('link'); setSentTo(email); }
    } catch (error) {
      submitted('error');
      if (alive.current) setFailure(failureOf(error) === 'other' ? 'offline' : failureOf(error));
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const resend = async () => {
    try {
      await accountRequest(sentKind === 'link' ? '/magic-link' : '/resend-verification', { method: 'POST', body: { email: sentTo } });
      if (alive.current) setResent(true);
    } catch (error) { if (alive.current) setFailure(failureOf(error) === 'other' ? 'offline' : failureOf(error)); }
  };
  if (sentTo) return <AccountScreen title={a.checkEmail}>
    <p>{a.signUpSent}</p>
    <p className="account-v2-email"><strong>{sentTo}</strong></p>
    {sentKind === 'link' && <p className="account-fine">{a.linkOnce}</p>}
    {failureAlert(failure, () => { setFailure(null); void resend(); }, m)}
    {resent ? <Done>{a.linkSent}</Done> : <button type="button" className="home-button home-button-outline" onClick={() => { void resend(); }}>{a.sendAgain}</button>}
    <Link className="home-text-button account-v2-link" to="/app/account/sign-in" state={{ email: sentTo } satisfies EntryState}>{a.logIn}</Link>
  </AccountScreen>;
  const emailError = fields.email === 'invalid' ? a.checkTheEmail : fields.email === 'used' ? a.emailUsed : undefined;
  const passwordError = fields.password === 'long' ? a.tooLong(PASSWORD_MAX) : undefined;
  return <AccountForm title={a.welcomeTitle} formRef={form} busy={busy} onSubmit={event => { void submit(event); }} noValidate
    lede={a.signUpLede}
    after={<>
      <div className="account-next">
        <h2>{a.nextHeading}</h2>
        <ol>
          <li>{a.nextLink}</li>
          <li>{a.nextOpen}</li>
          <li>{a.nextShelf}</li>
        </ol>
      </div>
      <p className="account-switch">{a.haveAccount} <Link to="/app/account/sign-in">{a.logIn}</Link></p>
      <p className="account-fine account-terms">{a.termsBefore}<Link to="/app/terms">{a.termsLink}</Link>{a.termsBetween}<Link to="/app/privacy">{a.privacyLink}</Link>{a.termsAfter}</p>
    </>}>
    <ProviderEntry disabled={busy || entryPending} onError={setProviderError} />
    {providerError && <FormAlert>{providerError}</FormAlert>}
    <div className="account-v2-field">
      <label htmlFor="signup-email">{a.email}</label>
      <input id="signup-email" name="email" type="email" autoComplete="email" maxLength={254} required aria-invalid={Boolean(emailError) || undefined} aria-describedby={emailError ? 'signup-email-error' : undefined}
        onChange={() => { if (fields.email) setFields({ ...fields, email: undefined }); }} />
      {emailError && <FormAlert id="signup-email-error" action={fields.email === 'used' ? <Link className="home-text-button" to="/app/account/sign-in">{a.logIn}</Link> : undefined}>{emailError}</FormAlert>}
    </div>
    <div className="account-v2-field">
      <label htmlFor="signup-password">{a.password}</label>
      <PasswordInput id="signup-password" name="password" autoComplete="new-password" required aria-invalid={Boolean(passwordError) || undefined} aria-describedby={passwordError ? 'signup-password-error' : undefined}
        onChange={() => { if (fields.password) setFields({ ...fields, password: undefined }); }} />
      {passwordError && <FormAlert id="signup-password-error">{passwordError}</FormAlert>}
    </div>
    {failureAlert(failure, () => form.current?.requestSubmit(), m)}
    <button type="submit" className="home-button" disabled={busy || entryPending}>{busy ? a.creating : a.create}</button>
    <button type="button" className="home-button home-button-outline" disabled={busy || entryPending} onClick={() => { void sendMagicLink(); }}>{a.emailMeLink}</button>
    <p className="account-fine">{a.linkFine}</p>
  </AccountForm>;
}

/** Forgot password: email, Send reset link → Link sent. The email typed on Log in comes along. */
export function ResetRequestPage() {
  const entryPending = useAccountEntryPending();
  const location = useLocation();
  const [busy, setBusy] = useState(false), [sent, setSent] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const alive = useAlive();
  const [initialEmail] = useState(() => stateEmail(location));
  const m = useMessages(), a = m.account;
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || sent || entryPending) return;
    const email = String(new FormData(event.currentTarget).get('email') || '').trim();
    if (!EMAIL.test(email)) { setInvalid(true); return; }
    setBusy(true); setInvalid(false); setFailure(null);
    try {
      await accountRequest('/forgot-password', { method: 'POST', body: { email } });
      if (alive.current) setSent(true);
    } catch (error) {
      if (alive.current) { const kind = failureOf(error); if (kind === 'other') setInvalid(true); else setFailure(kind); }
    } finally { if (alive.current) setBusy(false); }
  };
  return <AccountForm title={a.resetTitle} formRef={form} busy={busy} onSubmit={event => { void submit(event); }} noValidate>
    <Field label={a.email} error={invalid ? a.checkTheEmail : undefined} errorId="reset-email-error">{id =>
      <input id={id} name="email" type="email" autoComplete="email" maxLength={254} required readOnly={sent} defaultValue={initialEmail} aria-invalid={invalid || undefined} aria-describedby={invalid ? 'reset-email-error' : undefined} />}</Field>
    {failureAlert(failure, () => form.current?.requestSubmit(), m)}
    {sent ? <Done>{a.linkSent}</Done> : <button type="submit" className="home-button" disabled={busy || entryPending}>{busy ? a.sending : a.sendReset}</button>}
  </AccountForm>;
}

/** Where a link that signed the reader in lands: Welcome, or Log in with the email filled. */
function useSignedInFromLink(from: NonNullable<EntryState['from']>) {
  const { refresh } = useAccountSession(), navigate = useNavigate();
  return async (reply: { signedIn?: boolean; email?: string }, alive: { current: boolean }) => {
    const checked = reply.signedIn ? await refresh(true) : null;
    if (!alive.current) return;
    // An email confirmed by its link is the sign-up; the other links log in.
    if (checked?.status === 'authenticated') trackEvent(from === 'verify' ? 'sign_up' : 'login', { method: from === 'link' ? 'link' : 'password' });
    // The token leaves the address with this page (replace).
    if (checked?.status === 'authenticated') navigate('/app/account/welcome', { replace: true, state: { from } satisfies EntryState });
    else navigate('/app/account/sign-in', { replace: true, state: { email: reply.email } satisfies EntryState });
  };
}

type LinkKind = 'verify' | 'magic-link' | 'reset';
type LinkAccount = { status: 'checking' | 'valid' | 'expired' | Failure; email?: string };
/**
 * Which account an emailed link is for, asked before the reader taps (the
 * page says "Log in as <email>", so a link someone else sent is not opened
 * blind). Nothing is used up; a link that would not work tells nothing.
 */
function useLinkAccount(kind: LinkKind, token: string): [LinkAccount, () => void] {
  const [account, setAccount] = useState<LinkAccount>(() => ({ status: token ? 'checking' : 'expired' }));
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!token) { setAccount({ status: 'expired' }); return; }
    let alive = true;
    setAccount(current => current.status === 'valid' ? current : { status: 'checking' });
    accountRequest<{ email?: string }>('/link-info', { method: 'POST', body: { kind, token } }).then(
      reply => { if (alive) setAccount(typeof reply.email === 'string' ? { status: 'valid', email: reply.email } : { status: 'expired' }); },
      error => { if (alive) { const failure = failureOf(error); setAccount({ status: failure === 'other' ? 'expired' : failure }); } },
    );
    return () => { alive = false; };
  }, [kind, token, attempt]);
  return [account, () => setAttempt(n => n + 1)];
}

/** The address a link is for, named on the page. */
function LinkAddress({ email }: { email?: string }) {
  const a = useMessages().account;
  return email ? <div className="account-signed-as"><span>{a.linkFor}</span><strong>{email}</strong></div> : null;
}

function ExpiredLink({ title, to, email }: { title: string; to: string; email?: string }) {
  const a = useMessages().account;
  return <AccountScreen title={title}>
    <FormAlert>{a.linkExpired}</FormAlert>
    <Link className="home-button" to={to} replace state={email ? { email } satisfies EntryState : null}>{a.requestNewLink}</Link>
  </AccountScreen>;
}

/** The reset link: a new password, then signed in (Welcome). */
export function NewPasswordPage() {
  const entryPending = useAccountEntryPending();
  const { prepareSignIn } = useAccountSession();
  const token = useLinkToken();
  const location = useLocation();
  const [link] = useLinkAccount('reset', token);
  const [busy, setBusy] = useState(false);
  const [tooLong, setTooLong] = useState(false);
  const [expired, setExpired] = useState(!token);
  const [failure, setFailure] = useState<Failure | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const alive = useAlive();
  const signedIn = useSignedInFromLink('reset');
  const m = useMessages(), a = m.account;
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || entryPending || !token) return;
    const password = String(new FormData(event.currentTarget).get('password') || '');
    if (!password) { event.currentTarget.querySelector<HTMLInputElement>('input[name="password"]')?.focus(); return; }
    if ([...password].length > PASSWORD_MAX) { setTooLong(true); return; }
    setBusy(true); setTooLong(false); setFailure(null);
    prepareSignIn();
    try {
      const reply = await accountRequest<{ signedIn?: boolean; email?: string }>('/reset-password', { method: 'POST', body: { token, password } });
      await signedIn(reply, alive);
    } catch (error) {
      if (!alive.current) return;
      const code = error instanceof AccountApiError ? error.code : '';
      const message = error instanceof Error ? error.message : '';
      if (code === 'INVALID_INPUT' && /characters or fewer/i.test(message)) setTooLong(true);
      else if (code === 'LINK_EXPIRED' || code === 'INVALID_INPUT') setExpired(true);
      else setFailure(failureOf(error) === 'other' ? 'offline' : failureOf(error));
    } finally { if (alive.current) setBusy(false); }
  };
  // The email is kept when the page could learn it before the link ran out.
  if (expired || link.status === 'expired') return <ExpiredLink title={a.newPassword} to="/app/account/forgot-password" email={link.email || stateEmail(location)} />;
  return <AccountForm title={a.newPassword} formRef={form} busy={busy} onSubmit={event => { void submit(event); }} noValidate>
    <LinkAddress email={link.email} />
    <Field label={a.newPassword} errorId="new-password-error" error={tooLong ? a.tooLong(PASSWORD_MAX) : undefined}>{id =>
      <PasswordInput id={id} name="password" autoComplete="new-password" required aria-invalid={tooLong || undefined} aria-describedby={tooLong ? 'new-password-error' : undefined} />}</Field>
    {failureAlert(failure, () => form.current?.requestSubmit(), m)}
    <button type="submit" className="home-button" disabled={busy || entryPending}>{busy ? a.saving : a.savePassword}</button>
  </AccountForm>;
}

/**
 * The verification link: one tap (a mail scanner opening the page spends
 * nothing), then signed in (Welcome). The page first names the account.
 */
export function VerifyEmailPage() {
  const a = useMessages().account;
  return <LinkSignInPage kind="verify" title={a.verifyTitle} path="/verify-email" from="verify"
    lede={a.verifyLede} />;
}

/** The emailed log-in link (B10): one tap logs in on this device, as the account the page names. */
export function MagicLinkPage() {
  const a = useMessages().account;
  return <LinkSignInPage kind="magic-link" title={a.logIn} path="/magic-link/verify" from="link"
    lede={a.linkLede} />;
}

function LinkSignInPage({ kind, title, path, from, lede }: { kind: LinkKind; title: string; path: string; from: 'verify' | 'link'; lede: string }) {
  const entryPending = useAccountEntryPending();
  const { prepareSignIn } = useAccountSession();
  const token = useLinkToken();
  const [link, checkAgain] = useLinkAccount(kind, token);
  const [busy, setBusy] = useState(false);
  const [expired, setExpired] = useState(!token);
  const [failure, setFailure] = useState<Failure | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const alive = useAlive();
  const signedIn = useSignedInFromLink(from);
  const m = useMessages(), a = m.account;
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || entryPending || !token || link.status !== 'valid') return;
    setBusy(true); setFailure(null);
    prepareSignIn();
    try {
      const reply = await accountRequest<{ signedIn?: boolean; email?: string }>(path, { method: 'POST', body: { token } });
      await signedIn(from === 'link' ? { ...reply, signedIn: true } : reply, alive);
    } catch (error) {
      if (!alive.current) return;
      const kind = failureOf(error);
      if (kind === 'other') setExpired(true); else setFailure(kind);
    } finally { if (alive.current) setBusy(false); }
  };
  if (expired || link.status === 'expired') return <ExpiredLink title={title} to="/app/account/sign-in" email={link.email} />;
  const checking = link.status === 'checking';
  const lookup = link.status === 'offline' || link.status === 'limited' || link.status === 'unavailable' ? link.status : null;
  return <AccountForm title={title} formRef={form} busy={busy || checking} onSubmit={event => { void submit(event); }} lede={lede}>
    {lookup ? failureAlert(lookup, checkAgain, m) : failureAlert(failure, () => form.current?.requestSubmit(), m)}
    {checking && <p role="status" className="account-fine">{a.checkingLink}</p>}
    {link.status === 'valid' && <button type="submit" className="home-button account-v2-wrap" disabled={busy || entryPending}>{busy ? a.loggingIn : a.logInAs(link.email || '')}</button>}
    {link.status === 'valid' && <p className="account-fine">{a.notYou} <Link to="/app/account/sign-in" replace>{a.ownEmail}</Link></p>}
  </AccountForm>;
}

/** Welcome (board): signed in after an emailed link or a new password, with what came over from this device. */
export function WelcomePage() {
  const { session } = useAccountSession();
  const library = useLibrary();
  const location = useLocation();
  const from = (location.state as EntryState | null)?.from;
  const a = useMessages().account;
  if (session.status !== 'authenticated') return <AccountScreen title={a.logInToContinue}>
    <Link className="home-button" to="/app/account/sign-in" replace>{a.logIn}</Link>
  </AccountScreen>;
  const merged = library.mergeResult;
  const saved = merged?.savedAdded ?? 0;
  return <AccountScreen title={a.signedInTitle} className="account-welcome" icon={<WelcomeGlyph />}>
    <p className="account-lede">{from === 'reset' ? a.ledeReset
      : from === 'link' ? a.ledeLink
        : a.ledeVerify}</p>
    {library.mergeOffer ? <MergeOffer /> : merged === undefined ? <p role="status" className="account-fine">{a.bringing}</p>
      : <div className="account-came" role="status">
        <h2>{saved > 0 ? a.cameWith : a.yourShelf}</h2>
        <ul>
          {saved > 0 && <li>{a.savedMoved(saved)}</li>}
          {library.library && <li>{a.yourLibraryIs(library.library.name)}</li>}
          <li>{a.syncLine}</li>
        </ul>
      </div>}
    <div className="account-signed-as"><span>{a.signedInAs}</span><strong>{session.user?.email}</strong></div>
    <Link className="home-button" to="/" replace>{a.goToShelf}</Link>
    <Link className="home-text-button account-v2-link" to="/app/settings/account">{a.accountSettings}</Link>
  </AccountScreen>;
}

/**
 * Asked once when the account that signed in is not the one this browser
 * asked for (for example a link someone else sent): nothing is sent until the
 * reader says so; "Not now" is remembered for that account.
 */
export function MergeOffer({ className = 'account-came' }: { className?: string }) {
  const library = useLibrary();
  const [busy, setBusy] = useState(false);
  const offer = library.mergeOffer;
  const m = useMessages();
  if (!offer || !library.answerMerge) return null;
  const answer = async (add: boolean) => {
    setBusy(true);
    try { await library.answerMerge?.(add); } finally { setBusy(false); }
  };
  return <div className={className} role="group" aria-label={m.account.mergeGroup}>
    <p>{m.account.mergeQuestion(offer.count, offer.email)}</p>
    <div className="account-offer-actions">
      <button type="button" className="home-button" disabled={busy} onClick={() => { void answer(true); }}>{m.account.addThem}</button>
      <button type="button" className="home-button home-button-outline" disabled={busy} onClick={() => { void answer(false); }}>{m.common.notNow}</button>
    </div>
  </div>;
}

function WelcomeGlyph() {
  return <svg aria-hidden="true" width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><path d="M8 12.5l2.8 2.8L16.5 9.5" /></svg>;
}

/** After Delete: access has ended; the receipt is checked again until cleanup is recorded. */
export function DeletionDonePage() {
  const { receipt, check } = useDeletionReceipt();
  const attempts = useRef({ operationId: '', count: 0 });
  useEffect(() => {
    if (!receipt || receipt.busy || !['pending', 'accepted'].includes(receipt.status)) return;
    if (attempts.current.operationId !== receipt.operationId) attempts.current = { operationId: receipt.operationId, count: 0 };
    if (attempts.current.count >= 12) return;
    const timer = setTimeout(() => { attempts.current.count++; void check(); }, 5000);
    return () => clearTimeout(timer);
  }, [receipt, check]);
  if (receipt?.busy && receipt.status === 'unknown') return <AccountForm title="Deleting…" busy><p role="status" className="visually-hidden">Deleting your account</p></AccountForm>;
  const confirmed = receipt && ['accepted', 'pending', 'cleaned'].includes(receipt.status);
  if (confirmed) return <AccountForm title="Account deleted">
    <p>Access to your account has ended. We’ll email you to confirm.</p>
    {receipt.status === 'pending' && <p role="status">We’re still recording your request for cleanup.</p>}
    {receipt.status === 'accepted' && <p role="status">Your account data is scheduled for cleanup.</p>}
    <Link className="home-button" to="/" replace>Back to my reading shelf</Link>
  </AccountForm>;
  return <AccountForm title="Couldn’t confirm">
    <FormAlert offline={Boolean(receipt)}>{receipt ? 'Deletion not confirmed' : 'Nothing to show here'}</FormAlert>
    {receipt && <button type="button" className="home-button" disabled={receipt.busy} onClick={() => { void check(); }}>{receipt.busy ? 'Checking…' : 'Check again'}</button>}
    <Link className="home-button home-button-outline" to="/" replace>Back to my reading shelf</Link>
  </AccountForm>;
}
