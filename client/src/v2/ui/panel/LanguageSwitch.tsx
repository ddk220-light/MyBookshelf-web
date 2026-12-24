import { useId } from 'react';
import { trackEvent } from '../../googleTag';
import { LANGUAGE_NAMES, offeredLanguages, setLanguage, useLanguage, useMessages } from '../../i18n';

/**
 * English, தமிழ், हिन्दी: one button per offered language, each named in its
 * own script (with its own lang, so screen readers read it right), pressed
 * for the current one (as the Reading light toggle). With only English
 * offered (production before a language is approved) nothing is drawn.
 * Switching keeps the screen, the typed search and the open overlay: only
 * the words change.
 */
export function LanguageSwitch({ labelledBy, label }: { labelledBy?: string; label?: string }) {
  const current = useLanguage();
  const m = useMessages();
  const languages = offeredLanguages();
  if (languages.length < 2) return null;
  return <div className="light-toggle language-switch" role="group" aria-labelledby={labelledBy} aria-label={labelledBy ? undefined : label || m.language.heading}>
    {languages.map(lang => <button key={lang} type="button" lang={lang} aria-pressed={current === lang}
      onClick={() => { if (lang !== current) void setLanguage(lang, 'switcher', trackEvent); }}>{LANGUAGE_NAMES[lang]}</button>)}
  </div>;
}

/** The side panel's Language section (first in the panel). */
export function LanguageSection() {
  const m = useMessages();
  const heading = useId();
  if (offeredLanguages().length < 2) return null;
  return <section className="panel-section" aria-labelledby={heading}>
    <h2 id={heading}>{m.language.heading}</h2>
    <LanguageSwitch labelledBy={heading} />
  </section>;
}

/** The cold open's row under "Ready to search": why it matters, then the buttons. */
export function LanguageRow() {
  const m = useMessages();
  if (offeredLanguages().length < 2) return null;
  return <div className="language-row">
    <p>{m.language.valueLine}</p>
    <LanguageSwitch label={m.language.heading} />
  </div>;
}
