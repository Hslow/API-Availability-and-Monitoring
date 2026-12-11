const nodemailer = require('nodemailer');
const { smtpStatus, fromAddress, SmtpNotConfiguredError } = require('./smtp');
const { checkGoogleMailbox, NotGoogleRecipientError } = require('./googleMailbox');
const { effectiveSmtp } = require('../settings/emailSettings.service');
const emailLog = require('./emailLog.service');
const { describeSmtpError } = require('./smtp');
const { formatLocalTime } = require('../../utils/time');

// Alerts are sent over SMTP through Gmail only (checked in smtp.js before sending). The sending
// account can change at runtime (Email settings in the dashboard), so the transporter is
// rebuilt whenever the account in effect changes - no backend restart needed.
let transporter = null;
let transporterFor = null;

function buildTransport(cfg) {
  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.password },
  });
}

function getTransporter(cfg = effectiveSmtp()) {
  const identity = [cfg.host, cfg.port, cfg.secure, cfg.user, cfg.password].join('\u0000');
  if (!transporter || transporterFor !== identity) {
    transporter = buildTransport(cfg);
    transporterFor = identity;
  }
  return transporter;
}

/**
 * Signs in to Gmail with the given account WITHOUT sending anything - used by Email settings
 * to check an App password before saving it. Rejects with Nodemailer's error on failure.
 */
async function verifyLogin(cfg, timeoutMs = 15_000) {
  const t = buildTransport(cfg);
  let timer;
  try {
    await Promise.race([
      t.verify(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('Timed out talking to Gmail'), { code: 'ETIMEDOUT' })), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (typeof t.close === 'function') t.close();
  }
}

async function deliver(cfg, message) {
  const status = smtpStatus(cfg);
  if (!status.configured) throw new SmtpNotConfiguredError(status.problem);
  // Recipient rule (separate from which account sends): alerts only go to Google-hosted
  // mailboxes. Checked again at send time, since a domain can move away from Google later.
  const mailbox = await checkGoogleMailbox(message.to);
  if (!mailbox.google) throw new NotGoogleRecipientError(mailbox.reason);
  await getTransporter(cfg).sendMail({ from: { name: cfg.fromName, address: fromAddress(cfg) }, ...message });
}

/** Sends one email and records the attempt (encrypted) in the email log, sent or failed. */
async function send(message, meta) {
  const cfg = effectiveSmtp();
  const entry = { kind: meta.kind, endpointId: meta.endpointId ?? null, recipient: message.to, sender: cfg.user || null, subject: message.subject };
  try {
    await deliver(cfg, message);
  } catch (err) {
    await emailLog.record({ ...entry, status: 'failed', error: err && err.isConfigProblem ? err.message : describeSmtpError(err, cfg) });
    throw err;
  }
  await emailLog.record({ ...entry, status: 'sent' });
}

// FR14: email notification containing endpoint name, failure reason, and timestamp
async function sendAlertEmail({ to, endpointId, endpointUrl, failureReason, timestamp, consecutiveFailures }) {
  const text = [
    `Endpoint: ${endpointUrl}`,
    `Failure reason: ${failureReason}`,
    `Consecutive failures: ${consecutiveFailures}`,
    `Detected at: ${formatLocalTime(timestamp)}`,
    '',
    'This is an automated alert from your API monitoring system.',
  ].join('\n');
  await send({ to, subject: `[API Monitor] Alert: ${endpointUrl} is failing`, text }, { kind: 'alert', endpointId });
}

// Recovery notice: sent once when an endpoint that triggered an alert starts passing checks
// again, so the recipient knows the outage is over without having to open the dashboard.
async function sendRecoveryEmail({ to, endpointId, endpointUrl, timestamp, downSince }) {
  const lines = [`Endpoint: ${endpointUrl}`, `Status: UP (recovered)`, `Recovered at: ${formatLocalTime(timestamp)}`];
  const since = downSince ? new Date(downSince) : null;
  if (since && !Number.isNaN(since.getTime())) {
    lines.push(`Alerted at: ${formatLocalTime(since)}`);
    const mins = Math.max(0, Math.round((new Date(timestamp).getTime() - since.getTime()) / 60000));
    lines.push(`Down for: about ${mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h ${mins % 60} min`} (since the alert was sent)`);
  }
  lines.push('', 'This is an automated recovery notice from your API monitoring system.');
  await send({ to, subject: `[API Monitor] Recovered: ${endpointUrl} is back up`, text: lines.join('\n') }, { kind: 'recovery', endpointId });
}

// "Send test email" in the dashboard: proves the sending account works and that mail reaches
// the exact address entered for an endpoint, without waiting for a real outage.
async function sendTestEmail({ to, endpointUrl }) {
  const text = [
    'This is a test message from your API monitoring system.',
    '',
    endpointUrl
      ? `Alerts for ${endpointUrl} will be sent to this address (${to}).`
      : `Alerts will be sent to this address (${to}).`,
    'You will be emailed when the endpoint fails several checks in a row, and again when it recovers.',
  ].join('\n');
  await send({ to, subject: '[API Monitor] Test email', text }, { kind: 'test' });
}

module.exports = { sendAlertEmail, sendRecoveryEmail, sendTestEmail, getTransporter, verifyLogin };
