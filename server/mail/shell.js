// The look of MyBookshelf email: the same card, colours and type as account
// mail (server/jobs/mail.js), shared by book alerts. Every value is escaped;
// links must already be absolute https (or local http) addresses.

export const escapeHtml = (value = '') => String(value).replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const MUTED = 'color:#6b6259';

/**
 * { title, paragraphs: [text], button: { label, href }, note, footer: { text, links: [{ label, href }] } }
 * -> { html, text }. Plain text mirrors the HTML, links written out.
 */
export function renderMailShell({ title, paragraphs = [], button, note, footer }) {
  const footerLinks = footer?.links || [];
  const html = `<div style="background:#faf7f1;padding:32px;font:16px/1.6 system-ui,sans-serif;color:#1f1a17">`
    + `<div style="max-width:480px;margin:auto;background:#fff;border:1px solid #e4ddd2;border-radius:12px;padding:28px">`
    + `<h1 style="font:500 30px/1.2 Georgia,serif">${escapeHtml(title)}</h1>`
    + paragraphs.map(text => `<p>${escapeHtml(text)}</p>`).join('')
    + (button ? `<p><a href="${escapeHtml(button.href)}" style="display:inline-block;background:#2f5340;color:white;text-decoration:none;padding:12px 20px;border-radius:8px">${escapeHtml(button.label)}</a></p>` : '')
    + (note ? `<p style="font-size:13px;${MUTED}">${escapeHtml(note)}</p>` : '')
    + `<p style="border-top:1px solid #efe9df;padding-top:12px;font-size:12px;${MUTED}">${footer?.text ? escapeHtml(footer.text) + (footerLinks.length ? ' ' : '') : ''}`
    + footerLinks.map(link => `<a href="${escapeHtml(link.href)}" style="${MUTED}">${escapeHtml(link.label)}</a>`).join(' · ')
    + `<br>MyBookshelf</p></div></div>`;
  const text = [title, ...paragraphs, button ? `${button.label}: ${button.href}` : null, note || null,
    footer?.text || null, ...footerLinks.map(link => `${link.label}: ${link.href}`), 'MyBookshelf'].filter(Boolean).join('\n\n');
  return { html, text };
}
