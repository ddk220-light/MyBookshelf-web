// The Google tag for mybookshelf.cloud, exactly as Google gave it to the owner
// (24 November 2026). Do not edit it: what it measures is set in Google
// Analytics, and the security policy allows its inline script by its hash
// (shared/security-policy.mjs). It is in client/index.html and on every public
// page (tools/seo/build-pages.mjs). See docs/GOOGLE_TAG.md.
export const GOOGLE_TAG_SNIPPET = `<script async src="https://www.googletagmanager.com/gtm.js?id=G-G2QJ7MKTQ9"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
</script>`;

// Only the real site carries the tag: a page is built with it only when Vercel
// builds a production deployment (VERCEL_ENV=production, deploys from main).
// Local builds, dev servers, previews and CI leave it out of the page, so their
// visits are never counted. The snippet itself is never changed or wrapped in
// a condition; it is either in the page, whole, or not there at all.

/** True when this build is Vercel's production build. */
export const googleTagOn = (env = {}) => env.VERCEL_ENV === 'production';

/** The snippet for a production build, else an empty string. */
export const googleTagFor = (env = {}) => googleTagOn(env) ? GOOGLE_TAG_SNIPPET : '';

/**
 * The app shell (client/index.html) for this build: as it is for production,
 * else with the snippet and the line it stands on taken out. A shell without
 * the snippet is an error, so a changed snippet is never shipped by accident.
 */
export function appShellFor(html, env = {}) {
  if (!html.includes(GOOGLE_TAG_SNIPPET)) throw Error('The app shell does not carry the Google tag snippet unchanged');
  if (googleTagOn(env)) return html;
  return html.replace(GOOGLE_TAG_SNIPPET + '\n', '').replace(GOOGLE_TAG_SNIPPET, '');
}
