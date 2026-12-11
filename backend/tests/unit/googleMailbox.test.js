// Only Google-hosted mailboxes (Gmail or Google Workspace) may receive alerts.
const dns = require('dns');
const { checkGoogleMailbox, MailboxCheckUnavailableError, _clearCache } = require('../../src/modules/alerting/googleMailbox');

const mx = (...hosts) => hosts.map((exchange, i) => ({ exchange, priority: (i + 1) * 10 }));
const dnsError = (code) => Object.assign(new Error(code), { code });

describe('checkGoogleMailbox', () => {
  let resolveMx;
  beforeEach(() => {
    _clearCache();
    resolveMx = jest.spyOn(dns.promises, 'resolveMx');
  });
  afterEach(() => resolveMx.mockRestore());

  test('@gmail.com and @googlemail.com are Google without any DNS lookup (any letter case)', async () => {
    await expect(checkGoogleMailbox('someone@gmail.com')).resolves.toEqual({ google: true, provider: 'gmail' });
    await expect(checkGoogleMailbox('Someone@GoogleMail.COM')).resolves.toEqual({ google: true, provider: 'gmail' });
    expect(resolveMx).not.toHaveBeenCalled();
  });

  test('a school domain such as .edu.my that uses Google Workspace is accepted', async () => {
    resolveMx.mockResolvedValue(mx('ALT1.ASPMX.L.GOOGLE.COM.', 'aspmx.l.google.com'));
    await expect(checkGoogleMailbox('student01@student.uni.edu.my')).resolves.toEqual({ google: true, provider: 'workspace' });
    expect(resolveMx).toHaveBeenCalledWith('student.uni.edu.my');
  });

  test('the newer single smtp.google.com MX is recognised too', async () => {
    resolveMx.mockResolvedValue(mx('smtp.google.com'));
    await expect(checkGoogleMailbox('a@company.com.my')).resolves.toMatchObject({ google: true });
  });

  test('a domain on another provider is refused, naming who handles its mail', async () => {
    resolveMx.mockResolvedValue(mx('company-com.mail.protection.outlook.com'));
    const r = await checkGoogleMailbox('boss@company.com');
    expect(r.google).toBe(false);
    expect(r.reason).toMatch(/not a Google .* mailbox/);
    expect(r.reason).toMatch(/outlook\.com/);
  });

  test('a look-alike host (google.com.evil.test) is not mistaken for Google', async () => {
    resolveMx.mockResolvedValue(mx('aspmx.l.google.com.evil.test', 'mailgoogle.com'));
    expect((await checkGoogleMailbox('x@trick.test')).google).toBe(false);
  });

  test('a domain with no mail servers is refused', async () => {
    resolveMx.mockRejectedValueOnce(dnsError('ENOTFOUND'));
    expect((await checkGoogleMailbox('x@no-such-domain.test')).reason).toMatch(/does not receive email/);
    resolveMx.mockResolvedValueOnce(mx('.'));     // RFC 7505 "null MX"
    expect((await checkGoogleMailbox('x@null-mx.test')).reason).toMatch(/does not receive email/);
  });

  test('temporary DNS failure is reported as "try again", not "not Google", and is not cached', async () => {
    resolveMx.mockRejectedValueOnce(dnsError('ESERVFAIL'));
    await expect(checkGoogleMailbox('x@flaky.test')).rejects.toBeInstanceOf(MailboxCheckUnavailableError);
    resolveMx.mockResolvedValueOnce(mx('aspmx.l.google.com'));
    await expect(checkGoogleMailbox('x@flaky.test')).resolves.toMatchObject({ google: true });
  });

  test('answers are cached per domain', async () => {
    resolveMx.mockResolvedValue(mx('aspmx.l.google.com'));
    await checkGoogleMailbox('a@cached.test');
    await checkGoogleMailbox('b@CACHED.test');
    expect(resolveMx).toHaveBeenCalledTimes(1);
  });
});
