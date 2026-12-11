// The email log: every send attempt recorded, with personal data encrypted at rest.
const mockStore = [];
jest.mock('../../src/config/db', () => ({
  execute: jest.fn(async (sql, params = []) => {
    if (/^\s*INSERT INTO email_log/i.test(sql)) {
      const [kind, endpoint_id, status, recipient, sender, subject, error] = params;
      mockStore.push({ email_id: mockStore.length + 1, created_at: new Date(), kind, endpoint_id, status, recipient, sender, subject, error });
      return [{ insertId: mockStore.length }];
    }
    if (/^\s*SELECT .* FROM email_log/is.test(sql)) return [[...mockStore].reverse()];
    if (/^\s*DELETE FROM email_log/i.test(sql)) return [{ affectedRows: 0 }];
    return [{}];
  }),
}));

const db = require('../../src/config/db');
const emailLog = require('../../src/modules/alerting/emailLog.service');
const { isSealed, open } = require('../../src/modules/settings/secretBox');

beforeEach(() => { mockStore.length = 0; db.execute.mockClear(); });

describe('emailLog.record', () => {
  test('stores recipient, sender, subject and error ENCRYPTED; time/kind/status stay plain', async () => {
    await emailLog.record({
      kind: 'alert', endpointId: 3, status: 'failed', recipient: 'student01@student.uni.edu.my',
      sender: 'monitor.bot@gmail.com', subject: '[API Monitor] Alert: https://api.internal.test/ is failing',
      error: 'Gmail refused to deliver to that address: 550 student01@student.uni.edu.my',
    });
    const row = mockStore[0];
    expect(row).toMatchObject({ kind: 'alert', endpoint_id: 3, status: 'failed' });
    for (const field of ['recipient', 'sender', 'subject', 'error']) {
      expect(isSealed(row[field])).toBe(true);
    }
    const raw = JSON.stringify(row);
    expect(raw).not.toMatch(/student01|monitor\.bot|api\.internal\.test/);
    expect(open('email_log.recipient', row.recipient)).toBe('student01@student.uni.edu.my');
  });

  test('a field cannot be decrypted as another field (per-field keys)', async () => {
    await emailLog.record({ kind: 'test', status: 'sent', recipient: 'a@gmail.com', sender: 'b@gmail.com', subject: 's' });
    expect(() => open('email_log.sender', mockStore[0].recipient)).toThrow();
  });

  test('never throws, even if the database is down (an alert must not be lost to logging)', async () => {
    db.execute.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    await expect(emailLog.record({ kind: 'alert', status: 'sent', recipient: 'a@gmail.com' })).resolves.toBeUndefined();
  });
});

describe('emailLog.list', () => {
  test('returns records newest first, decrypted for the dashboard', async () => {
    await emailLog.record({ kind: 'test', status: 'sent', recipient: 'first@gmail.com', sender: 's@gmail.com', subject: 'one' });
    await emailLog.record({ kind: 'alert', endpointId: 9, status: 'sent', recipient: 'second@org.example.org', sender: 's@gmail.com', subject: 'two' });
    const rows = await emailLog.list();
    expect(rows.map((r) => r.recipient)).toEqual(['second@org.example.org', 'first@gmail.com']);
    expect(rows[0]).toMatchObject({ kind: 'alert', endpoint_id: 9, status: 'sent', subject: 'two', error: null });
  });

  test('clamps limit/offset and uses a parameter for endpoint_id', async () => {
    await emailLog.list({ limit: '99999', offset: '-5', endpoint_id: '4' });
    const [sql, params] = db.execute.mock.calls.at(-1);
    expect(sql).toMatch(/LIMIT 500 OFFSET 0/);
    expect(sql).toMatch(/WHERE endpoint_id = \?/);
    expect(params).toEqual([4]);
  });

  test('a record encrypted with a lost key shows as unreadable instead of crashing', () => {
    const row = emailLog._decryptRow({ email_id: 1, created_at: new Date(), kind: 'alert', endpoint_id: null, status: 'sent', recipient: 'v2:AAAA:AAAA:AAAA', sender: null, subject: null, error: null });
    expect(row.recipient).toMatch(/unreadable/);
  });
});
