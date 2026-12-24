// One email through Resend's API (the provider account mail already uses,
// server/jobs/mail.js). Used by book alerts; account mail keeps its own call.
// Nothing about a message (address, subject, body or the provider's answer)
// is ever logged or put in an error: a failure is one fixed message.

export class MailNotSent extends Error {
  constructor() { super('The mail provider did not accept the message.'); this.name = 'MailNotSent'; }
}

/**
 * Sends `message` ({ to, subject, html, text, headers? }) with Resend.
 * `idempotencyKey` makes a retry of the same message (within Resend's 24 hours)
 * send nothing new.
 */
export async function sendMail(message, { resendKey, from, idempotencyKey, fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  if (!resendKey || !from) throw new MailNotSent();
  let response;
  try {
    response = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: JSON.stringify({ from, to: message.to, subject: message.subject, html: message.html, text: message.text,
        ...(message.headers ? { headers: message.headers } : {}) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch { throw new MailNotSent(); }
  if (!response?.ok) throw new MailNotSent();
}
