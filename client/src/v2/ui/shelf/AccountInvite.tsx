import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAccountSession } from '../../auth/AccountSessionProvider';
import { accountRequest } from '../../auth/accountClient';
import { useMessages } from '../../i18n';
import { dismissAccountInvite, readOneShelfState } from '../../oneShelfState';
import { trackEvent } from '../../googleTag';
import { knownEmailAccounts, rememberEmailAccounts } from './capabilitiesMemo';

/**
 * "Take your reading shelf with you": shown to guests once they have saved a book,
 * only when the service can create email accounts. "Not now" hides it for good.
 */
export function shouldInviteAccount({ guest, savedCount, emailAccounts, dismissed }: { guest: boolean; savedCount: number; emailAccounts: boolean | null; dismissed: boolean }): boolean {
  return guest && savedCount > 0 && emailAccounts === true && !dismissed;
}

// Counted once per page load (memory only), however often the shelf is drawn.
let inviteCounted = false;
/** For tests: count the invite again. */
export function forgetInviteCount() { inviteCounted = false; }

/** Whether the invite holds the shelf's ask slot: shown, still finding out (session or capabilities), or not. */
export type InviteAsk = 'shown' | 'pending' | 'none';

export function AccountInvite({ savedCount, onAsk }: { savedCount: number; onAsk?: (ask: InviteAsk) => void }) {
  const m = useMessages();
  const { session } = useAccountSession();
  // Accounts switched off: no invite (and no capabilities request).
  const guest = session.status === 'guest' && !session.availability;
  const [dismissed, setDismissed] = useState(() => Boolean(readOneShelfState().accountInviteDismissed));
  const [emailAccounts, setEmailAccounts] = useState<boolean | null>(knownEmailAccounts);
  const wanted = guest && savedCount > 0 && !dismissed;
  useEffect(() => {
    if (!wanted || emailAccounts !== null) return;
    const controller = new AbortController();
    accountRequest<{ email?: unknown }>('/capabilities', { signal: controller.signal })
      .then(value => { rememberEmailAccounts(value.email === true); setEmailAccounts(value.email === true); })
      .catch(() => { if (!controller.signal.aborted) setEmailAccounts(false); });
    return () => controller.abort();
  }, [wanted, emailAccounts]);
  const shown = shouldInviteAccount({ guest, savedCount, emailAccounts, dismissed });
  // One ask per screen: the home-screen nudge waits while the invite is shown or may still be.
  const ask: InviteAsk = shown ? 'shown' : savedCount > 0 && !dismissed && (session.status === 'checking' || (guest && emailAccounts === null)) ? 'pending' : 'none';
  useEffect(() => { onAsk?.(ask); }, [ask, onAsk]);
  // Google Analytics: the invite seen (once per page load) and turned down.
  useEffect(() => {
    if (shown && !inviteCounted) { inviteCounted = true; trackEvent('account_invite', { step: 'shown', event_source: 'home' }); }
  }, [shown]);
  if (!shown) return null;
  return <section className="account-invite" aria-labelledby="account-invite-heading">
    <div className="account-invite-text">
      <h2 id="account-invite-heading">{m.invite.title}</h2>
      <p>{m.invite.line}</p>
    </div>
    <div className="account-invite-actions">
      <Link className="home-button" to="/app/account/sign-up" state={{ signUpFrom: 'invite' }}>{m.invite.create}</Link>
      <button type="button" className="home-text-button" onClick={() => { trackEvent('account_invite', { step: 'dismissed', event_source: 'home' }); dismissAccountInvite(); setDismissed(true); document.getElementById('my-shelf-heading')?.focus({ preventScroll: true }); }}>{m.common.notNow}</button>
    </div>
  </section>;
}
