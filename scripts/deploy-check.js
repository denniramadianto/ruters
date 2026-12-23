#!/usr/bin/env node
// Cek kesiapan deploy tanpa mencetak rahasia apa pun.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let ok = true;
const check = (label, cond) => { console.log(`${cond ? 'OK ' : 'X  '} ${label}`); if (!cond) ok = false; };
const wranglerPath = path.join(root, 'gateway/wrangler.jsonc');
check('gateway/wrangler.jsonc ada (salin dari wrangler.example.jsonc)', fs.existsSync(wranglerPath));
if (fs.existsSync(wranglerPath)) {
  const wrangler = fs.readFileSync(wranglerPath, 'utf8');
  check('database_id D1 sudah diisi', !wrangler.includes('ISI_ID_D1'));
  check('ADMIN_IDS sudah diisi', !wrangler.includes('ISI_TELEGRAM_ID_ADMIN'));
  check('GROUP_CHAT_IDS sudah diisi', !wrangler.includes('ISI_ID_GRUP'));
}
check('migrasi D1 ada', fs.existsSync(path.join(root, 'gateway/migrations/0001_init.sql')));
const cfgPath = path.join(root, 'config.local.json');
check('config.local.json ada', fs.existsSync(cfgPath));
if (fs.existsSync(cfgPath)) {
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  check('botUsername terisi', !!cfg.botUsername);
  check('gatewayUrl terisi', !!cfg.gatewayUrl);
  check('workerKey terisi', !!cfg.workerKey);
}
console.log(ok ? '\nSiap deploy.' : '\nBelum siap: lengkapi yang bertanda X (lihat BOOTSTRAP.md).');
process.exit(ok ? 0 : 1);
