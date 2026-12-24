import { renderMailShell } from '../mail/shell.js';

// The two emails a book alert ever sends (remember-us plan, pick 1): the
// confirm email, right after the reader asks, and the found email, the day the
// weekly check finds the book. Words are the plan's reader copy.
//
// Every link that carries a token puts it after "#": that part of an address
// never reaches a server or its logs (as account mail does). The one exception
// is the List-Unsubscribe address, which mail apps POST to directly
// (RFC 8058); it carries only a stop token for this one alert, never an email.

const FOOTER = 'You asked for this alert at mybookshelf.cloud.';

/** The addresses an alert's email links to, on `siteUrl` (an origin, no trailing slash). */
export function alertLinks(siteUrl, { confirmToken, stopToken, stopAllToken, bookPath }) {
  const page = (path, token) => `${siteUrl}${path}#${new URLSearchParams({ token })}`;
  return {
    ...(confirmToken ? { confirm: page('/app/alerts/confirm', confirmToken) } : {}),
    ...(bookPath ? { book: `${siteUrl}${bookPath}${bookPath.includes('?') ? '&' : '?'}${new URLSearchParams({ utm_source: 'book_alert', utm_medium: 'email', utm_campaign: 'book_alert' })}` } : {}),
    stop: page('/app/alerts/stop', stopToken),
    stopAll: page('/app/alerts/stop', stopAllToken),
    oneClick: `${siteUrl}/api/v2/alerts/unsubscribe?${new URLSearchParams({ token: stopToken })}`,
  };
}

function headers(links, id, kind) {
  return {
    'List-Unsubscribe': `<${links.oneClick}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    // A reference unique to each message, so mail apps do not thread them together.
    'X-Entity-Ref-ID': `book-alert-${id}-${kind}`,
  };
}

function footer(links) {
  return { text: FOOTER, links: [{ label: 'Stop this alert', href: links.stop }, { label: 'Stop all my alerts', href: links.stopAll }] };
}

/** "Switch on your alert for {title}". */
export function confirmMail({ id, title, library, links }) {
  const body = renderMailShell({
    title: 'Switch on your alert',
    paragraphs: [`One tap and we start looking for ${title} at ${library}.`],
    button: { label: 'Switch on my alert', href: links.confirm },
    note: 'If you didn’t ask for this, ignore this email and nothing happens. The link works for 24 hours.',
    footer: footer(links),
  });
  return { subject: `Switch on your alert for ${title}`, ...body, headers: headers(links, id, 'confirm') };
}

/** "{title} is now at {library}". */
export function foundMail({ id, title, library, links }) {
  const body = renderMailShell({
    title: 'Good news',
    paragraphs: [`Today we found a match for ${title} at ${library}.`],
    button: { label: 'See the book', href: links.book },
    note: 'This was your one email for this alert. You won’t get another about it.',
    footer: footer(links),
  });
  return { subject: `${title} is now at ${library}`, ...body, headers: headers(links, id, 'found') };
}
