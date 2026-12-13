// SMTP settings
const { effectiveSmtp, getLoadProblem } = require('../settings/emailSettings.service');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// placeholder values
const PLACEHOLDER_HOST = /(^|\.)example\.(com|org|net)$/i;
const PLACEHOLDER_VALUES = new Set(['your_smtp_user', 'your_smtp_password', 'youraddress@gmail.com', 'change_me']);

const isGmail = (host) => /(^|\.)(gmail|googlemail)\.com$/i.test(host || '');
const GMAIL_PORTS = new Set([465, 587]);
const APP_PASSWORD_HELP = 'Google Account > Security > 2-Step Verification (turn on) > App passwords';
const OPEN_SETTINGS = 'Open Email settings at the top of the dashboard to set it up.';

// sender address
function fromAddress(cfg = effectiveSmtp()) {
  return cfg.source === 'dashboard' ? cfg.user : cfg.fromEmail || cfg.user;
}

// SMTP status
function smtpStatus(cfg = effectiveSmtp()) {
  const { host, port, secure, user, password } = cfg;
  // server settings
  if (!isGmail(host) || PLACEHOLDER_HOST.test(host)) {
    return { configured: false, problem: `Alert email can only be sent through Gmail, but SMTP_HOST in backend/.env is "${host}". Set it to smtp.gmail.com (or leave it empty).` };
  }
  if (!GMAIL_PORTS.has(port)) {
    return { configured: false, problem: `SMTP_PORT ${port} in backend/.env is not a Gmail port. Use 587 (or 465), or leave it empty.` };
  }
  if (secure !== (port === 465)) {
    return { configured: false, problem: 'SMTP_SECURE in backend/.env does not match the port: Gmail needs true on 465 and false on 587. Leaving it empty picks the right one.' };
  }
  // sending account
  const loadProblem = getLoadProblem();
  if (loadProblem && cfg.source !== 'dashboard') return { configured: false, problem: loadProblem };
  if (!user || PLACEHOLDER_VALUES.has(user)) {
    return { configured: false, problem: `No Gmail account is set up to send alerts yet. ${OPEN_SETTINGS}` };
  }
  if (!EMAIL_PATTERN.test(user)) {
    return { configured: false, problem: `SMTP_USER in backend/.env ("${user}") is not a full Gmail address. ${OPEN_SETTINGS}` };
  }
  if (!password || PLACEHOLDER_VALUES.has(password)) {
    return { configured: false, problem: `There is no App password for ${user}. ${OPEN_SETTINGS}` };
  }
  if (!/^[a-z]{16}$/i.test(password)) {
    return {
      configured: false,
      problem: `SMTP_PASSWORD in backend/.env is not a Google App password (16 letters); Gmail refuses normal passwords. ${OPEN_SETTINGS}`,
    };
  }
  const from = fromAddress(cfg);
  if (!EMAIL_PATTERN.test(from)) {
    return { configured: false, problem: `ALERT_FROM_EMAIL in backend/.env ("${from}") is not a valid email address. Leave it empty to send as ${user}.` };
  }
  return { configured: true, problem: null };
}

// SMTP error messages
function describeSmtpError(err, cfg = effectiveSmtp()) {
  const { host, port, user } = cfg;
  const code = err && err.code;
  const responseCode = err && err.responseCode;
  const text = (err && (err.response || err.message)) || '';
  if (code === 'EAUTH' || responseCode === 535 || responseCode === 534) {
    return `Gmail rejected the sign-in for ${user}. The App password may be wrong, revoked, or made for a different Google account. ` +
      `Create a new one (${APP_PASSWORD_HELP}) and enter it in Email settings.`;
  }
  // TLS mode mismatch
  if (/wrong version number|ssl3_get_record|greeting never received|unexpected socket close/i.test(text)) {
    return `Connected to Gmail (${host}:${port}) but the encryption setting does not match the port. In backend/.env leave SMTP_SECURE empty, or use 465 with true / 587 with false.`;
  }
  if (code === 'EDNS' || code === 'ENOTFOUND') {
    return `Gmail's mail server "${host}" could not be found. Check the internet connection.`;
  }
  if (['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'ECONNREFUSED'].includes(code)) {
    return `Could not connect to Gmail (${host}:${port}). Check the internet connection, and that a firewall or antivirus is not blocking port ${port}.` +
      (port === 465 ? ' Many networks block 465: set SMTP_PORT=587 (and leave SMTP_SECURE empty) in backend/.env.' : '');
  }
  if (/5\.4\.5|daily.*limit|quota/i.test(text)) {
    return "This Gmail account has reached Gmail's daily sending limit. Try again tomorrow.";
  }
  if (responseCode === 553 || responseCode === 554 || /sender address|not owned by user|send as/i.test(text)) {
    return `Gmail would not send as ${fromAddress(cfg)}. Gmail only sends from the signed-in account, so leave ALERT_FROM_EMAIL in backend/.env empty. Gmail said: ${text}`;
  }
  if (code === 'EENVELOPE' || responseCode === 550) {
    return `Gmail refused to deliver to that address: ${text}`;
  }
  return `Gmail could not send the email: ${text || 'unknown error'}`;
}

class SmtpNotConfiguredError extends Error {}
SmtpNotConfiguredError.prototype.isConfigProblem = true;

module.exports = { smtpStatus, describeSmtpError, fromAddress, isGmail, SmtpNotConfiguredError, APP_PASSWORD_HELP };
