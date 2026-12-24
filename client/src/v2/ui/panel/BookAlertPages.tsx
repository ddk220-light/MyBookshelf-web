import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { publicApi } from '../../api';
import { trackEvent } from '../../googleTag';
import { useMessages } from '../../i18n';
import { FormAlert, PanelPage } from './PanelPage';

/**
 * The token of a book-alert email link: after "#", so it never reaches a
 * server log. It is taken out of the address at once (a replace in history)
 * so it does not stay in the browser's history or get shared by mistake, and
 * kept in memory for this page (a redraw reads it again from here).
 */
let taken: { path: string; token: string } | null = null;
function readToken(path: string, hash: string): string {
  try {
    const fromHash = new URLSearchParams(hash.replace(/^#/, '')).get('token');
    if (fromHash !== null) taken = { path, token: fromHash.length <= 200 ? fromHash : '' };
  } catch { /* no token */ }
  return taken?.path === path ? taken.token : '';
}
export const bookAlertTokenForTests = { clear: () => { taken = null; } };

type Step<T> = { kind: 'working' } | { kind: 'done'; value: T } | { kind: 'bad' } | { kind: 'failed' };

// One request per token and attempt for this page load: a redraw (or React's
// development double mount) waits for the same answer and counts it once.
const runs = new Map<string, Promise<unknown>>();

/** Runs one request with the token the page was opened with; `after` runs once with its answer. */
function useTokenRequest<T>(name: string, run: (token: string) => Promise<T>, after: (value: T) => void) {
  const location = useLocation();
  const navigate = useNavigate();
  const [token] = useState(() => readToken(location.pathname, location.hash));
  useEffect(() => {
    if (location.hash) navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: location.state });
  }, [location.hash, location.pathname, location.search, location.state, navigate]);
  const [step, setStep] = useState<Step<T>>(() => (token ? { kind: 'working' } : { kind: 'bad' }));
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!token) return;
    const key = [name, token, attempt].join(' ');
    let pending = runs.get(key) as Promise<T> | undefined;
    if (!pending) {
      pending = run(token).then(value => { after(value); return value; });
      runs.set(key, pending);
      pending.catch(() => runs.delete(key));
    }
    let alive = true;
    pending.then(value => { if (alive) setStep({ kind: 'done', value }); },
      (error: { status?: number }) => { if (alive) setStep(error?.status === 400 ? { kind: 'bad' } : { kind: 'failed' }); });
    return () => { alive = false; };
    // `name`, `run` and `after` are fixed for the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, attempt]);
  return { token, step, retry: () => { setStep({ kind: 'working' }); setAttempt(value => value + 1); } };
}

type Press = { kind: 'idle' } | { kind: 'sending' } | { kind: 'confirmed'; title: string; library: string } | { kind: 'expired' } | { kind: 'failed' };

/**
 * /app/alerts/confirm#token=… (remember-us plan, pick 1). Opening the link
 * only shows which book and library the alert is for (a read that changes
 * nothing), so a mail scanner that follows links and runs scripts switches
 * nothing on. Only the reader's press of "Yes, send me this alert" confirms.
 */
export function BookAlertConfirmPage() {
  const m = useMessages();
  const w = m.bookAlert;
  const { token, step, retry } = useTokenRequest('preview', value => publicApi.previewBookAlert(value), () => undefined);
  const [press, setPress] = useState<Press>({ kind: 'idle' });
  // After the press the heading changes; move focus to it so it is read out.
  useEffect(() => { if (press.kind === 'confirmed' || press.kind === 'expired') document.getElementById('panel-page-title')?.focus(); }, [press.kind]);

  const confirm = async () => {
    if (press.kind === 'sending') return;
    setPress({ kind: 'sending' });
    try {
      const value = await publicApi.confirmBookAlert(token);
      trackEvent('book_alert_confirm', { outcome: value.status });
      setPress(value.status === 'confirmed' ? { kind: 'confirmed', title: value.title, library: value.library } : { kind: 'expired' });
    } catch (error) {
      setPress((error as { status?: number })?.status === 400 ? { kind: 'expired' } : { kind: 'failed' });
    }
  };

  const shown = step.kind === 'done' ? step.value : null;
  const on = press.kind === 'confirmed' ? press : shown?.status === 'confirmed' ? shown : null;
  const expired = press.kind === 'expired' || step.kind === 'bad' || shown?.status === 'expired';
  const asking = !on && !expired && shown?.status === 'pending' ? shown : null;
  const heading = on ? w.onHeading : expired ? w.expiredHeading : asking ? w.askHeading : w.pageTitle;
  return <PanelPage title={heading} documentTitle={w.pageTitle} className="book-alert-page">
    {step.kind === 'working' && <p role="status">{w.opening}</p>}
    {on && <p>{w.onBody(on.title, on.library)}</p>}
    {expired && <p>{w.expiredBody}</p>}
    {asking && <>
      <p>{w.askBody(asking.title, asking.library)}</p>
      {press.kind === 'failed' && <FormAlert>{w.pageFailed}</FormAlert>}
      <button type="button" className="home-button book-alert-confirm" aria-busy={press.kind === 'sending' || undefined} disabled={press.kind === 'sending'}
        onClick={() => { void confirm(); }}>{press.kind === 'sending' ? w.confirming : w.confirmButton}</button>
    </>}
    {step.kind === 'failed' && <FormAlert action={<button type="button" className="home-text-button" onClick={retry}>{m.common.tryAgain}</button>}>{w.pageFailed}</FormAlert>}
    {step.kind !== 'working' && press.kind !== 'sending' && <Link className={asking ? 'home-text-button book-alert-back' : 'home-button book-alert-back'} to="/">{w.backToShelf}</Link>}
  </PanelPage>;
}

/** /app/alerts/stop#token=… : stops one alert, or every alert of the address, without asking why. */
export function BookAlertStopPage() {
  const m = useMessages();
  const w = m.bookAlert;
  const { step, retry } = useTokenRequest('stop', token => publicApi.stopBookAlert(token),
    () => trackEvent('book_alert_stop', { method: 'link' }));
  const all = step.kind === 'done' && step.value.scope === 'all';
  const heading = step.kind === 'done' ? (all ? w.stoppedAllHeading : w.stoppedHeading) : w.pageTitle;
  return <PanelPage title={heading} documentTitle={w.pageTitle} className="book-alert-page">
    {step.kind === 'working' && <p role="status">{w.stopping}</p>}
    {step.kind === 'done' && <p>{all ? w.stoppedAllBody : w.stoppedBody}</p>}
    {step.kind === 'bad' && <FormAlert>{w.badLink}</FormAlert>}
    {step.kind === 'failed' && <FormAlert action={<button type="button" className="home-text-button" onClick={retry}>{m.common.tryAgain}</button>}>{w.pageFailed}</FormAlert>}
    {step.kind !== 'working' && <Link className="home-button book-alert-back" to="/">{w.backToShelf}</Link>}
  </PanelPage>;
}
