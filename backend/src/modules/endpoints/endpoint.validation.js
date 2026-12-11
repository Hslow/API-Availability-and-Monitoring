// Validation Rules per Section 4.5.1 (Component 2: Endpoint Management Module) and
// NFR14 (only url, http_method, check_interval are required; everything else optional).
const ALLOWED_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];
const MIN_INTERVAL = 30; // seconds
const MAX_INTERVAL = 86400; // seconds (24h)
const DEFAULT_ALERT_THRESHOLD = 3; // consecutive failures before an alert (Section 1.5.3 / 4.7.4.4)
const MAX_ALERT_THRESHOLD = 100; // upper bound so a typo cannot effectively switch alerting off

// NFR11 / Section 4.6.3.1: authentication credentials must never be accepted or persisted.
// custom_headers is restricted to non-sensitive headers only.
const CREDENTIAL_HEADER_PATTERN = /^(authorization|x-api-key|api-key|x-auth-token|cookie|set-cookie|proxy-authorization)$/i;

// RFC 7230 token grammar - the set of characters a legal HTTP header name may contain.
const HTTP_TOKEN_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

// Raw ASCII control characters, including CR/LF and NUL.
//
// Debugging/logic-flaw pass finding: this was previously written with the literal control
// bytes typed directly into the character class instead of \u escapes. It happened to
// decode to the same range and every test passed, but a source file with raw NUL/DEL bytes
// in it is one accidental "strip non-printable characters" pass, editor auto-format, or
// lossy copy/paste away from silently mangling this into a different (or empty) character
// class, with no syntax error and no obvious test failure pointing at why. Writing it with
// explicit \u escapes keeps the intended range visible in a diff and immune to that whole
// class of accidental corruption.
// eslint-disable-next-line no-control-regex -- matching control characters is the whole point
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

// Second security-pass finding: the WHATWG URL parser tolerates and silently *strips*
// embedded control characters (CR, LF, tab) when building `.href`, so `new URL(value)`
// alone does not reject them - it just quietly cleans them up. That's fine for the
// parser's own internal use, but this code previously stored the caller's raw `body.url`
// string (not the cleaned `.href`), so a URL like "https://x.com/\r\nBcc: evil@x.com"
// would pass validation while the literal CR/LF bytes were still persisted to the
// database and later interpolated into log lines and the alert email subject. Verified
// empirically that neither Node's HTTP client nor Nodemailer 10.x are actually
// exploitable through this today (both neutralise embedded CRLF before it reaches the
// wire/MIME message) - but relying on every downstream consumer to keep doing that
// forever is fragile. Fixed by rejecting control characters outright and always storing
// the canonical `.href` form rather than the raw input.
function isValidUrl(value) {
  if (typeof value !== 'string') return false;
  if (CONTROL_CHAR_PATTERN.test(value)) return false;
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

// Email address format, per the standards real mail systems use:
//  - syntax: the WHATWG HTML "valid e-mail address" rule (what browsers apply to <input
//    type=email>), a practical subset of RFC 5322 - the local part is dot-atom text and the
//    domain is a series of DNS labels (letters, digits, hyphens; no leading/trailing hyphen,
//    max 63 chars each);
//  - plus what that rule leaves out: RFC 5321 length limits (local part <= 64, whole address
//    <= 254), no leading/trailing/double dots in the local part, at least one dot in the
//    domain and an alphabetic top-level domain (so "user@localhost" or "a@b.1" are refused).
// Works for any domain: gmail.com, student.example.edu.my, company.co.uk, ...
const EMAIL_LOCAL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const DNS_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

function validateEmail(value) {
  if (typeof value !== 'string' || value.length > 254) return false;
  const at = value.lastIndexOf('@');
  if (at < 1) return false;
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (local.length > 64 || !EMAIL_LOCAL.test(local)) return false;
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every((l) => DNS_LABEL.test(l))) return false;
  return /^[A-Za-z]{2,63}$/.test(labels[labels.length - 1]);
}

// Trims surrounding spaces and lower-cases the domain (domains are case-insensitive; the
// local part is left exactly as typed, since RFC 5321 lets a server treat it as case-sensitive).
function normalizeEmail(value) {
  const v = value.trim();
  const at = v.lastIndexOf('@');
  return at < 0 ? v : v.slice(0, at + 1) + v.slice(at + 1).toLowerCase();
}

function validateCustomHeaders(headers) {
  if (headers === undefined || headers === null) return { valid: true, value: null };
  if (typeof headers !== 'object' || Array.isArray(headers)) {
    return { valid: false, error: 'custom_headers must be a JSON object of header name/value pairs' };
  }
  for (const key of Object.keys(headers)) {
    // Second security-pass finding: an invalid header name (e.g. containing a space)
    // was previously accepted here, then threw a synchronous TypeError deep inside
    // axios/Node's http client every time the health check ran. That error didn't match
    // any of the specific cases healthCheck.service.js checks for, so it silently fell
    // into the generic "treat as timeout" branch - meaning a registration-time typo in a
    // header name would make an endpoint appear permanently down, with nothing in the
    // response ever pointing back at the real cause. Caught by actually exercising this
    // path rather than just reading the code. Rejecting invalid header names up front
    // turns that into an immediate, clear 400 at registration time instead.
    if (!HTTP_TOKEN_PATTERN.test(key)) {
      return { valid: false, error: `Header name "${key}" is not a valid HTTP header name` };
    }
    if (CREDENTIAL_HEADER_PATTERN.test(key)) {
      return {
        valid: false,
        error: `Header "${key}" looks like a credential and cannot be stored (NFR11). Authenticated endpoints must be configured through environment-managed configuration instead.`,
      };
    }
    if (typeof headers[key] !== 'string') {
      return { valid: false, error: `Header "${key}" must have a string value` };
    }
    // Defence in depth: Node's http client silently strips embedded CR/LF from header
    // values rather than sending them (verified empirically - no live injection exists
    // today), but failing clearly here is safer than depending on that behaviour forever.
    if (CONTROL_CHAR_PATTERN.test(headers[key])) {
      return { valid: false, error: `Header "${key}" value must not contain control characters` };
    }
  }
  return { valid: true, value: headers };
}

/**
 * Validates endpoint input.
 * @param {object} body - raw request body
 * @param {object} opts
 * @param {boolean} opts.partial - true for PUT/update, where fields are optional and only
 *   the fields actually present are validated and returned.
 */
function validateEndpointInput(rawBody, { partial = false } = {}) {
  // Second security-pass finding: the previous default parameter (`body = {}`) only
  // applies when the argument is `undefined`. A client sending the literal JSON body
  // `null` (valid JSON, and express.json() happily parses it to `null`) reached
  // `body.url` on a null value and crashed with an unhandled TypeError - caught globally
  // by errorHandler as a generic 500, not a security leak, but an unauthenticated client
  // could trigger a 500 with a single trivial, well-formed request. Reproduced this
  // directly with `validateEndpointInput(null)` before fixing. Any non-plain-object body
  // (null, an array, a bare string/number) is now normalised to an empty object, which
  // falls through to the ordinary "missing required field" validation errors below.
  const body = rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody) ? rawBody : {};
  const errors = [];
  const out = {};

  if (!partial || body.url !== undefined) {
    if (!isValidUrl(body.url)) errors.push('url must be a valid http(s) URL');
    // Store the canonical form (new URL(...).href), not the raw input string: lower-cased
    // host, default ports (":443"/":80") omitted, and consistent percent-encoding. This
    // is also what closes the control-character gap described above, and as a side
    // benefit makes the UNIQUE url constraint actually catch equivalent URLs that were
    // typed differently (e.g. a trailing default port) instead of registering both as
    // if they were different endpoints.
    else out.url = new URL(body.url).href;
  }

  if (!partial || body.http_method !== undefined) {
    const method = typeof body.http_method === 'string' ? body.http_method.toUpperCase() : '';
    if (!ALLOWED_METHODS.includes(method)) {
      errors.push(`http_method must be one of ${ALLOWED_METHODS.join(', ')}`);
    } else {
      out.http_method = method;
    }
  }

  if (!partial || body.check_interval !== undefined) {
    const interval = Number(body.check_interval);
    if (!Number.isInteger(interval) || interval < MIN_INTERVAL || interval > MAX_INTERVAL) {
      errors.push(`check_interval must be an integer between ${MIN_INTERVAL} and ${MAX_INTERVAL} seconds`);
    } else {
      out.check_interval = interval;
    }
  }

  if (body.custom_headers !== undefined) {
    const result = validateCustomHeaders(body.custom_headers);
    if (!result.valid) errors.push(result.error);
    else out.custom_headers = result.value ? JSON.stringify(result.value) : null;
  }

  if (body.enabled !== undefined) {
    out.enabled = Boolean(body.enabled);
  } else if (!partial) {
    out.enabled = true;
  }

  // Default alert threshold: 3 consecutive failures (Objective 3, Section 1.5.3; Table 3.4.1.3
  // "e.g., 3 consecutive failures"; Section 4.7.4.4 "Default alert threshold of 3"; and the
  // endpoints.alert_threshold column default in db/init.sql). Previously this defaulted to 1,
  // which silently overrode the schema default for every endpoint registered without an
  // explicit threshold (e.g. from the dashboard), so one failed check triggered an alert.
  if (!partial || body.alert_threshold !== undefined) {
    const threshold = body.alert_threshold === undefined ? DEFAULT_ALERT_THRESHOLD : Number(body.alert_threshold);
    if (!Number.isInteger(threshold) || threshold <= 0 || threshold > MAX_ALERT_THRESHOLD) {
      errors.push(`alert_threshold must be a whole number between 1 and ${MAX_ALERT_THRESHOLD}`);
    } else {
      out.alert_threshold = threshold;
    }
  }

  // Documentation/requirements-compliance pass finding: NFR14 (Configuration Simplicity)
  // is explicit that endpoint configuration "must require only essential parameters: URL,
  // HTTP method, and check interval. Advanced features ... must be optional" - but this
  // previously treated alert_email as required on every full (non-partial) registration,
  // the same as url/http_method/check_interval, contradicting that requirement outright:
  // you couldn't register an endpoint for monitoring at all without also deciding who
  // gets emailed about it. Only validate/require it when actually provided; a registration
  // with no alert_email is now valid, and alerting.service.js falls back to an
  // operator-configured DEFAULT_ALERT_EMAIL (or, if that's unset too, still records the
  // alert in the database and simply skips sending an email for it, logging why).
  if (body.alert_email !== undefined) {
    if (body.alert_email === null) {
      // Explicit null clears it, same convention as custom_headers below.
      out.alert_email = null;
    } else if (typeof body.alert_email !== 'string' || !validateEmail(body.alert_email.trim())) {
      errors.push('alert_email must be a valid email address');
    } else {
      out.alert_email = normalizeEmail(body.alert_email);
    }
  }

  return { valid: errors.length === 0, errors, value: out };
}

module.exports = {
  validateEndpointInput,
  isValidUrl,
  validateCustomHeaders,
  validateEmail,
  normalizeEmail,
  ALLOWED_METHODS,
  MIN_INTERVAL,
  MAX_INTERVAL,
  DEFAULT_ALERT_THRESHOLD,
  MAX_ALERT_THRESHOLD,
};
