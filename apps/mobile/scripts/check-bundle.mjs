#!/usr/bin/env node
/**
 * Fails when an exported app bundle holds more than one copy of React. The website uses a newer React than the
 * app, and which one an undeclared import finds depends on the install; two copies stop the app at its first hook.
 *
 *   expo export --platform android --platform ios --source-maps --output-dir <dir>
 *   node scripts/check-bundle.mjs <dir>
 */
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
if (!dir) {
  console.error('Usage: node scripts/check-bundle.mjs <expo export folder>');
  process.exit(2);
}

const maps = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.map'));
let failed = maps.length === 0;
if (failed) console.error(`No source maps in ${dir}. Export with --source-maps.`);
for (const file of maps) {
  const { sources } = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  const copies = new Set(sources.map((s) => s.match(/^(.*\/node_modules\/react)\/(?:index|cjs\/react\.\w+)\.js$/)?.[1]).filter(Boolean));
  console.log(`${file}: ${copies.size} React (${[...copies].join(', ') || 'none found'})`);
  if (copies.size !== 1) failed = true;
}
if (failed) {
  console.error('Expected exactly one React in every bundle. See resolveRequest in metro.config.js.');
  process.exit(1);
}
