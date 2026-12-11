// Alert emails may only be sent to mailboxes hosted by Google: consumer Gmail
// (@gmail.com / @googlemail.com) or Google Workspace on any other domain - e.g. a university's
// "@student.example.edu.my" that runs on Google. Workspace is detected the standard way: the
// domain's MX records (the servers that receive its mail) belong to Google.
const dns = require('dns');

const GMAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com']);
// Google's inbound mail hosts: aspmx.l.google.com, alt1.aspmx.l.google.com, smtp.google.com,
// gmail-smtp-in.l.google.com, and the older *.googlemail.com names.
const GOOGLE_MX = /(^|\.)(google\.com|googlemail\.com)$/i;

const CACHE_MS = 10 * 60 * 1000;
const LOOKUP_TIMEOUT_MS = 5000;
const cache = new Map(); // domain -> { at, result }

class MailboxCheckUnavailableError extends Error {}
class NotGoogleRecipientError extends Error {}
// Their messages are already written for a person; no Gmail error translation needed.
MailboxCheckUnavailableError.prototype.isConfigProblem = true;
NotGoogleRecipientError.prototype.isConfigProblem = true;

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('DNS lookup timed out'), { code: 'ETIMEOUT' })), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function lookupDomain(domain) {
  if (GMAIL_DOMAINS.has(domain)) return { google: true, provider: 'gmail' };
  let records;
  try {
    records = await withTimeout(dns.promises.resolveMx(domain), LOOKUP_TIMEOUT_MS);
  } catch (err) {
    if (err.code === 'ENOTFOUND' || err.code === 'ENODATA' || err.code === 'NXDOMAIN') {
      return { google: false, reason: `The domain "${domain}" does not receive email (it has no mail servers).` };
    }
    // Temporary DNS trouble: don't cache, and don't call it "not Google".
    throw new MailboxCheckUnavailableError(
      `Could not check whether "${domain}" uses Google right now (${err.code || err.message}). Try again in a moment.`
    );
  }
  const hosts = records
    .filter((r) => r && typeof r.exchange === 'string')
    .sort((a, b) => a.priority - b.priority)
    .map((r) => r.exchange.replace(/\.$/, '').toLowerCase())
    .filter(Boolean); // a "null MX" (exchange ".") means the domain accepts no mail
  if (hosts.length === 0) {
    return { google: false, reason: `The domain "${domain}" does not receive email.` };
  }
  if (hosts.some((h) => GOOGLE_MX.test(h))) return { google: true, provider: 'workspace' };
  return {
    google: false,
    reason: `"${domain}" is not a Google (Gmail / Google Workspace) mailbox. Its email is handled by ${hosts[0]}.`,
  };
}

/**
 * Does `email` belong to a Google-hosted mailbox?
 * Resolves { google: true, provider: 'gmail' | 'workspace' } or { google: false, reason }.
 * Throws MailboxCheckUnavailableError when DNS can't answer (temporary - not cached).
 */
async function checkGoogleMailbox(email) {
  const domain = String(email).slice(String(email).lastIndexOf('@') + 1).toLowerCase();
  const hit = cache.get(domain);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.result;
  const result = await lookupDomain(domain);
  cache.set(domain, { at: Date.now(), result });
  return result;
}

const GOOGLE_ONLY_HINT =
  'Alerts can only be sent to Gmail or Google Workspace addresses (for example @gmail.com, or a school/company domain that uses Google for email).';

module.exports = {
  checkGoogleMailbox,
  MailboxCheckUnavailableError,
  NotGoogleRecipientError,
  GOOGLE_ONLY_HINT,
  _clearCache: () => cache.clear(), // tests only
};
