// Email settings (the Gmail account that SENDS alerts), managed from the dashboard.
//   GET    /api/settings/email  -> status only: which account, where it came from, any problem.
//                                  The App password is NEVER returned.
//   PUT    /api/settings/email  -> { gmail_address, app_password }: signs in to Gmail first and
//                                  only saves (encrypted) if Gmail accepts the login.
//   DELETE /api/settings/email  -> forget the saved account (falls back to backend/.env).
const emailSettings = require('./emailSettings.service');
const emailLog = require('../alerting/emailLog.service');
const { smtpStatus, describeSmtpError, isGmail } = require('../alerting/smtp');
const { verifyLogin } = require('../alerting/mailer');
const { checkGoogleMailbox, MailboxCheckUnavailableError } = require('../alerting/googleMailbox');
const { validateEmail, normalizeEmail } = require('../endpoints/endpoint.validation');
const logger = require('../../utils/logger');
const { maskEmail } = require('../../utils/maskEmail');

function statusBody() {
  const cfg = emailSettings.effectiveSmtp();
  const { configured, problem } = smtpStatus(cfg);
  return {
    configured,
    sender: cfg.user || null,
    source: cfg.source,            // 'dashboard' | 'env' | null
    updated_at: cfg.updatedAt || null,
    problem,
  };
}

function bad(res, status, code, message) {
  return res.status(status).json({ error: true, code, message, details: [message] });
}

async function getEmail(req, res) {
  res.set('Cache-Control', 'no-store');
  res.json(statusBody());
}

async function putEmail(req, res) {
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const raw = typeof body.gmail_address === 'string' ? body.gmail_address.trim() : '';
  // Google shows App passwords in groups ("abcd efgh ijkl mnop"); the spaces aren't part of it.
  const appPassword = typeof body.app_password === 'string' ? body.app_password.replace(/\s+/g, '') : '';

  if (!validateEmail(raw)) {
    return bad(res, 400, 'INVALID_SENDER', 'Enter the full Gmail address that should send the alerts, like name@gmail.com.');
  }
  if (!/^[a-z]{16}$/i.test(appPassword)) {
    return bad(res, 400, 'INVALID_APP_PASSWORD',
      'That is not a Google App password. An App password is 16 letters (Google shows it as 4 groups of 4). Your normal Gmail password will not work.');
  }
  const user = normalizeEmail(raw);

  // Gmail's SMTP server only signs in Google accounts (Gmail or Google Workspace).
  try {
    const mailbox = await checkGoogleMailbox(user);
    if (!mailbox.google) {
      return bad(res, 400, 'SENDER_NOT_GOOGLE', `${user} is not a Google account, so it can't send through Gmail. Use a @gmail.com address or a Google Workspace (school/company) account.`);
    }
  } catch (err) {
    if (err instanceof MailboxCheckUnavailableError) return bad(res, 503, 'CHECK_UNAVAILABLE', err.message);
    throw err;
  }

  const cfg = { ...emailSettings.effectiveSmtp(), user, password: appPassword, source: 'dashboard' };
  if (!isGmail(cfg.host)) {
    return bad(res, 409, 'SERVER_NOT_GMAIL', smtpStatus(cfg).problem);
  }

  try {
    await verifyLogin(cfg);
  } catch (err) {
    logger.warn(`Email settings: Gmail sign-in check for ${maskEmail(user)} failed (${err.code || err.message})`);
    const auth = err.code === 'EAUTH' || err.responseCode === 535 || err.responseCode === 534;
    return bad(res, auth ? 400 : 502, auth ? 'GMAIL_SIGN_IN_REJECTED' : 'GMAIL_UNREACHABLE', describeSmtpError(err, cfg));
  }

  await emailSettings.save(user, appPassword);
  res.json({ ...statusBody(), verified: true });
}

async function deleteEmail(req, res) {
  await emailSettings.clear();
  res.json(statusBody());
}

// GET /api/settings/email/log - recent emails (decrypted for the dashboard), newest first.
async function getEmailLog(req, res) {
  res.set('Cache-Control', 'no-store');
  res.json(await emailLog.list({ limit: req.query.limit, offset: req.query.offset, endpoint_id: req.query.endpoint_id }));
}

module.exports = { getEmail, putEmail, deleteEmail, getEmailLog };
