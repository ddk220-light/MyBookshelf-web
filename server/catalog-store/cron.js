import { createHash, timingSafeEqual } from 'node:crypto';
import { readCatalogStoreConfig } from './config.js';
import { createCatalogPolicy } from './policy.js';
import { readBookAlertConfig } from './alerts.js';

// GET /api/internal/catalog-maintenance: the daily job (plan 4.4), called by
// Vercel Cron with `Authorization: Bearer <CRON_SECRET>`. Runs with the worker
// role (CATALOG_WORKER_DATABASE_URL); never with the runtime or owner role.
// Returns counts only: no text, book keys or database details.
//
// In production (VERCEL_ENV=production) the same call also runs the
// front-page check (frontPageCheck.js) beside the maintenance, for the hosts,
// member lists and catalog links without a committed result, within the
// function's time. It needs no database; its results go to the runtime log
// only. Once server/data/front-page-results.json covers every one it does
// nothing.
//
// Also in production only, and only with book alerts switched on
// (BOOK_ALERTS=on, alerts.js), the run then checks the book alerts that are
// due (alertChecks.js), capped, with the worker role and the same book check
// as a reader's tap (`bookAlerts`, from the public router). Counts only.
export const CATALOG_MAINTENANCE_PATH = '/api/internal/catalog-maintenance';

const unavailable = res => res.status(503).json({ error: { code: 'MAINTENANCE_UNAVAILABLE', message: 'Catalog maintenance is unavailable.' } });

async function defaultFrontPage() {
  const { pendingFrontPageWork, runFrontPageChecks } = await import('./frontPageCheck.js');
  // The wall checks first, then the member lists and the catalog links
  // (frontPageCheck.js), each without a committed result.
  const work = pendingFrontPageWork();
  return work.hosts.length + work.memberLists.length + work.catalogLinks.length ? runFrontPageChecks(work) : { checked: 0, remaining: 0 };
}

async function defaultAlertChecks(options) {
  const { createPgAlertRows, runAlertChecks } = await import('./alertChecks.js');
  return runAlertChecks({ ...options, rows: createPgAlertRows(options.db) });
}

export function createCatalogMaintenanceMiddleware({ env = process.env, policy = createCatalogPolicy(), connect = null, frontPage = defaultFrontPage,
  bookAlerts = () => null, alertChecks = defaultAlertChecks } = {}) {
  let db = null;
  const maintain = async config => {
    if (!config.workerDatabaseUrl) return null;
    try {
      const [{ createCatalogDatabase }, { runCatalogMaintenance }] = await Promise.all([import('./pool.js'), import('./maintenance.js')]);
      db ||= connect ? connect(config.workerDatabaseUrl) : createCatalogDatabase(config.workerDatabaseUrl, { max: 1, statementTimeoutMs: 30_000 });
      const role = (await db.query(`SELECT rolsuper, rolbypassrls, pg_has_role(current_user, c.relowner, 'USAGE') AS owns
        FROM pg_roles r CROSS JOIN pg_class c WHERE rolname = current_user AND c.oid = 'holdings_answers'::regclass`)).rows[0];
      // The job must not run as the owner: the worker role only deletes and rolls up.
      if (!role || role.rolsuper || role.rolbypassrls || role.owns) throw new Error('Privileged worker role.');
      return await runCatalogMaintenance(db, { policy });
    } catch {
      return null;
    }
  };
  // After the maintenance, with its verified worker connection.
  const checkAlerts = async config => {
    const alertConfig = readBookAlertConfig(env, { durable: config.storeEnabled && Boolean(config.workerDatabaseUrl), bucketSecret: config.bucketSecret });
    const alerts = bookAlerts?.();
    if (env.VERCEL_ENV !== 'production' || !alertConfig.enabled || !alerts || !db) return null;
    try {
      return await alertChecks({ db, check: alerts.check, library: alerts.library, bookPath: alerts.bookPath, policyFor: policy.policyFor, config: alertConfig });
    } catch {
      return null;
    }
  };
  const middleware = async (req, res, next) => {
    if (req.path !== CATALOG_MAINTENANCE_PATH) return next();
    res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' });
    const config = readCatalogStoreConfig(env);
    const provided = req.get('Authorization') || '';
    if (typeof config.cronSecret !== 'string' || config.cronSecret.length < 32
      || !timingSafeEqual(createHash('sha256').update(provided).digest(), createHash('sha256').update(`Bearer ${config.cronSecret}`).digest())) {
      return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'This endpoint is private.' } });
    }
    if (req.method !== 'GET') return res.status(405).end();
    // Both run to their end before the answer: the function may stop once it is sent.
    const [maintained, checked] = await Promise.all([
      maintain(config).then(async result => (result ? { result, alerts: await checkAlerts(config) } : null)),
      env.VERCEL_ENV === 'production' ? Promise.resolve().then(frontPage).catch(() => null) : null]);
    if (!maintained) return unavailable(res);
    const alerts = maintained.alerts;
    return res.json({ ...maintained.result, ...(checked ? { frontPage: { checked: checked.checked, remaining: checked.remaining } } : {}),
      ...(alerts ? { alertChecks: { due: alerts.due, checked: alerts.checked, found: alerts.found, mailed: alerts.mailed, skipped: alerts.skipped } } : {}) });
  };
  middleware.close = async () => { await db?.end?.(); db = null; };
  return middleware;
}
