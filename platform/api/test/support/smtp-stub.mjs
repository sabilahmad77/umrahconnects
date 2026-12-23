/**
 * TEST/DEVELOPMENT ONLY — a mail server that delivers nothing. It accepts every message and appends its text
 * to a file, in the form the browser tests read (apps/web/scripts/lib/browser.mjs):
 *
 *   [dev-mail] to=<recipient> subject="<subject>"
 *   <text body>
 *
 * The API's own log cannot serve for this: it hides addresses and one-time links. Listens on 127.0.0.1 only.
 *
 *   STUB_PORT=3203 STUB_MAIL_FILE=/tmp/mail.log node test/support/smtp-stub.mjs
 *   API: MAIL_DRIVER=smtp SMTP_HOST=127.0.0.1 SMTP_PORT=3203 SMTP_USER=any SMTP_PASS=any MAIL_FROM=…
 */
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import net from 'node:net';
import process from 'node:process';

const PORT = Number(process.env.STUB_PORT ?? 3203);
const FILE = process.env.STUB_MAIL_FILE;
if (!FILE) throw new Error('STUB_MAIL_FILE is required');

const header = (head, name) => head.replace(/\r\n[ \t]+/g, ' ').match(new RegExp(`^${name}:\\s*(.*)$`, 'im'))?.[1] ?? '';

/** RFC 2047 words, as nodemailer writes a subject that is not plain ASCII. */
const words = (value) =>
  value
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(/=\?utf-8\?([bq])\?([^?]*)\?=/gi, (_, kind, data) =>
      kind.toLowerCase() === 'b' ? Buffer.from(data, 'base64').toString('utf8') : quotedPrintable(data.replace(/_/g, ' ')));

function quotedPrintable(body) {
  const bytes = body.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  return Buffer.from(bytes, 'latin1').toString('utf8');
}

/** The first text/plain part of a message, decoded. */
function plainText(source) {
  const split = source.indexOf('\r\n\r\n');
  const [head, body] = [source.slice(0, split), source.slice(split + 4)];
  const type = header(head, 'content-type');
  const boundary = type.match(/boundary="?([^";]+)"?/i)?.[1];
  if (boundary) {
    for (const part of body.split(`--${boundary}`).slice(1)) {
      const text = part.startsWith('--') ? null : plainText(part.replace(/^\r\n/, ''));
      if (text !== null) return text;
    }
    return null;
  }
  if (type && !/^text\/plain/i.test(type)) return null;
  const encoding = header(head, 'content-transfer-encoding').toLowerCase();
  if (encoding === 'base64') return Buffer.from(body, 'base64').toString('utf8');
  return encoding === 'quoted-printable' ? quotedPrintable(body) : Buffer.from(body, 'latin1').toString('utf8');
}

net
  .createServer((socket) => {
    let buffer = '';
    let recipients = [];
    let receiving = false;
    const reply = (line) => socket.write(`${line}\r\n`);
    const command = (line) => {
      const verb = line.slice(0, 4).toUpperCase();
      if (verb === 'EHLO') reply('250-localhost\r\n250 AUTH PLAIN');
      else if (verb === 'AUTH') reply('235 ok');
      else if (verb === 'MAIL') { recipients = []; reply('250 ok'); }
      else if (verb === 'RCPT') { recipients.push(line.match(/<([^>]*)>/)?.[1] ?? ''); reply('250 ok'); }
      else if (verb === 'DATA') { receiving = true; reply('354 go on'); }
      else if (verb === 'QUIT') { reply('221 bye'); socket.end(); }
      else reply('250 ok');
    };
    socket.setEncoding('latin1');
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buffer += chunk;
      for (;;) {
        const end = buffer.indexOf(receiving ? '\r\n.\r\n' : '\r\n');
        if (end < 0) return;
        const piece = buffer.slice(0, end);
        buffer = buffer.slice(end + (receiving ? 5 : 2));
        if (!receiving) {
          command(piece);
          continue;
        }
        receiving = false;
        const source = piece.replace(/^\.\./gm, '.');
        const subject = words(header(source.slice(0, source.indexOf('\r\n\r\n')), 'subject'));
        const text = (plainText(source) ?? '').replace(/\r\n/g, '\n');
        for (const to of recipients) fs.appendFileSync(FILE, `[dev-mail] to=${to} subject="${subject}"\n${text}\n`);
        reply('250 kept');
      }
    });
    reply('220 test mail server');
  })
  .listen(PORT, '127.0.0.1');
fs.appendFileSync(FILE, '');
