// Google mailbox check
const dns = require('dns');

const GMAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com']);
// Google MX hosts
const GOOGLE_MX = /(^|\.)(google\.com|googlemail\.com)$/i;

const CACHE_MS = 10 * 60 * 1000;
const LOOKUP_TIMEOUT_MS = 5000;
const cache = new Map(); // domain -> { at, result }

class MailboxCheckUnavailableError extends Error {}
class NotGoogleRecipientError extends Error {}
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
    // DNS error
    throw new MailboxCheckUnavailableError(
      `Could not check whether "${domain}" uses Google right now (${err.code || err.message}). Try again in a moment.`
    );
  }
  const hosts = records
    .filter((r) => r && typeof r.exchange === 'string')
    .sort((a, b) => a.priority - b.priority)
    .map((r) => r.exchange.replace(/\.$/, '').toLowerCase())
    .filter(Boolean);
  if (hosts.length === 0) {
    return { google: false, reason: `The domain "${domain}" does not receive email.` };
  }
  if (hosts.some((h) => GOOGLE_MX.test(h))) return { google: true, provider: 'workspace' };
  return {
    google: false,
    reason: `"${domain}" is not a Google (Gmail / Google Workspace) mailbox. Its email is handled by ${hosts[0]}.`,
  };
}

// check mailbox provider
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
