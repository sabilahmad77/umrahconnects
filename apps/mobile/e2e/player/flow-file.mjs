/**
 * Reads the small part of YAML the flows use (nested maps and lists, quoted and plain text, comments), so that
 * running them needs no extra package. Anything else is refused with its line, never guessed.
 */
import { readFileSync } from 'node:fs';

function scalar(raw, where) {
  const text = raw.trim();
  if (text.startsWith('"')) {
    const end = text.match(/^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/);
    if (!end) throw new Error(`${where}: this quoted text does not end on the line.`);
    return JSON.parse(`"${end[1]}"`);
  }
  if (/^['[{|>&*!%@`]/.test(text)) throw new Error(`${where}: only plain and "double quoted" text is supported.`);
  const plain = text.replace(/\s+#.*$/, '');
  if (plain === 'true' || plain === 'false') return plain === 'true';
  return /^-?\d+(\.\d+)?$/.test(plain) ? Number(plain) : plain;
}

const KEY = /^([A-Za-z_][\w-]*):(?:\s+(.*))?$/;

export function parseYaml(source, file = 'yaml') {
  const lines = source.split(/\r?\n/)
    .map((text, i) => ({ indent: text.length - text.trimStart().length, text: text.trim(), where: `${file}:${i + 1}` }))
    .filter(({ text }) => text && !text.startsWith('#'));
  let at = 0;

  const block = (indent) => (lines[at].text === '-' || lines[at].text.startsWith('- ') ? list(indent) : map(indent));
  const list = (indent) => {
    const out = [];
    while (at < lines.length && lines[at].indent === indent && /^-( |$)/.test(lines[at].text)) {
      const line = lines[at];
      const rest = line.text.slice(1).trimStart();
      if (!rest) throw new Error(`${line.where}: an empty list item.`);
      if (!KEY.test(rest)) { out.push(scalar(rest, line.where)); at += 1; continue; }
      // "- key: value" starts a map whose other keys line up with this one.
      line.indent = indent + line.text.length - rest.length;
      line.text = rest;
      out.push(map(line.indent));
    }
    return out;
  };
  const map = (indent) => {
    const out = {};
    while (at < lines.length && lines[at].indent === indent && !/^-( |$)/.test(lines[at].text)) {
      const { text, where } = lines[at];
      const found = text.match(KEY);
      if (!found) throw new Error(`${where}: expected "name: value".`);
      if (found[1] in out) throw new Error(`${where}: "${found[1]}" is given twice.`);
      at += 1;
      const next = lines[at];
      if (found[2] && !found[2].startsWith('#')) out[found[1]] = scalar(found[2], where);
      else if (next && (next.indent > indent || (next.indent === indent && /^-( |$)/.test(next.text)))) out[found[1]] = block(next.indent);
      else throw new Error(`${where}: "${found[1]}" has no value.`);
    }
    return out;
  };

  if (!lines.length) return null;
  const value = block(lines[0].indent);
  if (at < lines.length) throw new Error(`${lines[at].where}: this line does not fit the indentation above it.`);
  return value;
}

/** A flow file: its settings, then "---", then its steps. */
export function readFlow(file) {
  const source = readFileSync(file, 'utf8');
  const cut = source.match(/^---\s*$/m);
  if (!cut) throw new Error(`${file}: no "---" between the settings and the steps.`);
  const linesBefore = source.slice(0, cut.index).split('\n').length;
  return {
    file,
    settings: parseYaml(source.slice(0, cut.index), file) ?? {},
    steps: parseYaml('\n'.repeat(linesBefore) + source.slice(cut.index + cut[0].length).replace(/^\r?\n/, ''), file) ?? [],
  };
}
