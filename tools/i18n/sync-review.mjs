#!/usr/bin/env node
/**
 * Keeps client/src/v2/i18n/review.json in sync with client/src/v2/i18n/en.ts
 * without hand-editing thousands of JSON lines.
 *
 * Usage:
 *   node tools/i18n/sync-review.mjs                           # sync missing/removed keys
 *   node tools/i18n/sync-review.mjs --check                   # exit 1 if out of sync
 *   node tools/i18n/sync-review.mjs --approve ta,hi --by DR --on 2026-12-12
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const EN_PATH = resolve(ROOT, 'client/src/v2/i18n/en.ts');
const REVIEW_PATH = resolve(ROOT, 'client/src/v2/i18n/review.json');

function extractEnKeys(source) {
  const start = source.indexOf('export const en = {');
  if (start === -1) throw new Error('Could not find `export const en = {` in en.ts');
  const keys = [];
  const stack = [];
  let inString = false;
  let quote = '';
  let lineComment = false;
  let blockComment = false;
  let depth = 0;

  // Line-oriented parser for the well-structured `en` object literal.
  const body = source.slice(start);
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    // Strip comments safely outside strings/templates.
    let line = '';
    let inTemplate = false;
    for (let j = 0; j < raw.length; j++) {
      const ch = raw[j], next = raw[j + 1];
      if (blockComment) {
        if (ch === '*' && next === '/') { blockComment = false; j++; }
        continue;
      }
      if (!inString && !inTemplate && ch === '/' && next === '*') { blockComment = true; j++; continue; }
      if (!inString && !inTemplate && ch === '/' && next === '/') break;
      if (!inTemplate && (ch === "'" || ch === '"') && raw[j - 1] !== '\\') {
        if (!inString) { inString = true; quote = ch; }
        else if (quote === ch) inString = false;
      } else if (!inString && ch === '`' && raw[j - 1] !== '\\') {
        inTemplate = !inTemplate;
      }
      line += ch;
    }
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (i === 0) { depth = 1; continue; }
    if (trimmed === '} as const;' || (depth === 1 && trimmed.startsWith('}'))) break;

    if (depth === 1) {
      const section = /^([A-Za-z0-9_]+)\s*:\s*\{$/.exec(trimmed);
      if (section) { stack.push(section[1]); depth = 2; continue; }
      const topLeaf = /^([A-Za-z0-9_]+)\s*:/.exec(trimmed);
      if (topLeaf) keys.push(topLeaf[1]);
    } else if (depth === 2) {
      if (trimmed.startsWith('}')) { stack.pop(); depth = 1; continue; }
      const leaf = /^([A-Za-z0-9_]+)\s*(?::|,)/.exec(trimmed);
      if (leaf) keys.push(`${stack[0]}.${leaf[1]}`);
    }
    void lineComment;
  }
  return keys;
}

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const approveIdx = args.indexOf('--approve');
const approveLangs = approveIdx >= 0 ? (args[approveIdx + 1] || '').split(',').map(s => s.trim()).filter(Boolean) : [];
const byIdx = args.indexOf('--by');
const by = byIdx >= 0 ? (args[byIdx + 1] || '') : '';
const onIdx = args.indexOf('--on');
const on = onIdx >= 0 ? (args[onIdx + 1] || '') : new Date().toISOString().slice(0, 10);

const enKeys = extractEnKeys(readFileSync(EN_PATH, 'utf8'));
const review = JSON.parse(readFileSync(REVIEW_PATH, 'utf8'));
const SUPPORTED_REVIEW_LANGS = ['ta', 'hi', 'te', 'bn', 'mr'];
review.languages ||= {};
review.keys ||= {};
let changed = false;

for (const lang of SUPPORTED_REVIEW_LANGS) {
  if (!review.languages[lang]) {
    review.languages[lang] = { approved: false, by: '', on: '' };
    changed = true;
  }
  const existing = review.keys[lang] || {};
  const next = {};
  const approving = approveLangs.includes(lang);
  for (const key of enKeys) {
    if (existing[key]) {
      next[key] = approving
        ? { status: 'reviewed-final', by: by || existing[key].by || 'DR', on: on || existing[key].on }
        : existing[key];
    } else {
      changed = true;
      next[key] = approving
        ? { status: 'reviewed-final', by: by || 'DR', on }
        : { status: 'machine-draft', by: '', on: '' };
    }
  }
  if (Object.keys(existing).length !== enKeys.length) changed = true;
  if (approving) {
    review.languages[lang] = { approved: true, by: by || review.languages[lang]?.by || 'DR', on };
    changed = true;
  }
  review.keys[lang] = next;
}

const serialized = JSON.stringify(review, null, 2) + '\n';
const before = readFileSync(REVIEW_PATH, 'utf8');
if (checkOnly) {
  if (before !== serialized) {
    console.error('review.json is out of sync with en.ts. Run: node tools/i18n/sync-review.mjs');
    process.exit(1);
  }
  console.log(`review.json is in sync (${enKeys.length} keys per language).`);
} else if (before !== serialized || changed) {
  writeFileSync(REVIEW_PATH, serialized);
  console.log(`Updated review.json (${enKeys.length} keys per language${approveLangs.length ? `, approved: ${approveLangs.join(', ')}` : ''}).`);
} else {
  console.log(`review.json already up to date (${enKeys.length} keys per language).`);
}
