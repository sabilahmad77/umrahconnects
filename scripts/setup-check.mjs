#!/usr/bin/env node
// Local setup check: `pnpm setup:check`.
// Verifies the toolchain, that PostgreSQL is reachable, and that the three local env files exist.
// It never prints a value from an env file — only file names, setting names, host and port.
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
const ok = (msg) => console.log(`  ok    ${msg}`);
const bad = (msg) => { failed += 1; console.log(`  FAIL  ${msg}`); };

// Parses KEY=VALUE lines; values stay in memory and are never printed.
function readEnv(path) {
  const env = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return env;
}

function tcpReachable(host, port) {
  return new Promise((resolve) => {
    const socket = connect({ host, port, timeout: 3000 });
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('timeout', () => { socket.destroy(); resolve(false); });
    socket.once('error', () => resolve(false));
  });
}

console.log('Umrah Connect — local setup check\n');

// 1. Node.js >= 20
const nodeMajor = Number(process.versions.node.split('.')[0]);
nodeMajor >= 20
  ? ok(`node ${process.versions.node} (>= 20 required; .nvmrc pins 22)`)
  : bad(`node ${process.versions.node} — need >= 20 (22 recommended, see .nvmrc)`);

// 2. pnpm 9.12.x
const pnpm = spawnSync('pnpm', ['-v'], { cwd: root, encoding: 'utf8' });
const pnpmVersion = (pnpm.stdout || '').trim();
/^9\.12\./.test(pnpmVersion)
  ? ok(`pnpm ${pnpmVersion}`)
  : bad(`pnpm ${pnpmVersion || 'not found'} — need 9.12.x (corepack prepare pnpm@9.12.0 --activate)`);

// 3. The three local env files (presence and setting names only)
const envFiles = {
  'platform/api/.env': ['MIGRATE_DATABASE_URL', 'DATABASE_URL', 'JWT_SECRET', 'JWT_REFRESH_SECRET'],
  'apps/web/.env.local': ['NEXT_PUBLIC_API_URL'],
  'apps/web/.env.development.local': ['API_PROXY_ORIGIN'],
};
let apiEnv = null;
for (const [file, required] of Object.entries(envFiles)) {
  const path = join(root, file);
  if (!existsSync(path)) { bad(`${file} missing (NEW_MAC_HANDOFF.md, Step 3)`); continue; }
  const env = readEnv(path);
  const missing = required.filter((k) => !env[k]);
  missing.length
    ? bad(`${file} present, but these settings are empty or missing: ${missing.join(', ')}`)
    : ok(`${file} present (${required.join(', ')} set)`);
  if (file === 'platform/api/.env') apiEnv = env;
}

// 4. PostgreSQL reachable at the host/port of MIGRATE_DATABASE_URL (default 127.0.0.1:5432)
let host = '127.0.0.1';
let port = 5432;
try {
  const url = new URL(apiEnv?.MIGRATE_DATABASE_URL || apiEnv?.DATABASE_URL || 'postgresql://127.0.0.1:5432/');
  host = url.hostname || host;
  port = Number(url.port) || port;
} catch {
  // Unparseable URL: fall back to the defaults; the value itself is never printed.
}
const pgIsReady = spawnSync('pg_isready', ['-h', host, '-p', String(port)], { encoding: 'utf8' });
const reachable = pgIsReady.error ? await tcpReachable(host, port) : pgIsReady.status === 0;
reachable
  ? ok(`PostgreSQL accepting connections on ${host}:${port}`)
  : bad(`PostgreSQL not reachable on ${host}:${port} (brew services start postgresql@15)`);

console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks passed. Start everything with: pnpm dev:all');
process.exit(failed ? 1 : 0);
