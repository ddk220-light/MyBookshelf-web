// npm run indexnow                    dry run from the local build, no network
// npm run indexnow -- --submit        send every live sitemap URL
// npm run indexnow -- --submit --since 2026-12-01   only pages changed since
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { origin } from './build-pages.mjs';
import { parseArgs, run } from './indexnow-core.mjs';

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await run({ args: parseArgs(process.argv.slice(2), process.env), origin, fetchImpl: fetch, readFile });
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
