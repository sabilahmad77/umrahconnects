/**
 * What the scripts here share about the workspace: its pages, who may open them, the demo
 * accounts and where the records of a record page are listed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { api } from './browser.mjs';

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SEED_FILE = path.resolve(WEB_DIR, '../../platform/api/prisma/scripts/seed-demo-roles.ts');

/** The lists that hold the records of a record page that not every account has. */
export const LISTS = {
  '/pilgrims/[id]': ['/pilgrims'],
  '/groups/[id]': ['/groups'],
  '/bookings/[id]': ['/bookings'],
  '/compliance/[id]': ['/compliance/visas'],
  '/hotels/[id]': ['/hotels'],
  '/transport/vehicles/[id]': ['/transport/vehicles'],
  '/transport/drivers/[id]': ['/transport/drivers'],
  '/transport/routes/[id]': ['/transport/routes'],
  '/finance/invoices/[id]': ['/finance/invoices'],
  '/requests/[id]': ['/marketplace/requests/mine', '/marketplace/requests/open'],
  '/visa-requests/[id]': ['/visa-requests'],
  '/social/groups/[id]': ['/groups/mine'],
};

/** The first record this account finds for a record page, or null. */
export async function recordId(page, session, pattern) {
  for (const url of [...(LISTS[pattern] ?? []), ...(pattern === '/marketplace/[id]' ? ['/marketplace/listings'] : [])]) {
    const { status, body } = await api(page, session, 'GET', url);
    if (status !== 200) continue;
    const list = [body?.data, body?.data?.items, body?.items, body?.data?.data].find(Array.isArray);
    if (list?.[0]?.id) return list[0].id;
  }
  return null;
}

export function pagePatterns() {
  const found = [];
  const walk = (dir, segments, workspace) => {
    const file = path.join(dir, 'page.tsx');
    // A page that only forwards to another one is reached by its address in a menu and never stays on screen.
    if (fs.existsSync(file) && !/^\s*redirect\(/m.test(fs.readFileSync(file, 'utf8'))) found.push({ pattern: `/${segments.join('/')}`, workspace });
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const group = /^\(.*\)$/.test(entry.name);
      walk(path.join(dir, entry.name), group ? segments : [...segments, entry.name], workspace || entry.name === '(dashboard)');
    }
  };
  walk(path.join(WEB_DIR, 'app'), [], false);
  return found;
}

/** The app's own access rules, loaded from their source so that this script cannot drift from them. */
function loadAccessRules() {
  const require = createRequire(import.meta.url);
  const ts = require('typescript');
  const load = (file) => {
    const source = fs.readFileSync(path.join(WEB_DIR, 'lib', `${file}.ts`), 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
    const loaded = { exports: {} };
    new Function('module', 'exports', 'require', outputText)(loaded, loaded.exports, (name) => load(name.replace('./', '')));
    return loaded.exports;
  };
  return load('workspace-access');
}
export const { canOpenRoute } = loadAccessRules();

export function demoAccounts() {
  const source = fs.readFileSync(SEED_FILE, 'utf8');
  const rows = [...source.matchAll(/\{\s*email:\s*'([^']+)',\s*org:\s*([^,]+),\s*role:\s*'([A-Z_]+)'/g)]
    .map(([, email, org, role]) => ({ email, org: org.trim().replace(/'/g, ''), role }));
  return rows.map((r) => ({ ...r, label: rows.filter((o) => o.role === r.role).length > 1 ? `${r.role}@${r.org}` : r.role }));
}
