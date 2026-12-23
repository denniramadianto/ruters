#!/usr/bin/env node
'use strict';
/* Muse writes an outbox item for the bridge to send to Telegram.
 *   node scripts/enqueue.js --chat -100123 --thread 42 --text "/lapor@muse1 T-001 selesai"
 *   node scripts/enqueue.js --chat -100123 --file ./hasil.zip --task T-001 --for muse3
 * Files >19MB are split automatically by the bridge.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
function arg(name) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : null;
}
const chat = arg('chat');
if (!chat) { console.error('wajib --chat <chatId>'); process.exit(2); }
const item = { id: crypto.randomUUID(), chatId: Number(chat), at: new Date().toISOString() };
if (arg('text')) item.text = arg('text');
if (arg('file')) item.documentPath = path.resolve(arg('file'));
if (arg('task')) item.taskId = arg('task');
if (arg('for')) item.forBot = arg('for').replace(/^@/, '');
if (arg('caption')) item.caption = arg('caption');
if (arg('thread')) item.threadId = Number(arg('thread'));
if (!item.text && !item.documentPath) { console.error('wajib --text atau --file'); process.exit(2); }
const outbox = path.join(root, 'outbox');
fs.mkdirSync(outbox, { recursive: true });
const name = `${Date.now()}-${item.id.slice(0, 8)}.json`;
fs.writeFileSync(path.join(outbox, `${name}.tmp`), JSON.stringify(item, null, 2) + '\n');
fs.renameSync(path.join(outbox, `${name}.tmp`), path.join(outbox, name));
console.log(`outbox: ${name}`);
