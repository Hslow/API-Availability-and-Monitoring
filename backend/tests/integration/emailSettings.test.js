// Email settings from the dashboard: the Gmail account that SENDS alerts.
// A fixed key via the environment, so tests never create backend/.settings-key.
process.env.SETTINGS_ENCRYPTION_KEY = 'a'.repeat(64);
process.env.SMTP_HOST = 'smtp.gmail.com';
process.env.SMTP_PORT = '587';
process.env.SMTP_SECURE = 'false';   // explicit, so the real backend/.env can't leak in
process.env.SMTP_USER = '';
process.env.SMTP_PASSWORD = '';

// A tiny in-memory stand-in for the `settings` table.
const mockRows = new Map();
jest.mock('../../src/config/db', () => ({
  execute: jest.fn(async (sql, params = []) => {
    if (/^\s*CREATE TABLE/i.test(sql)) return [{}];
    if (/^\s*INSERT INTO settings/i.test(sql)) {
      mockRows.set(params[0], { setting_value: params[1], updated_at: new Date('2026-12-01T10:00:00Z') });
      return [{ affectedRows: 1 }];
    }
    if (/^\s*SELECT setting_value/i.test(sql)) return [mockRows.has(params[0]) ? [mockRows.get(params[0])] : []];
    if (/^\s*DELETE FROM settings/i.test(sql)) { mockRows.delete(params[0]); return [{ affectedRows: 1 }]; }
    return [[]];
  }),
}));
jest.mock('../../src/modules/healthcheck/scheduler', () => ({
  scheduleEndpoint: jest.fn(), rescheduleEndpoint: jest.fn(), unscheduleEndpoint: jest.fn(),
  initializeScheduler: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/modules/alerting/googleMailbox', () => ({
  ...jest.requireActual('../../src/modules/alerting/googleMailbox'),
  checkGoogleMailbox: jest.fn().mockResolvedValue({ google: true, provider: 'gmail' }),
}));
const mockVerify = jest.fn().mockResolvedValue(true);
const mockSendMail = jest.fn().mockResolvedValue({ messageId: 'x' });
jest.mock('nodemailer', () => ({
  createTransport: jest.fn(() => ({ verify: mockVerify, sendMail: mockSendMail, close: jest.fn() })),
}));

const request = require('supertest');
const nodemailer = require('nodemailer');
const db = require('../../src/config/db');
const { checkGoogleMailbox } = require('../../src/modules/alerting/googleMailbox');
const emailSettings = require('../../src/modules/settings/emailSettings.service');
const { open: openSealed, isSealed, _resetKeyCache } = require('../../src/modules/settings/secretBox');
const crypto = require('crypto');
const app = require('../../src/app');

const APP_PASSWORD = 'abcd efgh ijkl mnop';
const put = (body) => request(app).put('/api/settings/email').send(body);

beforeEach(async () => {
  jest.clearAllMocks();
  mockRows.clear();
  await emailSettings.init();
});

describe('GET /api/settings/email', () => {
  test('nothing set up: says so in plain words, points at Email settings', async () => {
    const res = await request(app).get('/api/settings/email');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({ configured: false, sender: null, source: null });
    expect(res.body.problem).toMatch(/No Gmail account is set up.*Email settings/);
  });
});

describe('PUT /api/settings/email', () => {
  test('rejects a bad address or a normal password before contacting Gmail', async () => {
    let res = await put({ gmail_address: 'not-an-email', app_password: APP_PASSWORD });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_SENDER');
    res = await put({ gmail_address: 'me@gmail.com', app_password: 'MyNormalPassword1!' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_APP_PASSWORD');
    expect(res.body.message).toMatch(/normal Gmail password will not work/);
    expect(mockVerify).not.toHaveBeenCalled();
  });

  test('rejects an account that is not a Google account', async () => {
    checkGoogleMailbox.mockResolvedValueOnce({ google: false, reason: 'x' });
    const res = await put({ gmail_address: 'me@outlook.com', app_password: APP_PASSWORD });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('SENDER_NOT_GOOGLE');
    expect(mockVerify).not.toHaveBeenCalled();
  });

  test('saves nothing when Gmail rejects the sign-in, and explains how to fix it', async () => {
    mockVerify.mockRejectedValueOnce(Object.assign(new Error('Invalid login: 535-5.7.8'), { code: 'EAUTH', responseCode: 535 }));
    const res = await put({ gmail_address: 'me@gmail.com', app_password: APP_PASSWORD });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('GMAIL_SIGN_IN_REJECTED');
    expect(res.body.message).toMatch(/Gmail rejected the sign-in for me@gmail\.com/);
    expect(mockRows.size).toBe(0);
  });

  test('Gmail unreachable is a 502, nothing saved', async () => {
    mockVerify.mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
    const res = await put({ gmail_address: 'me@gmail.com', app_password: APP_PASSWORD });
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('GMAIL_UNREACHABLE');
    expect(mockRows.size).toBe(0);
  });

  test('checks the sign-in with Gmail, then stores the App password ENCRYPTED and never returns it', async () => {
    const res = await put({ gmail_address: ' Me@GMAIL.com ', app_password: APP_PASSWORD });
    expect(res.status).toBe(200);
    expect(nodemailer.createTransport).toHaveBeenCalledWith(expect.objectContaining({
      host: 'smtp.gmail.com', port: 587, secure: false, auth: { user: 'Me@gmail.com', pass: 'abcdefghijklmnop' },
    }));
    expect(mockVerify).toHaveBeenCalledTimes(1);
    expect(res.body).toMatchObject({ configured: true, sender: 'Me@gmail.com', source: 'dashboard', verified: true, problem: null });

    // Never in any response...
    expect(JSON.stringify(res.body)).not.toMatch(/abcdefghijklmnop|abcd efgh/);
    const get = await request(app).get('/api/settings/email');
    expect(JSON.stringify(get.body)).not.toMatch(/abcdefghijklmnop/);

    // ...and in the database the address AND the password are both encrypted (one sealed value).
    const stored = mockRows.get('email.sender').setting_value;
    expect(isSealed(stored)).toBe(true);
    expect(stored).not.toMatch(/abcdefghijklmnop/);
    expect(stored.toLowerCase()).not.toContain('me@gmail.com');
    expect(JSON.parse(openSealed('settings.email.sender', stored))).toEqual({ user: 'Me@gmail.com', password: 'abcdefghijklmnop' });
  });

  test('the saved account is used for sending straight away (no restart)', async () => {
    await put({ gmail_address: 'sender@gmail.com', app_password: APP_PASSWORD });
    const res = await request(app).post('/api/endpoints/test-email').send({ alert_email: 'me@gmail.com' });
    expect(res.status).toBe(200);
    expect(res.body.from).toBe('sender@gmail.com');
    expect(mockSendMail.mock.calls[0][0].from).toEqual({ name: 'API Monitor', address: 'sender@gmail.com' });
    expect(nodemailer.createTransport).toHaveBeenLastCalledWith(expect.objectContaining({ auth: { user: 'sender@gmail.com', pass: 'abcdefghijklmnop' } }));
  });

  test('still loads after a restart (read back from the database)', async () => {
    await put({ gmail_address: 'sender@gmail.com', app_password: APP_PASSWORD });
    emailSettings._setForTests(null);       // simulate a fresh process
    await emailSettings.init();
    expect(emailSettings.effectiveSmtp()).toMatchObject({ user: 'sender@gmail.com', password: 'abcdefghijklmnop', source: 'dashboard' });
  });

  test('an older saved value (plain address + v1 password) is read and upgraded to fully encrypted', async () => {
    // Build a v1 value the way the previous version did: master key, no purpose.
    const key = Buffer.from(process.env.SETTINGS_ENCRYPTION_KEY, 'hex');
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([c.update('abcdefghijklmnop', 'utf8'), c.final()]);
    const v1 = ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), data.toString('base64')].join(':');
    mockRows.set('email.sender', { setting_value: JSON.stringify({ user: 'old@gmail.com', password: v1 }), updated_at: new Date() });

    await emailSettings.init();
    expect(emailSettings.effectiveSmtp()).toMatchObject({ user: 'old@gmail.com', password: 'abcdefghijklmnop' });
    const upgraded = mockRows.get('email.sender').setting_value;
    expect(isSealed(upgraded)).toBe(true);
    expect(upgraded).not.toContain('old@gmail.com');
  });

  test('with a different encryption key, the saved account is unreadable (and reported)', async () => {
    await put({ gmail_address: 'sender@gmail.com', app_password: APP_PASSWORD });
    const original = process.env.SETTINGS_ENCRYPTION_KEY;
    process.env.SETTINGS_ENCRYPTION_KEY = '1'.repeat(64);
    _resetKeyCache();
    try {
      await emailSettings.init();
      const res = await request(app).get('/api/settings/email');
      expect(res.body.configured).toBe(false);
      expect(res.body.sender).toBeNull();
    } finally {
      process.env.SETTINGS_ENCRYPTION_KEY = original;
      _resetKeyCache();
    }
  });

  test('a saved value that cannot be decrypted is reported, not crashed on', async () => {
    mockRows.set('email.sender', { setting_value: JSON.stringify({ user: 'x@gmail.com', password: 'v1:bad:bad:bad' }), updated_at: new Date() });
    await emailSettings.init();
    const res = await request(app).get('/api/settings/email');
    expect(res.body.configured).toBe(false);
    expect(res.body.problem).toMatch(/could not be read.*Enter it again/);
  });
});

describe('DELETE /api/settings/email', () => {
  test('forgets the saved account', async () => {
    await put({ gmail_address: 'sender@gmail.com', app_password: APP_PASSWORD });
    const res = await request(app).delete('/api/settings/email');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ configured: false, sender: null, source: null });
    expect(mockRows.size).toBe(0);
    expect(db.execute).toHaveBeenCalledWith(expect.stringMatching(/DELETE FROM settings/), ['email.sender']);
  });
});
