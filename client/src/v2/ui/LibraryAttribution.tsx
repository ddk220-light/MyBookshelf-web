import { useMessages } from '../i18n';
import type { PublicLibrary } from '../types';

export function LibraryAttribution({ attribution }: { attribution?: PublicLibrary['attribution'] }) {
  const m = useMessages();
  return attribution ? <p className="catalog-time library-attribution">{m.answer.attributionBefore}<a className="text-link inline" href={attribution.url} target="_blank" rel="noopener noreferrer">{attribution.label}</a>{m.answer.attributionAfter}</p> : null;
}
