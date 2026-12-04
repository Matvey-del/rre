import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const envPath = path.join(root, '.env');
const examplePath = path.join(root, '.env.example');

if (fs.existsSync(envPath)) {
  console.log('.env already exists; leaving it untouched.');
  process.exit(0);
}

let content = fs.readFileSync(examplePath, 'utf8');
const key = crypto.randomBytes(32).toString('hex');
content = `${content.trimEnd()}\nSESSION_ENCRYPTION_KEY=${key}\n`;
fs.writeFileSync(envPath, content, { mode: 0o600 });
console.log('Created .env and generated a private session-encryption key.');
console.log('Now set TG_API_ID and TG_API_HASH from a fresh Telegram API app in .env.');
