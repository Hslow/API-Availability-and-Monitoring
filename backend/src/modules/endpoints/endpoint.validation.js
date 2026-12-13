// validation rules
const ALLOWED_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];
const MIN_INTERVAL = 30; // seconds
const MAX_INTERVAL = 86400; // seconds (24h)
const DEFAULT_ALERT_THRESHOLD = 3;
const MAX_ALERT_THRESHOLD = 100;

// credential headers
const CREDENTIAL_HEADER_PATTERN = /^(authorization|x-api-key|api-key|x-auth-token|cookie|set-cookie|proxy-authorization)$/i;

// valid header name
const HTTP_TOKEN_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

// control characters
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

// URL validation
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

// email format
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

// normalize email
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
    // header name check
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
    // header value check
    if (CONTROL_CHAR_PATTERN.test(headers[key])) {
      return { valid: false, error: `Header "${key}" value must not contain control characters` };
    }
  }
  return { valid: true, value: headers };
}

// validate endpoint input
function validateEndpointInput(rawBody, { partial = false } = {}) {
  const body = rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody) ? rawBody : {};
  const errors = [];
  const out = {};

  if (!partial || body.url !== undefined) {
    if (!isValidUrl(body.url)) errors.push('url must be a valid http(s) URL');
    // normalized URL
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

  // alert threshold
  if (!partial || body.alert_threshold !== undefined) {
    const threshold = body.alert_threshold === undefined ? DEFAULT_ALERT_THRESHOLD : Number(body.alert_threshold);
    if (!Number.isInteger(threshold) || threshold <= 0 || threshold > MAX_ALERT_THRESHOLD) {
      errors.push(`alert_threshold must be a whole number between 1 and ${MAX_ALERT_THRESHOLD}`);
    } else {
      out.alert_threshold = threshold;
    }
  }

  // alert email
  if (body.alert_email !== undefined) {
    if (body.alert_email === null) {
      // clear alert email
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
