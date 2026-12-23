#!/usr/bin/env node
// Muse menulis pesan/file ke outbox; worker meneruskannya ke gateway.
// Contoh: node scripts/enqueue.js --chat -100123 --thread 17 --text "halo"
//         node scripts/enqueue.js --chat -100123 --file hasil.zip --caption "/file hasil.zip"
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const get = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const chatId = Number(get('--chat'));
if (!chatId) { console.error('wajib --chat <id>'); process.exit(1); }
const msg = {
  chatId,
  threadId: get('--thread') ? Number(get('--thread')) : null,
  text: get('--text'),
  file: get('--file') ? path.resolve(get('--file')) : null,
  caption: get('--caption'),
};
const name = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.json`;
fs.mkdirSync(path.join(root, 'outbox'), { recursive: true });
fs.writeFileSync(path.join(root, 'outbox', name), JSON.stringify(msg, null, 2));
console.log('outbox:', name);
