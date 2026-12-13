// encryption
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const KEY_FILE = path.join(__dirname, '..', '..', '..', '.settings-key');
let masterKey = null;
const subKeys = new Map();
let warn = (msg) => console.warn(`[WARN] ${msg}`);

// restrict key file access
function lockDownKeyFile(file) {
  try {
    if (process.platform === 'win32') {
      const user = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : process.env.USERNAME;
      if (!user) return;
      // Windows file permissions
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
    // create key file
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

// encrypt
function seal(purpose, plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', subKey(purpose), iv);
  cipher.setAAD(Buffer.from(purpose, 'utf8'));
  const data = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  return ['v2', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':');
}

// decrypt
function open(purpose, boxed) {
  const [version, iv, tag, data] = String(boxed).split(':');
  if (!['v1', 'v2'].includes(version) || !iv || !tag || data === undefined) throw new Error('Unrecognised encrypted value');
  const key = version === 'v2' ? subKey(purpose) : loadMasterKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  if (version === 'v2') decipher.setAAD(Buffer.from(purpose, 'utf8'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}

// encrypted value check
const isSealed = (v) => typeof v === 'string' && /^v[12]:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]*$/.test(v);

module.exports = {
  seal,
  open,
  isSealed,
  setLogger: (fn) => { warn = fn; },
  // legacy helpers
  decrypt: (boxed) => open('legacy', boxed),
  _resetKeyCache: () => { masterKey = null; subKeys.clear(); },
  _KEY_FILE: KEY_FILE,
};
