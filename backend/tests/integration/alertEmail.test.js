// Alert email entered in the dashboard: stored on the endpoint, and "Send test email".
// Alert email is sent through Gmail's SMTP server only.
process.env.SMTP_HOST = 'smtp.gmail.com';
process.env.SMTP_PORT = '587';
process.env.SMTP_SECURE = 'false';   // explicit, so the real backend/.env can't leak in
process.env.SMTP_USER = 'monitor.bot@gmail.com';
process.env.SMTP_PASSWORD = 'abcd efgh ijkl mnop';
jest.mock('../../src/config/db', () => ({ execute: jest.fn() }));
jest.mock('../../src/modules/healthcheck/scheduler', () => ({
  scheduleEndpoint: jest.fn(),
  rescheduleEndpoint: jest.fn(),
  unscheduleEndpoint: jest.fn(),
  initializeScheduler: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/modules/healthcheck/ssrfGuard', () => {
  class SsrfValidationError extends Error {}
  return { assertSafeTarget: jest.fn().mockResolvedValue(undefined), SsrfValidationError };
});
jest.mock('../../src/modules/alerting/googleMailbox', () => ({
  ...jest.requireActual('../../src/modules/alerting/googleMailbox'),
  checkGoogleMailbox: jest.fn().mockResolvedValue({ google: true, provider: 'gmail' }),
}));
jest.mock('../../src/modules/alerting/mailer', () => ({
  sendAlertEmail: jest.fn().mockResolvedValue(undefined),
  sendTestEmail: jest.fn().mockResolvedValue(undefined),
}));

const request = require('supertest');
const db = require('../../src/config/db');
const scheduler = require('../../src/modules/healthcheck/scheduler');
const { sendTestEmail } = require('../../src/modules/alerting/mailer');
const env = require('../../src/config/env');
const { checkGoogleMailbox, MailboxCheckUnavailableError } = require('../../src/modules/alerting/googleMailbox');
const app = require('../../src/app');
const { open: openSealed, isSealed } = require('../../src/modules/settings/secretBox');
const ALERT_PURPOSE = 'endpoints.alert_email';

const row = (over = {}) => ({
  endpoint_id: 5, url: 'https://api.example.com/', http_method: 'GET', check_interval: 60,
  custom_headers: null, enabled: 1, alert_threshold: 3, alert_email: null, ...over,
});

beforeEach(() => jest.clearAllMocks());

describe('alert_email on endpoints', () => {
  test('POST stores the entered address in the INSERT and schedules with it', async () => {
    db.execute
      .mockResolvedValueOnce([[{ count: 0 }]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([{ insertId: 5 }])
      .mockResolvedValueOnce([[row({ alert_email: 'ops@company.test' })]]);
    const res = await request(app).post('/api/endpoints')
      .send({ url: 'https://api.example.com/', http_method: 'GET', check_interval: 60, alert_email: 'ops@company.test' });
    expect(res.status).toBe(201);
    const insert = db.execute.mock.calls.find(c => c[0].includes('INSERT INTO endpoints'));
    // Stored ENCRYPTED: the plain address never reaches the database...
    expect(JSON.stringify(insert[1])).not.toContain('ops@company.test');
    const sealed = insert[1][6];
    expect(isSealed(sealed)).toBe(true);
    // ...but decrypts back to exactly what was entered.
    expect(openSealed(ALERT_PURPOSE, sealed)).toBe('ops@company.test');
    expect(scheduler.scheduleEndpoint.mock.calls[0][0].alert_email).toBe('ops@company.test');
  });

  test('PUT changes the address and re-arms the scheduler with the new row', async () => {
    db.execute
      .mockResolvedValueOnce([[row({ alert_email: 'old@company.test' })]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[row({ alert_email: 'new@company.test' })]]);
    const res = await request(app).put('/api/endpoints/5').send({ alert_email: 'new@company.test' });
    expect(res.status).toBe(200);
    const update = db.execute.mock.calls.find(c => c[0].startsWith('UPDATE endpoints'));
    expect(update[0]).toContain('alert_email = ?');
    expect(update[1][1]).toBe('5');
    expect(update[1][0]).not.toContain('new@company.test');
    expect(openSealed(ALERT_PURPOSE, update[1][0])).toBe('new@company.test');
    expect(scheduler.rescheduleEndpoint.mock.calls[0][0].alert_email).toBe('new@company.test');
  });

  test('PUT with null clears the address', async () => {
    db.execute
      .mockResolvedValueOnce([[row({ alert_email: 'old@company.test' })]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[row()]]);
    await request(app).put('/api/endpoints/5').send({ alert_email: null });
    const update = db.execute.mock.calls.find(c => c[0].startsWith('UPDATE endpoints'));
    expect(update[1]).toEqual([null, '5']);
  });

  test('an invalid address is rejected', async () => {
    const res = await request(app).post('/api/endpoints')
      .send({ url: 'https://api.example.com/', http_method: 'GET', check_interval: 60, alert_email: 'not-an-email' });
    expect(res.status).toBe(400);
    expect(res.body.details).toContain('alert_email must be a valid email address');
  });
});

describe('alerts go to Google mailboxes only (Gmail or Google Workspace)', () => {
  const notGoogle = { google: false, reason: '"company.com" is not a Google (Gmail / Google Workspace) mailbox. Its email is handled by company-com.mail.protection.outlook.com.' };

  test('accepts a non-gmail.com domain that is hosted by Google (e.g. .edu.my)', async () => {
    checkGoogleMailbox.mockResolvedValueOnce({ google: true, provider: 'workspace' });
    db.execute
      .mockResolvedValueOnce([[{ count: 0 }]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([{ insertId: 6 }])
      .mockResolvedValueOnce([[row({ endpoint_id: 6, alert_email: 'student01@student.uni.edu.my' })]]);
    const res = await request(app).post('/api/endpoints')
      .send({ url: 'https://api.example.com/', http_method: 'GET', check_interval: 60, alert_email: 'student01@Student.UNI.edu.my' });
    expect(res.status).toBe(201);
    // domain lower-cased, local part kept as typed
    expect(checkGoogleMailbox).toHaveBeenCalledWith('student01@student.uni.edu.my');
  });

  test('POST refuses a mailbox on another provider and stores nothing', async () => {
    checkGoogleMailbox.mockResolvedValueOnce(notGoogle);
    db.execute.mockResolvedValueOnce([[{ count: 0 }]]).mockResolvedValueOnce([[]]);
    const res = await request(app).post('/api/endpoints')
      .send({ url: 'https://api.example.com/', http_method: 'GET', check_interval: 60, alert_email: 'boss@company.com' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('ALERT_EMAIL_NOT_GOOGLE');
    expect(res.body.message).toMatch(/outlook\.com/);
    expect(res.body.message).toMatch(/only be sent to Gmail or Google Workspace/);
    expect(db.execute.mock.calls.some(c => c[0].includes('INSERT'))).toBe(false);
  });

  test('PUT refuses a mailbox on another provider and updates nothing', async () => {
    checkGoogleMailbox.mockResolvedValueOnce(notGoogle);
    db.execute.mockResolvedValueOnce([[row()]]);
    const res = await request(app).put('/api/endpoints/5').send({ alert_email: 'boss@company.com' });
    expect(res.status).toBe(400);
    expect(db.execute.mock.calls.some(c => c[0].startsWith('UPDATE'))).toBe(false);
  });

  test('test-email refuses a non-Google mailbox without sending', async () => {
    checkGoogleMailbox.mockResolvedValueOnce(notGoogle);
    const res = await request(app).post('/api/endpoints/test-email').send({ alert_email: 'boss@company.com' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('ALERT_EMAIL_NOT_GOOGLE');
    expect(sendTestEmail).not.toHaveBeenCalled();
  });

  test('a temporary DNS problem is a 503 "try again", not a rejection', async () => {
    checkGoogleMailbox.mockRejectedValueOnce(new MailboxCheckUnavailableError('Could not check whether "x.test" uses Google right now (ESERVFAIL). Try again in a moment.'));
    const res = await request(app).post('/api/endpoints/test-email').send({ alert_email: 'a@x.test' });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('ALERT_EMAIL_CHECK_UNAVAILABLE');
  });

  test('clearing the address (null) needs no Google check', async () => {
    db.execute
      .mockResolvedValueOnce([[row({ alert_email: 'old@gmail.com' })]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[row()]]);
    const res = await request(app).put('/api/endpoints/5').send({ alert_email: null });
    expect(res.status).toBe(200);
    expect(checkGoogleMailbox).not.toHaveBeenCalled();
  });
});

describe('POST /api/endpoints/test-email', () => {
  test('sends to exactly the address entered (trimmed)', async () => {
    const res = await request(app).post('/api/endpoints/test-email')
      .send({ alert_email: '  me@company.test ', url: 'https://api.example.com/x' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ sent: true, to: 'me@company.test', from: 'monitor.bot@gmail.com' });
    expect(sendTestEmail).toHaveBeenCalledWith({ to: 'me@company.test', endpointUrl: 'https://api.example.com/x' });
  });

  test('rejects an invalid address without sending', async () => {
    const res = await request(app).post('/api/endpoints/test-email').send({ alert_email: 'nope' });
    expect(res.status).toBe(400);
    expect(sendTestEmail).not.toHaveBeenCalled();
  });

  test('explains a sign-in rejection as 502 with what to fix', async () => {
    sendTestEmail.mockRejectedValueOnce(Object.assign(new Error('Invalid login: 535 5.7.3 Authentication unsuccessful'), { code: 'EAUTH', responseCode: 535 }));
    const res = await request(app).post('/api/endpoints/test-email').send({ alert_email: 'me@company.test' });
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('SMTP_FAILED');
    expect(res.body.message).toMatch(/Gmail rejected the sign-in for monitor\.bot@gmail\.com/);
  });

  test('says clearly when SMTP is not configured, without trying to send', async () => {
    const original = { ...env.smtp };
    try {
      env.smtp.host = 'smtp.office365.com';  // any non-Gmail server is refused
      let res = await request(app).post('/api/endpoints/test-email').send({ alert_email: 'me@company.test' });
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('SMTP_NOT_CONFIGURED');
      expect(res.body.message).toMatch(/can only be sent through Gmail/);

      env.smtp.host = 'smtp.gmail.com';
      env.smtp.password = '';
      res = await request(app).post('/api/endpoints/test-email').send({ alert_email: 'me@company.test' });
      expect(res.status).toBe(503);
      expect(res.body.message).toMatch(/no App password for/);
      expect(sendTestEmail).not.toHaveBeenCalled();
    } finally { Object.assign(env.smtp, original); }
  });
});

describe('alert emails are encrypted at rest', () => {
  test('reading endpoints decrypts the stored value back to the plain address', async () => {
    const { seal } = require('../../src/modules/settings/secretBox');
    db.execute.mockResolvedValueOnce([[row({ alert_email: seal(ALERT_PURPOSE, 'ops@company.test') })]]);
    const res = await request(app).get('/api/endpoints/5');
    expect(res.status).toBe(200);
    expect(res.body.alert_email).toBe('ops@company.test');
  });

  test('a value encrypted for another purpose (copied in from elsewhere) is not accepted', async () => {
    const { seal } = require('../../src/modules/settings/secretBox');
    db.execute.mockResolvedValueOnce([[row({ alert_email: seal('settings.email.sender', 'attacker@evil.test') })]]);
    const res = await request(app).get('/api/endpoints/5');
    expect(res.body.alert_email).toBeNull();
  });

  test('startup migration widens the column and encrypts plain-text addresses only', async () => {
    const { encryptExistingAlertEmails } = require('../../src/modules/settings/alertEmailCrypto');
    const { seal } = require('../../src/modules/settings/secretBox');
    const already = seal(ALERT_PURPOSE, 'done@gmail.com');
    db.execute
      .mockResolvedValueOnce([[{ len: 255 }]])                                       // information_schema
      .mockResolvedValueOnce([{}])                                                   // ALTER TABLE
      .mockResolvedValueOnce([[{ endpoint_id: 1, alert_email: 'plain@gmail.com' }, { endpoint_id: 2, alert_email: already }]])
      .mockResolvedValue([{ affectedRows: 1 }]);
    const migrated = await encryptExistingAlertEmails(db);
    expect(migrated).toBe(1);
    expect(db.execute.mock.calls[1][0]).toMatch(/ALTER TABLE endpoints MODIFY alert_email VARCHAR\(1024\)/);
    const update = db.execute.mock.calls.find(c => c[0].startsWith('UPDATE endpoints SET alert_email'));
    expect(update[1][1]).toBe(1);
    expect(openSealed(ALERT_PURPOSE, update[1][0])).toBe('plain@gmail.com');
    expect(db.execute.mock.calls.filter(c => c[0].startsWith('UPDATE')).length).toBe(1);   // #2 untouched
  });
});
