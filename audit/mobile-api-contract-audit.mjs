#!/usr/bin/env node

/**
 * Read-only audit of literal API calls in the Expo client against the latest
 * committed Nest route-policy inventory. This deliberately does not import or
 * execute mobile code.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const mobileRoot = join(root, 'apps', 'mobile');
const inventoryPath = join(root, 'docs', 'control-tower', 'evidence', 'api-route-policies.json');
const inventory = JSON.parse(readFileSync(inventoryPath, 'utf8'));

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(path);
    return ['.ts', '.tsx'].includes(extname(entry.name)) && statSync(path).isFile() ? [path] : [];
  });
}

function normalizeClientPath(raw) {
  return (
    raw
      .split('?')[0]
      .replace(/\$\{[^}]+\}/g, ':param')
      .replace(/\/+/g, '/')
      .replace(/\/$/, '') || '/'
  );
}

function routeMatches(clientPath, routePath) {
  const client = clientPath.split('/').filter(Boolean);
  const route = routePath.split('/').filter(Boolean);
  if (client.length !== route.length) return false;
  return route.every(
    (segment, index) =>
      segment.startsWith(':') || client[index] === ':param' || client[index] === segment,
  );
}

const calls = [];
const callPattern = /apiClient\.(get|post|put|patch|delete)\s*\(\s*([`'"])([^`'"]+)\2/g;
for (const file of sourceFiles(mobileRoot)) {
  const source = readFileSync(file, 'utf8');
  let match;
  while ((match = callPattern.exec(source))) {
    const before = source.slice(0, match.index);
    calls.push({
      method: match[1].toUpperCase(),
      path: normalizeClientPath(match[3]),
      file: relative(root, file),
      line: before.split('\n').length,
    });
  }
}

const missing = calls.filter(
  (call) =>
    !inventory.routes.some(
      (route) => route.method === call.method && routeMatches(call.path, route.path),
    ),
);

const result = {
  inventoryGeneratedAt: inventory.generatedAt,
  inventoryRoutes: inventory.total,
  literalMobileCalls: calls.length,
  matched: calls.length - missing.length,
  missing,
};

process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
process.exitCode = missing.length ? 1 : 0;
