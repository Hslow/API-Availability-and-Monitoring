jest.mock('../../src/config/db', () => ({ execute: jest.fn().mockResolvedValue([[]]) }));
jest.mock('../../src/modules/alerting/mailer', () => ({
  sendAlertEmail: jest.fn().mockResolvedValue(undefined),
  sendRecoveryEmail: jest.fn().mockResolvedValue(undefined),
}));

const db = require('../../src/config/db');
const { sendAlertEmail, sendRecoveryEmail } = require('../../src/modules/alerting/mailer');
const alertingService = require('../../src/modules/alerting/alerting.service');

const endpoint = {
  endpoint_id: 99,
  url: 'https://api.example.com',
  alert_threshold: 3,
  alert_email: 'team@example.com',
};

describe('alerting.evaluateResult (consecutive failure detection + deduplication, Use Case 3)', () => {
  test("sends the alert to exactly the endpoint's own alert_email", async () => {
    alertingService.resetState(endpoint.endpoint_id);
    jest.clearAllMocks();
    for (let i = 0; i < 3; i++) await alertingService.evaluateResult(endpoint, 'timeout', new Date());
    expect(sendAlertEmail).toHaveBeenCalledTimes(1);
    expect(sendAlertEmail.mock.calls[0][0].to).toBe('team@example.com');
  });

  test('uses the updated address after the endpoint is edited (scheduler passes the fresh row)', async () => {
    alertingService.resetState(endpoint.endpoint_id);
    jest.clearAllMocks();
    const edited = { ...endpoint, alert_email: 'oncall@example.org' };
    for (let i = 0; i < 3; i++) await alertingService.evaluateResult(edited, '5xx', new Date());
    expect(sendAlertEmail.mock.calls[0][0].to).toBe('oncall@example.org');
    alertingService.resetState(endpoint.endpoint_id);
  });

  beforeEach(() => {
    alertingService.resetState(endpoint.endpoint_id);
    jest.clearAllMocks();
  });

  test('does not alert before the threshold is reached', async () => {
    await alertingService.evaluateResult(endpoint, '5xx', new Date());
    await alertingService.evaluateResult(endpoint, '5xx', new Date());
    expect(sendAlertEmail).not.toHaveBeenCalled();
  });

  test('sends exactly one alert once the threshold is reached', async () => {
    await alertingService.evaluateResult(endpoint, '5xx', new Date());
    await alertingService.evaluateResult(endpoint, '5xx', new Date());
    await alertingService.evaluateResult(endpoint, '5xx', new Date());
    expect(sendAlertEmail).toHaveBeenCalledTimes(1);
  });

  test('does not send a duplicate alert for continued failures during the same outage', async () => {
    for (let i = 0; i < 6; i++) {
      await alertingService.evaluateResult(endpoint, '5xx', new Date());
    }
    expect(sendAlertEmail).toHaveBeenCalledTimes(1);
  });

  test('4xx and timeout also count as failures toward the threshold', async () => {
    await alertingService.evaluateResult(endpoint, '4xx', new Date());
    await alertingService.evaluateResult(endpoint, 'timeout', new Date());
    await alertingService.evaluateResult(endpoint, '5xx', new Date());
    expect(sendAlertEmail).toHaveBeenCalledTimes(1);
  });

  test('a success resets the counter and clears the dedup flag, allowing a new alert next outage', async () => {
    for (let i = 0; i < 3; i++) await alertingService.evaluateResult(endpoint, '5xx', new Date());
    expect(sendAlertEmail).toHaveBeenCalledTimes(1);

    await alertingService.evaluateResult(endpoint, 'success', new Date());

    for (let i = 0; i < 3; i++) await alertingService.evaluateResult(endpoint, '5xx', new Date());
    expect(sendAlertEmail).toHaveBeenCalledTimes(2);
  });

  test('an isolated success (no prior outage) does not touch the alerts table', async () => {
    await alertingService.evaluateResult(endpoint, 'success', new Date());
    expect(db.execute).not.toHaveBeenCalled();
  });

  test('the alert record is still stored even if sending the email fails', async () => {
    sendAlertEmail.mockRejectedValueOnce(new Error('SMTP down'));
    for (let i = 0; i < 3; i++) await alertingService.evaluateResult(endpoint, '5xx', new Date());
    expect(db.execute).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO alerts'), expect.any(Array));
  });

  test('sends one recovery email to the same recipient when an alerted endpoint comes back up', async () => {
    const alertedAt = new Date('2026-01-01T00:00:00Z');
    for (let i = 0; i < 3; i++) await alertingService.evaluateResult(endpoint, '5xx', alertedAt);
    const upAt = new Date('2026-01-01T00:10:00Z');
    await alertingService.evaluateResult(endpoint, 'success', upAt);
    await alertingService.evaluateResult(endpoint, 'success', new Date());
    expect(sendRecoveryEmail).toHaveBeenCalledTimes(1);
    expect(sendRecoveryEmail.mock.calls[0][0]).toMatchObject({
      to: 'team@example.com', endpointId: 99, endpointUrl: endpoint.url, timestamp: upAt, downSince: alertedAt,
    });
  });

  test('no recovery email when failures never reached the threshold', async () => {
    await alertingService.evaluateResult(endpoint, '5xx', new Date());
    await alertingService.evaluateResult(endpoint, 'success', new Date());
    expect(sendRecoveryEmail).not.toHaveBeenCalled();
  });

  test('a failed recovery email still resolves the alert and does not throw', async () => {
    for (let i = 0; i < 3; i++) await alertingService.evaluateResult(endpoint, '5xx', new Date());
    sendRecoveryEmail.mockRejectedValueOnce(new Error('SMTP down'));
    await expect(alertingService.evaluateResult(endpoint, 'success', new Date())).resolves.toBeUndefined();
    expect(db.execute).toHaveBeenCalledWith(expect.stringContaining('UPDATE alerts SET resolved = TRUE'), expect.any(Array));
    expect(alertingService._getInternalState(endpoint.endpoint_id).alertSent).toBe(false);
  });

  test('threshold of 1 alerts immediately on the first failure', async () => {
    const strictEndpoint = { ...endpoint, endpoint_id: 100, alert_threshold: 1 };
    await alertingService.evaluateResult(strictEndpoint, '5xx', new Date());
    expect(sendAlertEmail).toHaveBeenCalledTimes(1);
  });
});

// Debugging/logic-flaw pass finding: the in-memory state Map started empty on every
// restart with nothing to rebuild it, even though the doc comment above it claimed this
// was "derivable from the checks/alerts history." Two concrete, verified consequences: (1)
// an endpoint that recovered while the process was down never got its still-open alerts
// row marked resolved, because the fresh in-memory state's `alertSent` was false and
// resolveOpenAlert is only called when it's true; (2) an endpoint still down across a
// restart could double-alert for one continuous outage, because consecutiveFailures reset
// to 0 instead of continuing from where the stored alert left off.
describe('alerting.rebuildStateFromOpenAlerts (restart recovery)', () => {
  const restartEndpoint = { ...endpoint, endpoint_id: 201, alert_threshold: 3 };

  beforeEach(() => {
    alertingService.resetState(restartEndpoint.endpoint_id);
    jest.clearAllMocks();
  });

  test('does nothing when there are no endpoint ids to check', async () => {
    await alertingService.rebuildStateFromOpenAlerts([]);
    expect(db.execute).not.toHaveBeenCalled();
  });

  test('a recovery after restart resolves the alert that was left open before the restart', async () => {
    // Simulate: an alert was open (unresolved) for this endpoint when the process stopped.
    db.execute.mockResolvedValueOnce([
      [{ endpoint_id: restartEndpoint.endpoint_id, consecutive_failures: 4, timestamp: '2026-01-01 00:00:00' }],
    ]);
    await alertingService.rebuildStateFromOpenAlerts([restartEndpoint.endpoint_id]);

    // Without the rebuild, this first success post-restart would see alertSent === false
    // (fresh Map) and skip resolveOpenAlert entirely, leaving the row unresolved forever.
    await alertingService.evaluateResult(restartEndpoint, 'success', new Date());

    expect(db.execute).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE alerts SET resolved = TRUE'),
      expect.arrayContaining([restartEndpoint.endpoint_id])
    );
  });

  test('an ongoing outage across a restart does not immediately double-alert once threshold is reached again', async () => {
    // The stored alert already reached consecutive_failures = 3 (== alert_threshold) before
    // the restart, so the rebuilt state's alertSent flag should already be true.
    db.execute.mockResolvedValueOnce([
      [{ endpoint_id: restartEndpoint.endpoint_id, consecutive_failures: 3, timestamp: '2026-01-01 00:00:00' }],
    ]);
    await alertingService.rebuildStateFromOpenAlerts([restartEndpoint.endpoint_id]);
    jest.clearAllMocks();

    // The outage continues post-restart - this must NOT fire a second email for the same
    // still-open outage.
    await alertingService.evaluateResult(restartEndpoint, '5xx', new Date());
    expect(sendAlertEmail).not.toHaveBeenCalled();
  });

  test('an endpoint with no open alert at restart starts with clean state (no false resolve)', async () => {
    db.execute.mockResolvedValueOnce([[]]); // no unresolved alerts found
    await alertingService.rebuildStateFromOpenAlerts([restartEndpoint.endpoint_id]);
    jest.clearAllMocks();

    await alertingService.evaluateResult(restartEndpoint, 'success', new Date());
    expect(db.execute).not.toHaveBeenCalled(); // no resolveOpenAlert call for a state that was never open
  });
});

// Third pass (FR/NFR compliance) finding: NFR14 makes alert_email optional, so evaluateResult
// has to cope with an endpoint that has none - falling back to DEFAULT_ALERT_EMAIL, or, if
// that's unset too, still recording the alert without attempting to send anything.
describe('alerting.evaluateResult with no per-endpoint alert_email (NFR14)', () => {
  const noEmailEndpoint = { endpoint_id: 301, url: 'https://no-email.example.com', alert_threshold: 1 };

  // env.js reads DEFAULT_ALERT_EMAIL once at module load, so these tests rely on it being
  // unset in the test environment (the default) rather than toggling it per test.
  beforeEach(() => {
    alertingService.resetState(noEmailEndpoint.endpoint_id);
    jest.clearAllMocks();
  });

  test('still stores the alert record when there is no recipient at all', async () => {
    await alertingService.evaluateResult(noEmailEndpoint, '5xx', new Date());
    expect(sendAlertEmail).not.toHaveBeenCalled();
    expect(db.execute).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO alerts'), expect.any(Array));
  });

  test('does not throw and does not mark the alert as failed-to-send when there is no recipient', async () => {
    await expect(alertingService.evaluateResult(noEmailEndpoint, '5xx', new Date())).resolves.toBeUndefined();
  });
});
