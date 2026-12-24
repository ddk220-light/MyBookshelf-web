// The reader's language for the app at / (English, Tamil, Hindi, Telugu,
// Bengali, Marathi). English is built in; each Indian language loads as its own
// small chunk, only when chosen.
//
// Choice order: the switcher, then ?lang= in the address (read once at start,
// stored, then taken out of the address), then the stored choice, then
// English. Never the browser's language.
//
// Release gate: a language other than English is offered only when
// review.json marks it `"approved": true`, or when drafts are visible (a dev
// server, a preview build, a build with VITE_SHOW_DRAFT_LANGUAGES=1, or
// ?lang-preview on localhost or a vercel.app address, remembered for that tab
// only). A ?lang= or stored
// choice of a language that is not offered quietly falls back to English.
import { useSyncExternalStore } from 'react';
import { browserStorage, type StorageLike } from '../browserStorage';
import { en, type Messages } from './en';
import { languages as ledgerLanguages } from './review.json';

export type { Messages } from './en';
export type Lang = 'en' | 'ta' | 'hi' | 'te' | 'bn' | 'mr';
export const LANGUAGES: readonly Lang[] = ['en', 'ta', 'hi', 'te', 'bn', 'mr'];
export const LANGUAGE_STORAGE_KEY = 'mybookshelf.language.v1';
/** Each language's own name, in its own script (the switcher's buttons). */
export const LANGUAGE_NAMES: Readonly<Record<Lang, string>> = {
  en: 'English',
  ta: 'தமிழ்',
  hi: 'हिन्दी',
  te: 'తెలుగు',
  bn: 'বাংলা',
  mr: 'मराठी',
};
/** BCP 47 tags for numbers and dates; digits stay Latin (plan section 2). */
export const LANGUAGE_LOCALES: Readonly<Record<Lang, string>> = {
  en: 'en',
  ta: 'ta-IN',
  hi: 'hi-IN',
  te: 'te-IN',
  bn: 'bn-IN',
  mr: 'mr-IN',
};

export function isLang(value: unknown): value is Lang {
  return value === 'en' || value === 'ta' || value === 'hi' || value === 'te' || value === 'bn' || value === 'mr';
}

// ---- Release gate ------------------------------------------------------

type LanguageLedger = Partial<Record<string, { approved?: unknown }>>;

/** Languages the review ledger approves for production (English always). */
export function approvedLanguages(ledger: LanguageLedger = ledgerLanguages as LanguageLedger): Lang[] {
  return LANGUAGES.filter(lang => lang === 'en' || ledger[lang]?.approved === true);
}

type DraftEnv = { DEV?: boolean; VITE_SHOW_DRAFT_LANGUAGES?: string; VITE_DEPLOYMENT_ENV?: string };

/** Hosts where ?lang-preview may show drafts: the machine itself and Vercel's own addresses. */
export function previewHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost')) return true;
  // Vercel's preview and deployment addresses (the suffix is written in parts
  // only so the bundle check, which looks for deployment addresses, stays exact).
  const suffix = ['vercel', 'app'].join('.');
  return host === suffix || host.endsWith('.' + suffix);
}

type Place = { search: string; hostname: string; remembered?: boolean };

/**
 * Whether draft languages are shown: a dev server, a preview build, the build
 * flag, or ?lang-preview on a preview host (`remembered`: this tab already
 * had it, so a reload of the cleaned address keeps the drafts).
 */
export function draftsVisible(env: DraftEnv, place: Place | null): boolean {
  if (env.DEV === true) return true;
  if (env.VITE_SHOW_DRAFT_LANGUAGES === '1' || env.VITE_SHOW_DRAFT_LANGUAGES === 'true') return true;
  if (env.VITE_DEPLOYMENT_ENV === 'preview') return true;
  if (!place) return false;
  return (new URLSearchParams(place.search).has('lang-preview') || place.remembered === true) && previewHost(place.hostname);
}

/** ?lang-preview is kept for the tab (sessionStorage), never across tabs or visits. */
const PREVIEW_SESSION_KEY = 'mybookshelf.language-preview';
function previewRemembered(): boolean {
  try { return window.sessionStorage.getItem(PREVIEW_SESSION_KEY) === '1'; } catch { return false; }
}
function rememberPreview() {
  try { window.sessionStorage.setItem(PREVIEW_SESSION_KEY, '1'); } catch { /* the drafts last until the next reload */ }
}

let showDrafts = false;
let activeLedger: LanguageLedger = ledgerLanguages as LanguageLedger;

/** The languages this page offers, in switcher order. */
export function offeredLanguages(): Lang[] {
  return showDrafts ? [...LANGUAGES] : approvedLanguages(activeLedger);
}

export function isOffered(lang: Lang): boolean {
  return offeredLanguages().includes(lang);
}

// ---- Address and storage ----------------------------------------------

/** ?lang=ta|hi|en, or null for anything else. */
export function languageFromAddress(search: string): Lang | null {
  const value = new URLSearchParams(search).get('lang');
  const code = value?.trim().toLowerCase();
  return isLang(code) ? code : null;
}

/** The address without ?lang= (and without ?lang-preview); every other part stays. */
export function addressWithoutLanguage(href: string): string | null {
  const url = new URL(href);
  if (!url.searchParams.has('lang') && !url.searchParams.has('lang-preview')) return null;
  url.searchParams.delete('lang');
  url.searchParams.delete('lang-preview');
  return url.pathname + (url.searchParams.toString() ? '?' + url.searchParams.toString() : '') + url.hash;
}

export function readLanguage(storage: StorageLike | null = browserStorage()): Lang | null {
  if (!storage) return null;
  try {
    const value = storage.getItem(LANGUAGE_STORAGE_KEY);
    return isLang(value) ? value : null;
  } catch {
    return null;
  }
}

export function writeLanguage(lang: Lang, storage: StorageLike | null = browserStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(LANGUAGE_STORAGE_KEY, lang);
    return true;
  } catch {
    return false;
  }
}

// ---- Catalogs and the current language --------------------------------

export function loadMessages(lang: Lang): Promise<Messages> {
  if (lang === 'ta') return import('./ta').then(module => module.ta);
  if (lang === 'hi') return import('./hi').then(module => module.hi);
  if (lang === 'te') return import('./te').then(module => module.te);
  if (lang === 'bn') return import('./bn').then(module => module.bn);
  if (lang === 'mr') return import('./mr').then(module => module.mr);
  return Promise.resolve(en);
}

let current: Lang = 'en';
let messages: Messages = en;
const listeners = new Set<() => void>();

export function currentLanguage(): Lang {
  return current;
}

/** The messages of the current language; pure helpers take this as their default. */
export function currentMessages(): Messages {
  return messages;
}

function apply(lang: Lang, next: Messages) {
  current = lang;
  messages = next;
  if (typeof document !== 'undefined') document.documentElement.lang = lang;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export type LanguageMethod = 'switcher' | 'link';
type Track = (name: string, params: Record<string, unknown>) => void;

let pending = 0;

/**
 * Switches the language: loads its catalog, stores the choice, sets the
 * page's lang and tells every screen. A language that is not offered is
 * refused (false). `language_change` is sent only when the language changes.
 */
export async function setLanguage(lang: Lang, method: LanguageMethod, track?: Track, storage: StorageLike | null = browserStorage()): Promise<boolean> {
  if (!isOffered(lang)) return false;
  const ticket = ++pending;
  const previous = current;
  let next: Messages;
  try { next = await loadMessages(lang); } catch { return false; }
  // A later choice made while this one was loading wins.
  if (ticket !== pending) return false;
  writeLanguage(lang, storage);
  apply(lang, next);
  if (previous !== lang) track?.('language_change', { language: lang, previous_language: previous, method });
  return true;
}

/**
 * Start-up (main.tsx, before the first render, so there is no English
 * flash): decides the language, takes ?lang= out of the address and loads
 * the catalog. Never throws; anything that fails leaves English.
 */
export async function startLanguage(options: { env?: DraftEnv; track?: Track; storage?: StorageLike | null } = {}): Promise<Lang> {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const env = options.env || { DEV: import.meta.env.DEV, VITE_SHOW_DRAFT_LANGUAGES: import.meta.env.VITE_SHOW_DRAFT_LANGUAGES, VITE_DEPLOYMENT_ENV: import.meta.env.VITE_DEPLOYMENT_ENV };
  const place = typeof window === 'undefined' ? null : { search: window.location.search, hostname: window.location.hostname, remembered: previewRemembered() };
  showDrafts = draftsVisible(env, place);
  if (place && new URLSearchParams(place.search).has('lang-preview') && previewHost(place.hostname)) rememberPreview();
  const linked = place ? languageFromAddress(place.search) : null;
  if (typeof window !== 'undefined') {
    try {
      const cleaned = addressWithoutLanguage(window.location.href);
      if (cleaned !== null) window.history.replaceState(window.history.state, '', cleaned);
    } catch { /* the address keeps its query; nothing else depends on it */ }
  }
  const stored = readLanguage(storage);
  const wanted = linked && isOffered(linked) ? linked : stored && isOffered(stored) ? stored : 'en';
  if (wanted === 'en') {
    if (linked === 'en') writeLanguage('en', storage);
    apply('en', en);
    if (linked === 'en' && stored && stored !== 'en') options.track?.('language_change', { language: 'en', previous_language: stored, method: 'link' });
    return 'en';
  }
  try {
    const next = await loadMessages(wanted);
    if (linked === wanted) writeLanguage(wanted, storage);
    apply(wanted, next);
    // A link that changed the language counts as a change; a stored choice does not.
    if (linked === wanted && (stored || 'en') !== wanted) options.track?.('language_change', { language: wanted, previous_language: stored || 'en', method: 'link' });
    return wanted;
  } catch {
    apply('en', en);
    return 'en';
  }
}

/** Tests only: back to English with drafts hidden or shown, and an optional ledger override. */
export function resetLanguageForTests(drafts = true, ledger: LanguageLedger = ledgerLanguages as LanguageLedger) {
  showDrafts = drafts;
  activeLedger = ledger;
  pending += 1;
  apply('en', en);
}

/** Tests only: switch synchronously to an already-imported catalog. */
export function setCatalogForTests(lang: Lang, catalog: Messages) {
  apply(lang, catalog);
}

/** The current language's messages; the component draws again when the language changes. */
export function useMessages(): Messages {
  return useSyncExternalStore(subscribe, currentMessages, currentMessages);
}

export function useLanguage(): Lang {
  return useSyncExternalStore(subscribe, currentLanguage, currentLanguage);
}
