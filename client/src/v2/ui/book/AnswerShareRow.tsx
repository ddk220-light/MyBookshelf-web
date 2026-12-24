import { useEffect, useState } from 'react';
import { currentMessages, useMessages, type Messages } from '../../i18n';
import { canShareSheet, shareLink, shareMessage, shareText, whatsappHref, type ShareMethod, type ShareOutcome } from '../../share';

/** What a found or not-found answer can be shared with: the book, the library, and what to count. */
export type ShareTarget = {
  title: string;
  bookKey: string;
  libraryName: string;
  country?: string | null;
  /** The library's own link (found answers open the book there). */
  selectionPath?: string | null;
  /** Counted once a share went out (the share sheet finished, WhatsApp opened, the link was copied). */
  onShared?: (method: ShareMethod, outcome: ShareOutcome) => void;
};

/** The lead line over the buttons: why sharing helps, for each answer. */
export function shareLead(outcome: ShareOutcome, m: Messages = currentMessages()): string {
  return outcome === 'found' ? m.share.leadFound : m.share.leadNotFound;
}

/**
 * Share and Copy link under a found or not-found answer. Buttons, never links
 * to wa.me: the Google tag records clicks on links to other sites with their
 * address, and WhatsApp's address holds the book's title. Share opens the
 * phone's share sheet where there is one, else WhatsApp, after the event.
 */
export function AnswerShareRow({ target, outcome }: { target: ShareTarget; outcome: ShareOutcome }) {
  const m = useMessages();
  const [status, setStatus] = useState('');
  const sheet = canShareSheet();
  const clipboard = typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function';
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(''), 6000);
    return () => clearTimeout(timer);
  }, [status]);
  const link = (method: ShareMethod) => shareLink({ selectionPath: target.selectionPath, bookKey: target.bookKey, method, outcome });

  const share = async () => {
    setStatus('');
    if (!sheet) {
      const text = shareText(target.title, target.libraryName, link('whatsapp'), outcome, target.country, m);
      target.onShared?.('whatsapp', outcome);
      window.open(whatsappHref(text), '_blank', 'noopener,noreferrer');
      return;
    }
    try {
      await navigator.share({ title: target.title, text: shareMessage(target.title, target.libraryName, outcome, target.country, m), url: link('share_sheet') });
      target.onShared?.('share_sheet', outcome);
    } catch (error) {
      // Closing the share sheet is not a failure.
      if ((error as { name?: string })?.name !== 'AbortError') setStatus(m.share.shareFailed);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link('copy_link'));
      target.onShared?.('copy_link', outcome);
      setStatus(m.share.copied);
    } catch {
      setStatus(m.share.copyFailed);
    }
  };

  return <div className="library-answer-share-row" role="group" aria-label={m.share.group}>
    <p className="library-answer-share-lead">{shareLead(outcome, m)}</p>
    <div className="library-answer-share-buttons">
      <button type="button" className="home-text-button library-answer-share" onClick={() => { void share(); }}>
        <ShareGlyph />{sheet ? m.share.share : m.share.whatsapp}
      </button>
      {clipboard && <button type="button" className="home-text-button library-answer-share" onClick={() => { void copy(); }}>
        <LinkGlyph />{m.share.copyLink}
      </button>}
      <span className="library-answer-share-status" role="status">{status}</span>
    </div>
  </div>;
}

/** An arrow out of a tray: the usual share mark. */
function ShareGlyph() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M12 15V3M7.5 7.5 12 3l4.5 4.5" /><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
  </svg>;
}

function LinkGlyph() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" /><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
  </svg>;
}
