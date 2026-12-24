import { browserStorage } from './browserStorage';

export const READER_PREFERENCES_KEY = 'mybookshelf.reader-preferences.v1';
export const AVAILABILITY_CACHE_KEY = 'mybookshelf.availability.v1';
export const LOOKUP_PREFERENCES_KEY = 'mybookshelf.lookup-preferences.v1';
export type ReaderPreferences = {
  version: 1;
  shelfView: 'shelf' | 'list';
  shelfSort: 'recent' | 'title' | 'author';
  libraryPromptDismissed?: true;
  selectedLibrary?: { id: string; name: string };
};
const defaults: ReaderPreferences = { version: 1, shelfView: 'shelf', shelfSort: 'recent' };
// Optional records never overwrite the original shelf. Failed writes still work in this session.
const session = new Map<string, string>();
let identityScope: string | null = null;
// Unknown/private identities never read or write a guest's derived book caches.
export function setReaderIdentityScope(scope: string | null): void {
  if(scope===identityScope)return;
  const previous=identityScope;
  session.clear();identityScope=scope;
  // Unknown scopes cannot read a guest cache. A normal guest bootstrap should
  // preserve its public library display name and prior availability summaries.
  if((previous===null&&scope==='checking')||(previous==='checking'&&scope===null))return;
  for(const key of [AVAILABILITY_CACHE_KEY,LOOKUP_PREFERENCES_KEY])try{browserStorage()?.removeItem(key);}catch{/* Memory is already isolated. */}
  try {
    const storage=browserStorage(),raw=JSON.parse(storage?.getItem(READER_PREFERENCES_KEY)||'null') as Partial<ReaderPreferences>|null;
    if(raw?.version===1)storage?.setItem(READER_PREFERENCES_KEY,JSON.stringify(devicePreferences(raw)));
  }catch{/* No private summary is read in the new scope. */}
}
function devicePreferences(prefs: Partial<ReaderPreferences>) {
  return { version: 1, shelfView: prefs.shelfView, shelfSort: prefs.shelfSort,
    ...(prefs.libraryPromptDismissed === true ? { libraryPromptDismissed: true } : {}) };
}
function read(key: string, maximum: number): unknown {
  try {
    const value = session.get(key) ?? (identityScope&&key!==READER_PREFERENCES_KEY?null:browserStorage()?.getItem(key));
    const parsed=value && value.length <= maximum ? JSON.parse(value) : null;
    if(identityScope&&key===READER_PREFERENCES_KEY&&!session.has(key))return parsed?.version===1?devicePreferences(parsed):null;
    return parsed;
  } catch { return null; }
}
function write(key: string, value: unknown): boolean {
  const json = JSON.stringify(value);
  if(identityScope){
    session.set(key,json);
    if(key===READER_PREFERENCES_KEY){
      const prefs=value as ReaderPreferences;
      try{browserStorage()?.setItem(key,JSON.stringify(devicePreferences(prefs)));}catch{/* Device presentation only. */}
    }
    return true;
  }
  try {
    const storage = browserStorage();
    if (!storage) { session.set(key, json); return false; }
    storage.setItem(key, json);
    session.delete(key);
    return true;
  } catch { session.set(key, json); return false; }
}
export function readReaderPreferences(): ReaderPreferences {
  const raw = read(READER_PREFERENCES_KEY, 4000) as Partial<ReaderPreferences> | null;
  if (raw?.version !== 1) return { ...defaults };
  const selected = raw.selectedLibrary;
  return {
    ...defaults,
    shelfView: raw.shelfView === 'list' ? 'list' : 'shelf',
    shelfSort: raw.shelfSort === 'title' || raw.shelfSort === 'author' ? raw.shelfSort : 'recent',
    ...(raw.libraryPromptDismissed === true ? { libraryPromptDismissed: true } : {}),
    ...(selected && typeof selected.id === 'string' && selected.id.length <= 160 && typeof selected.name === 'string' && selected.name.length <= 500 ? { selectedLibrary: selected } : {}),
  };
}
export function writeReaderPreferences(patch: Partial<Omit<ReaderPreferences, 'version'>>): boolean {
  return write(READER_PREFERENCES_KEY, { ...readReaderPreferences(), ...patch, version: 1 });
}
export function clearReaderState(): void {
  for (const key of [READER_PREFERENCES_KEY, AVAILABILITY_CACHE_KEY, LOOKUP_PREFERENCES_KEY]) {
    session.delete(key);
    try { browserStorage()?.removeItem(key); } catch { /* Session has already been cleared. */ }
  }
}
// One-shelf migration (plan 3.4): the availability summaries and per-book
// edition settings are no longer shown, so they are removed once. Reader
// preferences (shelf view, library display name) are kept.
export const RETIRED_READER_KEYS = [AVAILABILITY_CACHE_KEY, LOOKUP_PREFERENCES_KEY] as const;
export function removeRetiredReaderCaches(): void {
  for (const key of RETIRED_READER_KEYS) {
    session.delete(key);
    try { browserStorage()?.removeItem(key); } catch { /* Nothing more to remove. */ }
  }
}
