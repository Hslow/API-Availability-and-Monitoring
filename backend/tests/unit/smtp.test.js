// Alert email is sent over SMTP through Gmail only.
delete process.env.SMTP_HOST;          // empty -> defaults to smtp.gmail.com
delete process.env.SMTP_PORT;          // empty -> 587 (465 is often blocked)
delete process.env.SMTP_SECURE;        // empty -> follows the port
process.env.SMTP_USER = 'monitor.bot@gmail.com';
process.env.SMTP_PASSWORD = 'abcd efgh ijkl mnop';
process.env.ALERT_FROM_EMAIL = '';
process.env.ALERT_FROM_NAME = 'Uptime Bot';

const mockSendMail = jest.fn().mockResolvedValue({ messageId: 'x' });
jest.mock('nodemailer', () => ({ createTransport: jest.fn(() => ({ sendMail: mockSendMail })) }));
jest.mock('../../src/modules/alerting/googleMailbox', () => ({
  ...jest.requireActual('../../src/modules/alerting/googleMailbox'),
  checkGoogleMailbox: jest.fn().mockResolvedValue({ google: true, provider: 'gmail' }),
}));
// No database in unit tests: the email log is checked through this mock.
jest.mock('../../src/modules/alerting/emailLog.service', () => ({ record: jest.fn().mockResolvedValue(undefined) }));

const nodemailer = require('nodemailer');
const emailLog = require('../../src/modules/alerting/emailLog.service');
const env = require('../../src/config/env');
const { checkGoogleMailbox, NotGoogleRecipientError } = require('../../src/modules/alerting/googleMailbox');
const { smtpStatus, describeSmtpError, SmtpNotConfiguredError } = require('../../src/modules/alerting/smtp');
const { sendAlertEmail, sendRecoveryEmail, sendTestEmail } = require('../../src/modules/alerting/mailer');

describe('SMTP configuration (Gmail only)', () => {
  const original = { ...env.smtp };
  afterEach(() => Object.assign(env.smtp, original));

  test('defaults to Gmail on 587 with STARTTLS (465 is blocked on many networks) and strips App-password spaces', () => {
    expect(env.smtp).toMatchObject({ host: 'smtp.gmail.com', port: 587, secure: false, user: 'monitor.bot@gmail.com', password: 'abcdefghijklmnop' });
    expect(smtpStatus()).toEqual({ configured: true, problem: null });
  });

  test("Gmail's other port (465 with TLS) is accepted", () => {
    Object.assign(env.smtp, { port: 465, secure: true });
    expect(smtpStatus().configured).toBe(true);
  });

  test.each([
    [{ host: 'smtp.office365.com' }, /can only be sent through Gmail/],
    [{ host: 'smtp.mail.yahoo.com' }, /can only be sent through Gmail/],
    [{ host: 'smtp.gmail.com.evil.test' }, /can only be sent through Gmail/],
    [{ port: 25 }, /not a Gmail port/],
    [{ port: 587, secure: true }, /SMTP_SECURE in backend\/\.env does not match the port/],
    [{ user: '' }, /No Gmail account is set up to send alerts/],
    [{ user: 'monitor.bot' }, /full Gmail address/],
    [{ password: '' }, /no App password for/],
    [{ password: 'MyNormalPassword1!' }, /Google App password/],
    [{ fromEmail: 'not-an-email' }, /ALERT_FROM_EMAIL/],
  ])('refuses %o', (over, problem) => {
    Object.assign(env.smtp, over);
    const s = smtpStatus();
    expect(s.configured).toBe(false);
    expect(s.problem).toMatch(problem);
  });
});

describe('mailer (Gmail SMTP)', () => {
  beforeEach(() => mockSendMail.mockClear());

  test('connects to smtp.gmail.com and sends as SMTP_USER', async () => {
    await sendTestEmail({ to: 'me@gmail.com', endpointUrl: 'https://api.example.com/' });
    expect(nodemailer.createTransport).toHaveBeenCalledWith({
      host: 'smtp.gmail.com', port: 587, secure: false,
      auth: { user: 'monitor.bot@gmail.com', pass: 'abcdefghijklmnop' },
    });
    const msg = mockSendMail.mock.calls[0][0];
    expect(msg.to).toBe('me@gmail.com');
    expect(msg.from).toEqual({ name: 'Uptime Bot', address: 'monitor.bot@gmail.com' });
  });

  test('alert emails go to exactly the recipient given', async () => {
    await sendAlertEmail({ to: 'oncall@gmail.com', endpointUrl: 'https://x.test/', failureReason: 'Timeout', timestamp: new Date(), consecutiveFailures: 3 });
    expect(mockSendMail.mock.calls[0][0].to).toBe('oncall@gmail.com');
    expect(mockSendMail.mock.calls[0][0].subject).toMatch(/x\.test.*is failing/);
  });

  test('recovery emails say the endpoint is back up, with how long it was down, and are logged as recovery', async () => {
    emailLog.record.mockClear();
    await sendRecoveryEmail({
      to: 'oncall@gmail.com', endpointId: 7, endpointUrl: 'https://x.test/',
      timestamp: new Date('2026-01-01T01:15:00Z'), downSince: new Date('2026-01-01T00:00:00Z'),
    });
    const msg = mockSendMail.mock.calls[0][0];
    expect(msg.to).toBe('oncall@gmail.com');
    expect(msg.subject).toBe('[API Monitor] Recovered: https://x.test/ is back up');
    expect(msg.text).toMatch(/Status: UP/);
    expect(msg.text).toMatch(/Down for: about 1 h 15 min/);
    expect(emailLog.record).toHaveBeenCalledWith(expect.objectContaining({ kind: 'recovery', endpointId: 7, status: 'sent' }));
  });

  test('refuses to send through a non-Gmail server, without connecting', async () => {
    const saved = env.smtp.host;
    env.smtp.host = 'smtp.office365.com';
    try {
      await expect(sendTestEmail({ to: 'me@gmail.com' })).rejects.toBeInstanceOf(SmtpNotConfiguredError);
      expect(mockSendMail).not.toHaveBeenCalled();
    } finally { env.smtp.host = saved; }
  });

  test('still refuses a recipient that is not a Google mailbox', async () => {
    checkGoogleMailbox.mockResolvedValueOnce({ google: false, reason: '"company.com" is not a Google mailbox.' });
    await expect(sendTestEmail({ to: 'boss@company.com' })).rejects.toBeInstanceOf(NotGoogleRecipientError);
    expect(mockSendMail).not.toHaveBeenCalled();
  });
});

describe('email log (encrypted record of every send)', () => {
  beforeEach(() => { mockSendMail.mockClear(); emailLog.record.mockClear(); });

  test('a sent alert is recorded with recipient, sender, subject and endpoint', async () => {
    await sendAlertEmail({ to: 'oncall@school.edu.my', endpointId: 7, endpointUrl: 'https://x.test/', failureReason: 'Timeout', timestamp: new Date(), consecutiveFailures: 3 });
    expect(emailLog.record).toHaveBeenCalledWith({
      kind: 'alert', endpointId: 7, status: 'sent', recipient: 'oncall@school.edu.my',
      sender: 'monitor.bot@gmail.com', subject: '[API Monitor] Alert: https://x.test/ is failing',
    });
  });

  test('a failed send is recorded with the reason, and the error still reaches the caller', async () => {
    mockSendMail.mockRejectedValueOnce(Object.assign(new Error('Invalid login'), { code: 'EAUTH', responseCode: 535 }));
    await expect(sendTestEmail({ to: 'me@gmail.com' })).rejects.toThrow('Invalid login');
    const entry = emailLog.record.mock.calls[0][0];
    expect(entry).toMatchObject({ kind: 'test', status: 'failed', recipient: 'me@gmail.com' });
    expect(entry.error).toMatch(/Gmail rejected the sign-in/);
  });

  test('a recipient refused by the Google-only rule is recorded as failed', async () => {
    checkGoogleMailbox.mockResolvedValueOnce({ google: false, reason: '"company.com" is not a Google mailbox.' });
    await expect(sendTestEmail({ to: 'boss@company.com' })).rejects.toBeInstanceOf(NotGoogleRecipientError);
    expect(emailLog.record.mock.calls[0][0]).toMatchObject({ status: 'failed', error: '"company.com" is not a Google mailbox.' });
  });
});

describe('describeSmtpError (Gmail wording)', () => {
  test.each([
    [{ code: 'EAUTH', responseCode: 535 }, /Gmail rejected the sign-in for monitor\.bot@gmail\.com.*App password/],
    [{ code: 'ESOCKET', message: 'wrong version number' }, /encryption setting does not match the port/],
    [{ code: 'ETIMEDOUT' }, /Could not connect to Gmail \(smtp\.gmail\.com:587\)/],
    [{ responseCode: 550, response: '550 5.4.5 Daily user sending limit exceeded' }, /daily sending limit/],
    [{ responseCode: 553, response: '553 sender address not owned by user' }, /Gmail would not send as/],
    [{ code: 'EENVELOPE', responseCode: 550, response: '550 recipient rejected' }, /Gmail refused to deliver/],
  ])('%o', (err, expected) => {
    expect(describeSmtpError(Object.assign(new Error(err.message || 'x'), err))).toMatch(expected);
  });
});
