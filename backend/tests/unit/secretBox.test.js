// Encryption at rest (AES-256-GCM, per-purpose HKDF keys). The key comes from tests/setupEnv.js.
const crypto = require('crypto');
const { seal, open, isSealed, _resetKeyCache } = require('../../src/modules/settings/secretBox');
const { maskEmail } = require('../../src/utils/maskEmail');

describe('secretBox', () => {
  const original = process.env.SETTINGS_ENCRYPTION_KEY;
  afterEach(() => { process.env.SETTINGS_ENCRYPTION_KEY = original; _resetKeyCache(); });

  test('round-trips and never contains the plain text', () => {
    const boxed = seal('endpoints.alert_email', 'student01@student.uni.edu.my');
    expect(boxed).toMatch(/^v2:/);
    expect(isSealed(boxed)).toBe(true);
    expect(boxed).not.toContain('student01');
    expect(open('endpoints.alert_email', boxed)).toBe('student01@student.uni.edu.my');
  });

  test('the same address encrypts differently every time (random IV), so equal values cannot be spotted', () => {
    expect(seal('p', 'same@gmail.com')).not.toBe(seal('p', 'same@gmail.com'));
  });

  test('a value sealed for one purpose cannot be opened as another (no copying between fields)', () => {
    const boxed = seal('endpoints.alert_email', 'x@gmail.com');
    expect(() => open('settings.email.sender', boxed)).toThrow();
  });

  test('detects tampering', () => {
    const [v, iv, tag, data] = seal('p', 'secret').split(':');
    const flipped = Buffer.from(data, 'base64');
    flipped[0] ^= 1;
    expect(() => open('p', [v, iv, tag, flipped.toString('base64')].join(':'))).toThrow();
  });

  test('cannot be decrypted with a different key', () => {
    const boxed = seal('p', 'secret');
    process.env.SETTINGS_ENCRYPTION_KEY = 'c'.repeat(64);
    _resetKeyCache();
    expect(() => open('p', boxed)).toThrow();
  });

  test('still reads the older v1 format (master key, no purpose)', () => {
    const key = Buffer.from(original, 'hex');
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([c.update('legacy', 'utf8'), c.final()]);
    const v1 = ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), data.toString('base64')].join(':');
    expect(open('anything', v1)).toBe('legacy');
  });

  test('plain text is not mistaken for an encrypted value', () => {
    expect(isSealed('someone@gmail.com')).toBe(false);
    expect(isSealed(null)).toBe(false);
  });

  test('rejects a malformed SETTINGS_ENCRYPTION_KEY with instructions', () => {
    process.env.SETTINGS_ENCRYPTION_KEY = 'too-short';
    _resetKeyCache();
    expect(() => seal('p', 'x')).toThrow(/64 hex characters/);
  });
});

describe('maskEmail (what logs show)', () => {
  test.each([
    ['student01@student.uni.edu.my', 'st***@student.uni.edu.my'],
    ['ab@gmail.com', 'a***@gmail.com'],
    ['a@gmail.com', 'a***@gmail.com'],
    [null, '(none)'],
  ])('%s -> %s', (input, expected) => expect(maskEmail(input)).toBe(expected));
});
