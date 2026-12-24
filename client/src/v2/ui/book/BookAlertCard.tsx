import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { PublicApiError, publicApi } from '../../api';
import { firstTimeFor, trackEvent } from '../../googleTag';
import { useMessages } from '../../i18n';
import { dismissBookAlert } from '../../oneShelfState';
import { emailIsUsable } from '../contact/ContactFields';
import '../contact/contact.css';

type Status = 'idle' | 'sending' | 'sent' | 'fix_email' | 'limit' | 'error';

// Books asked for in this page load ("library book"), so the card is not
// offered twice for the same book. Memory only: never browser storage.
const requested = new Set<string>();
export const alertRequestedForTests = { clear: () => requested.clear() };

/**
 * "Tell me when it's there" (remember-us plan, pick 1): under a "not found"
 * answer that the server marked `alert`, one email address for one email the
 * day the book shows up at the library. ShelfBookPage shows it in place of the
 * account invite (one ask per screen) and only while "Not now" has been
 * pressed fewer than two times in this browser.
 *
 * The address lives in this card's state only: never in browser storage, an
 * address, an event or a log. After sending it is cleared.
 */
export function BookAlertCard({ libraryId, libraryName, libraryCountry, bookKey, onDismiss }: {
  libraryId: string;
  libraryName: string;
  libraryCountry?: string;
  bookKey: string;
  /** After "Not now": the card is gone; the page moves focus back to the answer. */
  onDismiss?: () => void;
}) {
  const m = useMessages();
  const w = m.bookAlert;
  const location = useLocation();
  const id = useId();
  const key = libraryId + ' ' + bookKey;
  const [asked] = useState(() => requested.has(key));
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [dismissed, setDismissed] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const done = useRef<HTMLHeadingElement>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const shown = !asked && !dismissed;

  // Google Analytics: the card seen, once per book page history entry. Never
  // the address or the book.
  useEffect(() => {
    if (shown && firstTimeFor('book_alert ' + location.key + ' ' + key)) {
      trackEvent('book_alert_offer', { step: 'shown', library_id: libraryId, library_country: libraryCountry, event_source: 'book_page' });
    }
  }, [shown, location.key, key, libraryId, libraryCountry]);
  useEffect(() => { if (status === 'sent') done.current?.focus(); }, [status]);

  if (!shown && status !== 'sent') return null;

  const outcome = (value: Exclude<Status, 'idle' | 'sending'>) => {
    trackEvent('book_alert_submit', { outcome: value, library_country: libraryCountry });
    setStatus(value);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (status === 'sending') return;
    const address = email.trim();
    if (!address || !emailIsUsable(address)) { outcome('fix_email'); field.current?.focus(); return; }
    setStatus('sending');
    try {
      await publicApi.bookAlert({ email: address, libraryId, bookKey });
      if (!alive.current) return;
      requested.add(key);
      setEmail('');
      outcome('sent');
    } catch (error) {
      if (!alive.current) return;
      const code = error instanceof PublicApiError ? error.code : '';
      if (code === 'INVALID_EMAIL') { outcome('fix_email'); field.current?.focus(); }
      else outcome(code === 'RATE_LIMITED' ? 'limit' : 'error');
    }
  };

  if (status === 'sent') {
    return <section className="answer-invite book-alert" aria-labelledby={id + '-sent'}>
      <h2 id={id + '-sent'} ref={done} tabIndex={-1}>{w.sentHeading}</h2>
      <p>{w.sentBody}</p>
    </section>;
  }
  const problem = status === 'fix_email' ? w.fixEmail : status === 'limit' ? w.limited : status === 'error' ? w.failed : null;
  return <section className="answer-invite book-alert" aria-labelledby={id + '-heading'}>
    <h2 id={id + '-heading'}>{w.heading}</h2>
    <p>{w.body(libraryName)}</p>
    <form className="book-alert-form" noValidate onSubmit={event => { void submit(event); }}>
      <div className="form-field">
        <label htmlFor={id + '-email'}>{w.emailLabel}</label>
        <input id={id + '-email'} ref={field} type="email" inputMode="email" autoComplete="email" autoCapitalize="off" spellCheck={false}
          maxLength={254} value={email} aria-invalid={status === 'fix_email' || undefined} aria-describedby={problem ? id + '-problem' : undefined}
          onChange={event => { setEmail(event.target.value); if (status === 'fix_email') setStatus('idle'); }} />
      </div>
      {problem && <p className="book-alert-problem" id={id + '-problem'} role="alert">{problem}</p>}
      <div className="answer-invite-actions">
        <button type="submit" className="home-button" aria-busy={status === 'sending' || undefined} disabled={status === 'sending'}>
          {status === 'sending' ? w.sending : w.submit}</button>
        <button type="button" className="home-text-button" onClick={() => {
          trackEvent('book_alert_offer', { step: 'dismissed', library_id: libraryId, library_country: libraryCountry, event_source: 'book_page' });
          dismissBookAlert(); setEmail(''); setDismissed(true); onDismiss?.();
        }}>{m.common.notNow}</button>
      </div>
    </form>
    <p className="book-alert-note">{w.note} <Link to="/app/privacy">{w.privacy}</Link></p>
  </section>;
}
