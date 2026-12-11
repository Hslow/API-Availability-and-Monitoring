// Encryption at rest for sensitive values in the database: the Gmail App password, the sending
// Gmail address, and every endpoint's alert email address. A copy of the database (a stolen
// backup, a leaked dump, SQL access through a weak DB password) shows only ciphertext.
//
// Format "v2:<iv>:<tag>:<ciphertext>" (base64):
//  - AES-256-GCM: confidentiality + tamper detection (a modified value fails to decrypt).
//  - A separate sub-key per PURPOSE, derived from the master key with HKDF-SHA256, and the
//    purpose bound in as GCM "additional data": a value encrypted for one purpose (e.g. an alert
//    email) can't be copied into another field (e.g. the App password) and decrypt there.
//  - A fresh random 96-bit IV per value, so the same email encrypts differently every time and
//    equal addresses can't be spotted by comparing ciphertexts.
// "v1:..." values (written before purpose keys existed) are still read, and re-encrypted as v2.
//
// MASTER KEY (32 bytes) - never stored in the database:
//  - SETTINGS_ENCRYPTION_KEY in backend/.env (64 hex chars), or
//  - backend/.settings-key, generated on first use and locked to the current OS user
//    (chmod 600 on Linux/macOS; on Windows the file's access list is reduced to the current
//    user only). Listed in .gitignore and .dockerignore.
// An attacker needs BOTH the database and this key; back the key up separately from the DB.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const KEY_FILE = path.join(__dirname, '..', '..', '..', '.settings-key');
let masterKey = null;
const subKeys = new Map();
let warn = (msg) => console.warn(`[WARN] ${msg}`);   // replaced by the app logger (setLogger)

/** Restrict the key file to the current user. Best effort: never stops the app. */
function lockDownKeyFile(file) {
  try {
    if (process.platform === 'win32') {
      const user = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : process.env.USERNAME;
      if (!user) return;
      // Remove inherited permissions (e.g. "Users: read") and grant only the current user.
      execFileSync('icacls', [file, '/inheritance:r', '/grant:r', `${user}:F`], { stdio: 'ignore', windowsHide: true });
    } else {
      fs.chmodSync(file, 0o600);
    }
  } catch (err) {
    warn(`Could not restrict access to ${file} (${err.message}). Make sure only your user account can read it.`);
  }
}

function loadMasterKey() {
  if (masterKey) return masterKey;
  const fromEnv = (process.env.SETTINGS_ENCRYPTION_KEY || '').trim();
  if (fromEnv) {
    if (!/^[0-9a-f]{64}$/i.test(fromEnv)) {
      throw new Error('SETTINGS_ENCRYPTION_KEY must be 64 hex characters (32 bytes). Generate one with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
    }
    masterKey = Buffer.from(fromEnv, 'hex');
    return masterKey;
  }
  if (fs.existsSync(KEY_FILE)) {
    if (process.platform !== 'win32' && (fs.statSync(KEY_FILE).mode & 0o077) !== 0) {
      warn(`${KEY_FILE} was readable by other users; tightening it to owner-only.`);
      lockDownKeyFile(KEY_FILE);
    }
    masterKey = Buffer.from(fs.readFileSync(KEY_FILE, 'utf8').trim(), 'hex');
    if (masterKey.length !== 32) { masterKey = null; throw new Error(`${KEY_FILE} is corrupt (expected 64 hex characters).`); }
    return masterKey;
  }
  const fresh = crypto.randomBytes(32);
  try {
    // 'wx' = fail if it already exists (another process won the race) rather than overwrite.
    fs.writeFileSync(KEY_FILE, fresh.toString('hex'), { mode: 0o600, flag: 'wx' });
  } catch (err) {
    if (err.code === 'EEXIST') return loadMasterKey();
    throw err;
  }
  lockDownKeyFile(KEY_FILE);
  masterKey = fresh;
  return masterKey;
}

function subKey(purpose) {
  if (!subKeys.has(purpose)) {
    const key = Buffer.from(crypto.hkdfSync('sha256', loadMasterKey(), Buffer.alloc(0), `api-monitor:${purpose}`, 32));
    subKeys.set(purpose, key);
  }
  return subKeys.get(purpose);
}

/** Encrypts `plaintext` for one purpose (e.g. 'endpoints.alert_email'). */
function seal(purpose, plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', subKey(purpose), iv);
  cipher.setAAD(Buffer.from(purpose, 'utf8'));
  const data = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  return ['v2', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':');
}

/** Decrypts a value sealed for `purpose`. Throws if tampered, wrong purpose, or wrong key. */
function open(purpose, boxed) {
  const [version, iv, tag, data] = String(boxed).split(':');
  if (!['v1', 'v2'].includes(version) || !iv || !tag || data === undefined) throw new Error('Unrecognised encrypted value');
  const key = version === 'v2' ? subKey(purpose) : loadMasterKey();   // v1 = legacy: master key, no purpose
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  if (version === 'v2') decipher.setAAD(Buffer.from(purpose, 'utf8'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}

/** True for values written by seal() (or the legacy v1 format). */
const isSealed = (v) => typeof v === 'string' && /^v[12]:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]*$/.test(v);

module.exports = {
  seal,
  open,
  isSealed,
  setLogger: (fn) => { warn = fn; },
  // Legacy helpers (v1 behaviour: master key, no purpose). Kept only for reading old values.
  decrypt: (boxed) => open('legacy', boxed),
  _resetKeyCache: () => { masterKey = null; subKeys.clear(); },
  _KEY_FILE: KEY_FILE,
};
