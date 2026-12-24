import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAccountSession } from '../../auth/AccountSessionProvider';
import { accountRequest } from '../../auth/accountClient';
import { firstTimeFor, trackEvent } from '../../googleTag';
import { currentMessages, useMessages, type Messages } from '../../i18n';
import { dismissAccountInvite, readOneShelfState } from '../../oneShelfState';
import { knownEmailAccounts, rememberEmailAccounts } from '../shelf/capabilitiesMemo';

export type PromptAnswer = 'found' | 'not_found';

/**
 * The invite to make a free account at the moment a reader gets an answer on
 * a book page (experiment S005, marketing/site-experiments.md). Shown to
 * guests only, only when the service can create email accounts, only under a
 * found or not-found answer (never while checking or when the check could not
 * answer), and never again once "Not now" is pressed here or on the shelf's
 * own invite (the same remembered choice).
 */
export function shouldPromptAccount({ guest, answer, emailAccounts, dismissed }: { guest: boolean; answer: string | null; emailAccounts: boolean | null; dismissed: boolean }): boolean {
  return guest && (answer === 'found' || answer === 'not_found') && emailAccounts === true && !dismissed;
}

/** The words for each answer. Only what an account does today: the reading shelf on any phone or computer. */
export function promptWords(answer: PromptAnswer, saved: boolean, m: Messages = currentMessages()): { heading: string; body: string; action: string } {
  const w = m.answerInvite;
  const action = saved ? w.create : w.save;
  return answer === 'found'
    ? { heading: w.foundHeading, body: w.foundBody, action }
    : { heading: w.notFoundHeading, body: w.notFoundBody, action };
}

export function AnswerAccountPrompt({ answer, saved, onSave, focusAfterDismiss }: {
  answer: string | null;
  saved: boolean;
  /** Puts the book on the reading shelf (as a guest) before Create account, so it comes with the reader. */
  onSave: () => Promise<unknown>;
  focusAfterDismiss?: () => void;
}) {
  const m = useMessages();
  const { session } = useAccountSession();
  const navigate = useNavigate();
  const location = useLocation();
  // Accounts switched off: no invite (and no capabilities request).
  const guest = session.status === 'guest' && !session.availability;
  const [dismissed, setDismissed] = useState(() => Boolean(readOneShelfState().accountInviteDismissed));
  const [emailAccounts, setEmailAccounts] = useState<boolean | null>(() => knownEmailAccounts());
  const [busy, setBusy] = useState(false);
  const wanted = guest && (answer === 'found' || answer === 'not_found') && !dismissed;
  useEffect(() => {
    if (!wanted || emailAccounts !== null) return;
    const controller = new AbortController();
    accountRequest<{ email?: unknown }>('/capabilities', { signal: controller.signal })
      .then(value => { rememberEmailAccounts(value.email === true); setEmailAccounts(value.email === true); })
      .catch(() => { if (!controller.signal.aborted) setEmailAccounts(false); });
    return () => controller.abort();
  }, [wanted, emailAccounts]);
  const shown = shouldPromptAccount({ guest, answer, emailAccounts, dismissed });
  // Google Analytics: the invite seen (once per book page history entry, with
  // the answer it sat under) and turned down. Never the book or the library.
  const counted = useRef(false);
  useEffect(() => {
    if (shown && !counted.current && firstTimeFor('answer_invite ' + location.key)) {
      counted.current = true;
      trackEvent('account_invite', { step: 'shown', event_source: 'book_page', outcome: answer });
    }
  }, [shown, answer, location.key]);
  if (!shown) return null;
  const words = promptWords(answer as PromptAnswer, saved, m);
  const start = async () => {
    if (busy) return;
    setBusy(true);
    // A full or failed save still goes on: the account holds more books, and
    // the form says nothing about this book.
    try { if (!saved) await onSave(); } catch { /* carry on to the form */ }
    navigate('/app/account/sign-up', { state: { signUpFrom: 'answer' } });
  };
  return <section className="answer-invite" aria-labelledby="answer-invite-heading">
    <h2 id="answer-invite-heading">{words.heading}</h2>
    <p>{words.body}</p>
    <div className="answer-invite-actions">
      <button type="button" className="home-button" aria-busy={busy || undefined} disabled={busy} onClick={() => { void start(); }}>{words.action}</button>
      <button type="button" className="home-text-button" onClick={() => {
        trackEvent('account_invite', { step: 'dismissed', event_source: 'book_page', outcome: answer });
        dismissAccountInvite(); setDismissed(true); focusAfterDismiss?.();
      }}>{m.common.notNow}</button>
    </div>
  </section>;
}
