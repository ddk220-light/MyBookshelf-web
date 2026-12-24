// The browser's own "install this app" prompt (Android Chrome's
// `beforeinstallprompt`), kept so the home-screen nudge can open it at the
// reader's tap (client/src/v2/ui/home/HomeScreenNudge.tsx). Chrome's own
// mini-infobar is held back, so the shelf asks at most once, in its own words.
// Nothing here is stored or sent anywhere; `appinstalled` only ends the nudge.
import { endHomeScreenNudge } from './oneShelfState';

/** Chrome's event (not in TypeScript's DOM types). */
export type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

let held: InstallPromptEvent | null = null;
let started = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());

/** Listens for the browser's prompt from start-up (it can fire before the shelf is drawn). */
export function startInstallPrompt(target: Pick<Window, 'addEventListener'> | null = typeof window === 'undefined' ? null : window) {
  if (!target || started) return;
  started = true;
  target.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    held = event as InstallPromptEvent;
    emit();
  });
  target.addEventListener('appinstalled', () => {
    held = null;
    endHomeScreenNudge('added');
    emit();
  });
}

/** True while the browser's prompt can be opened. */
export const installPromptReady = () => held !== null;

export function subscribeInstallPrompt(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Opens the browser's prompt (once: the browser allows one use per event). */
export async function openInstallPrompt(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const event = held;
  if (!event) return 'unavailable';
  held = null;
  emit();
  try {
    await event.prompt();
    return (await event.userChoice).outcome === 'accepted' ? 'accepted' : 'dismissed';
  } catch {
    return 'unavailable';
  }
}

/** For tests: forget the held prompt and the listeners. */
export function resetInstallPromptForTests(event: InstallPromptEvent | null = null) {
  held = event;
  started = false;
  emit();
}
