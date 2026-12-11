// Persistent account storage (data/accounts.json).
//
// Saves the bot list (tokens, Microsoft account names, server, per-bot settings) so it
// survives restarts. Microsoft *refresh tokens* are already cached by prismarine-auth
// in data/profiles/; this file only remembers which accounts exist.
//
// File is written atomically with mode 0600. If ACCOUNTS_KEY is set, the contents are
// encrypted with AES-256-GCM (key derived with scrypt).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('./config');

const VERSION = 1;
let cachedKey = null;
let locked = false;           // true when the file can't be read: never overwrite it then

function key() {
  if (!cachedKey) cachedKey = crypto.scryptSync(config.accountsKey, 'afk-client-accounts-v1', 32);
  return cachedKey;
}

function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64');
}

function decrypt(b64) {
  const buf = Buffer.from(b64, 'base64');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
}

/** Returns { accounts, error }. Never throws. */
function load() {
  let raw;
  try {
    raw = fs.readFileSync(config.accountsFile, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { accounts: [], error: null };
    locked = true;
    return { accounts: [], error: `Could not read ${path.basename(config.accountsFile)}: ${e.message}` };
  }
  try {
    const file = JSON.parse(raw);
    let json;
    if (file.encrypted) {
      if (!config.accountsKey) throw new Error('file is encrypted but ACCOUNTS_KEY is not set');
      json = decrypt(file.payload);
    } else {
      json = file.payload;
    }
    const accounts = JSON.parse(json);
    if (!Array.isArray(accounts)) throw new Error('unexpected format');
    return { accounts, error: null };
  } catch (e) {
    locked = true;   // keep the file untouched so a wrong key / typo can't wipe saved accounts
    return { accounts: [], error: `Could not open saved accounts (${e.message}). The file was left untouched and saving is disabled.` };
  }
}

/** Atomic write. Returns an error string or null. */
function save(accounts) {
  if (locked) return 'saving is disabled (saved accounts could not be loaded)';
  try {
    const json = JSON.stringify(accounts);
    const file = config.accountsKey
      ? { version: VERSION, encrypted: true, payload: encrypt(json) }
      : { version: VERSION, encrypted: false, payload: json };
    fs.mkdirSync(path.dirname(config.accountsFile), { recursive: true });
    const tmp = config.accountsFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(file, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, config.accountsFile);
    return null;
  } catch (e) {
    return e.message;
  }
}

module.exports = { load, save, get encrypted() { return !!config.accountsKey; } };
