// IndexNow: tells Bing and the other IndexNow engines (not Google) that a
// public page is new or changed. The key is public by design: engines check
// that https://mybookshelf.cloud/<key>.txt holds it before trusting a
// submission. Only public sitemap URLs are ever sent; nothing about readers.
export const INDEXNOW_KEY = '8271b05e6fd1d475a14beac540a78a2c';
export const INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow';
export const INDEXNOW_BATCH = 10000;

export const keyFileName = (key = INDEXNOW_KEY) => `${key}.txt`;
export const keyLocation = (origin, key = INDEXNOW_KEY) => `${origin}/${keyFileName(key)}`;

const unescape = text => text.replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" })[e]);

// The sitemap is written on one line; read each <url> with its optional <lastmod>.
export function parseSitemap(xml) {
  return [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map(([, body]) => {
    const loc = body.match(/<loc>([\s\S]*?)<\/loc>/), lastmod = body.match(/<lastmod>([\s\S]*?)<\/lastmod>/);
    return loc ? { loc: unescape(loc[1].trim()), lastmod: lastmod ? lastmod[1].trim() : null } : null;
  }).filter(Boolean);
}

// Only https URLs on this site's exact host. With since (YYYY-MM-DD), only
// pages whose lastmod is on or after it; undated pages are left out then.
export function selectUrls(entries, { origin, since = null }) {
  const host = new URL(origin).host, seen = new Set(), urls = [];
  for (const { loc, lastmod } of entries) {
    let url; try { url = new URL(loc); } catch { continue; }
    if (url.protocol !== 'https:' || url.host !== host) continue;
    if (since && (!lastmod || lastmod.slice(0, 10) < since)) continue;
    if (!seen.has(url.href)) { seen.add(url.href); urls.push(url.href); }
  }
  return urls;
}

export function buildPayloads(urls, { origin, key = INDEXNOW_KEY }) {
  const payloads = [];
  for (let i = 0; i < urls.length; i += INDEXNOW_BATCH) payloads.push({ host: new URL(origin).host, key, keyLocation: keyLocation(origin, key), urlList: urls.slice(i, i + INDEXNOW_BATCH) });
  return payloads;
}

// Dry run unless --submit. Submitting never happens from CI.
export function parseArgs(argv, env = {}) {
  const args = { submit: false, since: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--submit') args.submit = true;
    else if (arg === '--since') args.since = argv[++i];
    else if (arg.startsWith('--since=')) args.since = arg.slice('--since='.length);
    else throw new Error(`Unknown option ${arg}. Use --submit and --since YYYY-MM-DD.`);
  }
  if (args.since !== null && !/^\d{4}-\d{2}-\d{2}$/.test(args.since || '')) throw new Error('--since needs a date as YYYY-MM-DD');
  if (args.submit && (env.CI || env.GITHUB_ACTIONS)) throw new Error('IndexNow submissions are made by hand, never from CI.');
  return args;
}

// A dry run reads the local build and touches no network. A submission
// first checks that the live key file holds the key, then reads the live
// sitemap, so only pages that are already deployed are ever sent.
export async function run({ args, origin, fetchImpl, readFile, log = console.log, key = INDEXNOW_KEY }) {
  if (!args.submit) {
    const urls = selectUrls(parseSitemap(await readFile('client/dist/sitemap.xml', 'utf8')), { origin, since: args.since });
    const payloads = buildPayloads(urls, { origin, key });
    log(`Dry run: ${urls.length} URLs in ${payloads.length} batch(es) would go to ${INDEXNOW_ENDPOINT}. Nothing was sent; add --submit to send.`);
    if (payloads[0]) log(JSON.stringify({ ...payloads[0], urlList: payloads[0].urlList.slice(0, 5) }, null, 2));
    return { sent: 0, urls };
  }
  const get = async (url, init = {}, done = 0) => {
    try { return await fetchImpl(url, { signal: AbortSignal.timeout(30000), ...init }); }
    catch (error) { throw new Error(`${url} could not be reached (${error.message}); ${done ? `${done} URLs had already been accepted` : 'nothing was sent'}.`); }
  };
  const check = await get(keyLocation(origin, key));
  if (!check.ok || (await check.text()).trim() !== key) throw new Error(`The live key file ${keyLocation(origin, key)} does not hold the key yet; nothing was sent.`);
  const sitemap = await get(`${origin}/sitemap.xml`);
  if (!sitemap.ok) throw new Error(`Could not read the live sitemap (${sitemap.status}); nothing was sent.`);
  const urls = selectUrls(parseSitemap(await sitemap.text()), { origin, since: args.since });
  let sent = 0;
  for (const payload of buildPayloads(urls, { origin, key })) {
    const res = await get(INDEXNOW_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(payload) }, sent);
    if (res.status !== 200 && res.status !== 202) throw new Error(`IndexNow answered ${res.status} after ${sent} URLs were accepted.`);
    sent += payload.urlList.length;
  }
  log(`Sent ${sent} URLs to IndexNow.`);
  return { sent, urls };
}
