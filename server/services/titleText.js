/** The main title: the part before a subtitle (":") or a statement of responsibility ("/"). */
export function mainTitle(title) {
  return String(title || '').split(/\s*[:/]\s*/)[0].trim();
}
