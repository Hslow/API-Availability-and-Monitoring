const { validateEndpointInput } = require('../../src/modules/endpoints/endpoint.validation');

describe('validateEndpointInput', () => {
  test('accepts a valid endpoint', () => {
    const { valid, errors } = validateEndpointInput({
      url: 'https://api.example.com/status',
      http_method: 'GET',
      check_interval: 300,
      alert_email: 'team@example.com',
    });
    expect(valid).toBe(true);
    expect(errors).toHaveLength(0);
  });

  test('rejects an invalid URL', () => {
    const { valid, errors } = validateEndpointInput({
      url: 'not-a-url',
      http_method: 'GET',
      check_interval: 300,
      alert_email: 'team@example.com',
    });
    expect(valid).toBe(false);
    expect(errors.join(' ')).toMatch(/url/i);
  });

  test('rejects check_interval below 30 seconds', () => {
    const { valid, errors } = validateEndpointInput({
      url: 'https://api.example.com',
      http_method: 'GET',
      check_interval: 10,
      alert_email: 'team@example.com',
    });
    expect(valid).toBe(false);
    expect(errors.join(' ')).toMatch(/check_interval/);
  });

  test('rejects check_interval above 86400 seconds', () => {
    const { valid, errors } = validateEndpointInput({
      url: 'https://api.example.com',
      http_method: 'GET',
      check_interval: 90000,
      alert_email: 'team@example.com',
    });
    expect(valid).toBe(false);
    expect(errors.join(' ')).toMatch(/check_interval/);
  });

  test('rejects an unsupported http_method', () => {
    const { valid, errors } = validateEndpointInput({
      url: 'https://api.example.com',
      http_method: 'TRACE',
      check_interval: 60,
      alert_email: 'team@example.com',
    });
    expect(valid).toBe(false);
    expect(errors.join(' ')).toMatch(/http_method/);
  });

  test('rejects credential-looking custom headers (NFR11)', () => {
    const { valid, errors } = validateEndpointInput({
      url: 'https://api.example.com',
      http_method: 'GET',
      check_interval: 60,
      alert_email: 'team@example.com',
      custom_headers: { Authorization: 'Bearer xyz' },
    });
    expect(valid).toBe(false);
    expect(errors.join(' ')).toMatch(/credential/i);
  });

  test('accepts non-sensitive custom headers', () => {
    const { valid } = validateEndpointInput({
      url: 'https://api.example.com',
      http_method: 'GET',
      check_interval: 60,
      alert_email: 'team@example.com',
      custom_headers: { 'X-App-Version': '1.0' },
    });
    expect(valid).toBe(true);
  });

  test('rejects an invalid alert_email', () => {
    const { valid, errors } = validateEndpointInput({
      url: 'https://api.example.com',
      http_method: 'GET',
      check_interval: 60,
      alert_email: 'not-an-email',
    });
    expect(valid).toBe(false);
    expect(errors.join(' ')).toMatch(/alert_email/);
  });

  test('rejects a negative/zero alert_threshold', () => {
    const { valid, errors } = validateEndpointInput({
      url: 'https://api.example.com',
      http_method: 'GET',
      check_interval: 60,
      alert_email: 'team@example.com',
      alert_threshold: 0,
    });
    expect(valid).toBe(false);
    expect(errors.join(' ')).toMatch(/alert_threshold/);
  });

  test('alert_threshold defaults to 3 when not given (Section 1.5.3 / 4.7.4.4)', () => {
    const { valid, value } = validateEndpointInput({
      url: 'https://api.example.com',
      http_method: 'GET',
      check_interval: 60,
    });
    expect(valid).toBe(true);
    expect(value.alert_threshold).toBe(3);
  });

  test('accepts an explicit alert_threshold and rejects one above the maximum', () => {
    const base = { url: 'https://api.example.com', http_method: 'GET', check_interval: 60 };
    expect(validateEndpointInput({ ...base, alert_threshold: 5 }).value.alert_threshold).toBe(5);
    const tooHigh = validateEndpointInput({ ...base, alert_threshold: 101 });
    expect(tooHigh.valid).toBe(false);
    expect(tooHigh.errors.join(' ')).toMatch(/alert_threshold/);
  });

  test('partial updates leave alert_threshold alone unless it is sent', () => {
    const { value } = validateEndpointInput({ check_interval: 120 }, { partial: true });
    expect(value.alert_threshold).toBeUndefined();
  });

  test('partial mode only validates fields that are present', () => {
    const { valid, value } = validateEndpointInput({ check_interval: 120 }, { partial: true });
    expect(valid).toBe(true);
    expect(value).toEqual({ check_interval: 120 });
  });

  // --- Second security/bug pass: findings not caught in the first audit ---

  test('does not crash on a null body (second pass finding)', () => {
    expect(() => validateEndpointInput(null)).not.toThrow();
    const { valid, errors } = validateEndpointInput(null);
    expect(valid).toBe(false);
    expect(errors.length).toBeGreaterThan(0);
  });

  test('does not crash on an array body', () => {
    expect(() => validateEndpointInput([1, 2, 3])).not.toThrow();
    expect(validateEndpointInput([1, 2, 3]).valid).toBe(false);
  });

  test('does not crash on a primitive body', () => {
    expect(() => validateEndpointInput('hello')).not.toThrow();
    expect(() => validateEndpointInput(42)).not.toThrow();
  });

  test('rejects a custom header name that is not a valid HTTP token (second pass finding)', () => {
    const { valid, errors } = validateEndpointInput({
      url: 'https://api.example.com',
      http_method: 'GET',
      check_interval: 60,
      alert_email: 'team@example.com',
      custom_headers: { 'Bad Name': 'v' },
    });
    expect(valid).toBe(false);
    expect(errors.join(' ')).toMatch(/not a valid HTTP header name/);
  });

  test('rejects a custom header value containing CRLF (second pass finding)', () => {
    const { valid, errors } = validateEndpointInput({
      url: 'https://api.example.com',
      http_method: 'GET',
      check_interval: 60,
      alert_email: 'team@example.com',
      custom_headers: { 'X-Foo': 'bar\r\nX-Injected: evil' },
    });
    expect(valid).toBe(false);
    expect(errors.join(' ')).toMatch(/control characters/);
  });

  test('rejects a URL containing embedded control characters (second pass finding)', () => {
    const { valid, errors } = validateEndpointInput({
      url: 'https://example.com/\r\nBcc: evil@example.com',
      http_method: 'GET',
      check_interval: 60,
      alert_email: 'team@example.com',
    });
    expect(valid).toBe(false);
    expect(errors.join(' ')).toMatch(/url/i);
  });

  test('stores the canonical URL form, not the raw input (second pass finding)', () => {
    const { valid, value } = validateEndpointInput({
      url: 'https://Example.COM:443/Status',
      http_method: 'get',
      check_interval: 60,
      alert_email: 'team@example.com',
    });
    expect(valid).toBe(true);
    expect(value.url).toBe('https://example.com/Status');
  });

  // --- Third pass: FR/NFR compliance findings ---

  test('NFR14: a full registration without alert_email is valid - only url, http_method, and check_interval are required', () => {
    const { valid, errors, value } = validateEndpointInput({
      url: 'https://api.example.com',
      http_method: 'GET',
      check_interval: 60,
    });
    expect(valid).toBe(true);
    expect(errors).toHaveLength(0);
    expect(value.alert_email).toBeUndefined();
  });

  test('alert_email is still validated when provided, even though it is optional', () => {
    const { valid, errors } = validateEndpointInput({
      url: 'https://api.example.com',
      http_method: 'GET',
      check_interval: 60,
      alert_email: 'not-an-email',
    });
    expect(valid).toBe(false);
    expect(errors.join(' ')).toMatch(/alert_email/);
  });

  test('an explicit null alert_email on a partial update clears it, same convention as custom_headers', () => {
    const { valid, value } = validateEndpointInput({ alert_email: null }, { partial: true });
    expect(valid).toBe(true);
    expect(value.alert_email).toBeNull();
  });
});

describe('validateEmail - standard address format (any domain, e.g. .edu.my)', () => {
  const { validateEmail, normalizeEmail } = require('../../src/modules/endpoints/endpoint.validation');

  test.each([
    'someone@gmail.com',
    'student01@student.uni.edu.my',
    'first.last+alerts@company.co.uk',
    "o'brien@example.ie",
    'a@b.io',
    'x_y-z@sub-domain.example.com.my',
  ])('accepts %s', (email) => expect(validateEmail(email)).toBe(true));

  test.each([
    ['plain text', 'not-an-email'],
    ['no local part', '@gmail.com'],
    ['no domain dot', 'user@localhost'],
    ['numeric TLD', 'user@host.123'],
    ['double dot in local part', 'a..b@gmail.com'],
    ['leading dot', '.ab@gmail.com'],
    ['trailing dot', 'ab.@gmail.com'],
    ['space inside', 'a b@gmail.com'],
    ['two @', 'a@b@gmail.com'],
    ['label starting with hyphen', 'a@-x.com'],
    ['empty label', 'a@x..com'],
    ['local part over 64 chars', `${'a'.repeat(65)}@gmail.com`],
    ['address over 254 chars', `a@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.${'e'.repeat(63)}.com`],
  ])('rejects %s', (_label, email) => expect(validateEmail(email)).toBe(false));

  test('normalizeEmail trims and lower-cases only the domain', () => {
    expect(normalizeEmail('  Student01@Student.UNI.edu.MY ')).toBe('Student01@student.uni.edu.my');
  });

  test('validateEndpointInput stores the normalized address', () => {
    const { value } = validateEndpointInput({ alert_email: ' Me@GMAIL.com ' }, { partial: true });
    expect(value.alert_email).toBe('Me@gmail.com');
  });
});
