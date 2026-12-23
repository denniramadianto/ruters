#!/usr/bin/env node
'use strict';
/* Issue a one-time pairing token. Run this from Muse chat on request:
 *   node scripts/pair.js [--minutes 30] [--role riset]
 * Prints the token ONCE for the owner to paste into the bot DM (/token ...).
 * Only its SHA-256 hash is stored in state/pairing.json.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const minutes = Math.max(1, Math.min(24 * 60, parseInt(arg('minutes', '30'), 10) || 30));
const role = arg('role', '');
const token = `rtr-${crypto.randomBytes(18).toString('base64url')}`;
const stateDir = path.join(root, 'state');
fs.mkdirSync(stateDir, { recursive: true });
const pairing = {
  hash: crypto.createHash('sha256').update(token).digest('hex'),
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + minutes * 60000).toISOString(),
  usedAt: null,
  role: role || null,
};
const file = path.join(stateDir, 'pairing.json');
fs.writeFileSync(`${file}.tmp`, JSON.stringify(pairing, null, 2) + '\n');
fs.renameSync(`${file}.tmp`, file);
console.log(`Token pairing (berlaku ${minutes} menit, sekali pakai). Kirim ke bot lewat chat pribadi:`);
console.log(`/token ${token}`);
console.log('Jangan kirim token ini ke grup atau screenshot-nya ke siapa pun.');
