import { useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent } from 'react';
import { trackEvent } from '../../googleTag';
import { useMessages } from '../../i18n';
import { installPromptReady, openInstallPrompt, subscribeInstallPrompt } from '../../installPrompt';
import { endHomeScreenNudge, noteVisitDay, readOneShelfState, type HomeScreenNudgeEnd } from '../../oneShelfState';
import { trapTab } from './dialogFocus';
import { CloseGlyph } from './homeIcons';
import { SHELF_SEARCH_ID } from './SearchBar';

/**
 * "Keep your library one tap away" ("Remember us" plan, pick 2): on the shelf,
 * in the slot where the account invite sits, an offer to add the app to the
 * phone's home screen. Android Chrome: the button opens the browser's own
 * install prompt. iPhone Safari: "Show me how" opens three steps. Client only;
 * nothing about the reader leaves the browser but one Google Analytics event,
 * `home_screen_nudge` with `step` shown/accepted/how_to/dismissed.
 */
export type HomeScreenWay = 'prompt' | 'ios_steps';

// In-app browsers (Instagram, Facebook, LINE, WhatsApp's and others' web
// views, Android WebView) cannot add to the home screen.
const IN_APP = /FBAN|FBAV|FB_IAB|FBIOS|Instagram|Line\/|LinkedInApp|Twitter|Snapchat|MicroMessenger|Pinterest|musical_ly|TikTok|WhatsApp|; wv\)|GSA\//i;
// Other iPhone browsers: the steps are written for Safari.
const IOS_OTHER = /CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|DuckDuckGo|YaBrowser/i;

/** How this browser can add the app: Android's prompt, Safari's steps, or not at all (desktop, iPad, in-app, already added). */
export function homeScreenWay({ userAgent, standalone, promptReady }: { userAgent: string; standalone: boolean; promptReady: boolean }): HomeScreenWay | null {
  if (standalone || IN_APP.test(userAgent)) return null;
  if (/iPhone|iPod/.test(userAgent)) return /Safari\//.test(userAgent) && !IOS_OTHER.test(userAgent) ? 'ios_steps' : null;
  if (/Android/.test(userAgent) && promptReady) return 'prompt';
  return null;
}

/** Shown when a library is chosen, after the second answer or on a later day, if the phone can do it and nothing else asks. */
export function shouldNudge({ way, libraryChosen, answersSeen, laterDay, ended, otherAsk }: {
  way: HomeScreenWay | null; libraryChosen: boolean; answersSeen: number; laterDay: boolean; ended: boolean; otherAsk: boolean;
}): boolean {
  return way !== null && libraryChosen && (answersSeen >= 2 || laterDay) && !ended && !otherAsk;
}

/** The browser's user agent, or '' where it cannot be read. */
function userAgent(): string {
  try { return typeof navigator === 'undefined' ? '' : String(navigator.userAgent || ''); } catch { return ''; }
}

/** Opened from the home-screen icon (or already running as an installed app). */
export function isStandalone(): boolean {
  try {
    return window.matchMedia?.('(display-mode: standalone)').matches === true || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  } catch { return false; }
}

// Counted once per page load (memory only), however often the shelf is drawn.
let shownCounted = false;
/** For tests: count the nudge again. */
export function forgetNudgeCount() { shownCounted = false; }

const focusShelf = () => (document.getElementById('my-shelf-heading') || document.getElementById(SHELF_SEARCH_ID))?.focus({ preventScroll: true });

export function HomeScreenNudge({ libraryChosen, libraryName, otherAsk }: { libraryChosen: boolean; libraryName: string | null; otherAsk: boolean }) {
  const m = useMessages(), h = m.homeScreen;
  const promptReady = useSyncExternalStore(subscribeInstallPrompt, installPromptReady, () => false);
  // The first day the shelf was opened is remembered; a later day counts as coming back.
  const [laterDay] = useState(() => noteVisitDay());
  const stored = readOneShelfState();
  const [ended, setEnded] = useState(Boolean(stored.homeScreenNudge));
  const [sheetOpen, setSheetOpen] = useState(false);
  const way = homeScreenWay({ userAgent: userAgent(), standalone: isStandalone(), promptReady });
  const shown = shouldNudge({ way, libraryChosen, answersSeen: stored.answersSeen || 0, laterDay, ended: ended || Boolean(stored.homeScreenNudge), otherAsk });
  useEffect(() => {
    if (shown && !shownCounted) { shownCounted = true; trackEvent('home_screen_nudge', { step: 'shown' }); }
  }, [shown]);

  const end = (how: HomeScreenNudgeEnd) => { endHomeScreenNudge(how); setEnded(true); };
  const notNow = () => { trackEvent('home_screen_nudge', { step: 'dismissed' }); end('dismissed'); focusShelf(); };
  const add = async () => {
    if (way === 'ios_steps') { trackEvent('home_screen_nudge', { step: 'how_to' }); setSheetOpen(true); return; }
    const outcome = await openInstallPrompt();
    if (outcome === 'unavailable') return;
    trackEvent('home_screen_nudge', { step: outcome === 'accepted' ? 'accepted' : 'dismissed' });
    end(outcome === 'accepted' ? 'added' : 'dismissed');
    focusShelf();
  };
  // Shown the steps: the nudge has done its job and does not come back.
  const closeSheet = () => { setSheetOpen(false); end('added'); requestAnimationFrame(focusShelf); };

  return <>
    {shown && !sheetOpen && <section className="home-nudge" aria-labelledby="home-nudge-heading">
      <div className="home-nudge-text">
        <h2 id="home-nudge-heading">{h.title}</h2>
        <p>{h.line(libraryName || h.yourLibrary)}</p>
      </div>
      <div className="home-nudge-actions">
        <button type="button" className="home-button" aria-haspopup={way === 'ios_steps' ? 'dialog' : undefined} onClick={() => { void add(); }}>
          {way === 'ios_steps' ? h.showMe : h.add}
        </button>
        <button type="button" className="home-text-button" onClick={notNow}>{m.common.notNow}</button>
      </div>
    </section>}
    <HomeScreenSteps open={sheetOpen} onClose={closeSheet} />
  </>;
}

/** The iPhone steps: a bottom sheet over the shelf, closed with Done, Escape or a tap outside. */
export function HomeScreenSteps({ open, onClose }: { open: boolean; onClose: () => void }) {
  const m = useMessages(), h = m.homeScreen;
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) { if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', ''); }
    if (!open && dialog.open) { if (typeof dialog.close === 'function') dialog.close(); else dialog.removeAttribute('open'); }
  }, [open]);
  const keyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); onClose(); return; }
    trapTab(event, ref.current);
  };
  const backdrop = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.target !== ref.current) return;
    const box = ref.current.getBoundingClientRect();
    if (event.clientX > box.right || event.clientX < box.left || event.clientY < box.top || event.clientY > box.bottom) onClose();
  };
  const steps = [[h.stepShare, h.stepShareHint], [h.stepAdd, h.stepAddHint], [h.stepConfirm, h.stepConfirmHint]];
  return <dialog ref={ref} className="home-nudge-sheet" aria-labelledby={titleId} onKeyDown={keyDown} onClick={backdrop}
    onCancel={event => { event.preventDefault(); onClose(); }} onClose={() => { if (open) onClose(); }}>
    {open && <>
      <span className="home-nudge-handle" aria-hidden="true" />
      <div className="home-nudge-sheet-header">
        <h2 id={titleId}>{h.stepsTitle}</h2>
        <button type="button" className="home-nudge-close" aria-label={m.common.close} onClick={onClose}><CloseGlyph /></button>
      </div>
      <p className="home-nudge-intro">{h.stepsIntro}</p>
      <ol className="home-nudge-steps">
        {steps.map(([step, hint]) => <li key={step}><strong>{step}</strong><span>{hint}</span></li>)}
      </ol>
      <p className="home-nudge-intro">{h.stepsDone}</p>
      <button type="button" className="home-button" onClick={onClose}>{m.common.done}</button>
    </>}
  </dialog>;
}
