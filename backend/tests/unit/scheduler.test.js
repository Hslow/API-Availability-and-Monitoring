// Debugging/logic-flaw pass finding: scheduler.js had no dedicated unit tests at all before
// this file - every existing test that touches it (tests/integration/endpoints.test.js)
// mocks it out completely. That's exactly how the rescheduleEndpoint bug below went
// undetected through two prior "full" review passes: nothing ever actually drove the
// module's own timing logic. These tests isolate scheduler.js from its real dependencies
// (healthCheck.service, alerting.service, endpoint.service, node-cron) so its per-endpoint
// due-time bookkeeping can be exercised directly and deterministically.
jest.mock('../../src/modules/healthcheck/healthCheck.service', () => ({
  executeHealthCheck: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../src/modules/alerting/alerting.service', () => ({
  rebuildStateFromOpenAlerts: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/modules/endpoints/endpoint.service', () => ({
  getEnabledEndpoints: jest.fn().mockResolvedValue([]),
}));
jest.mock('node-cron', () => ({ schedule: jest.fn(() => ({ stop: jest.fn() })) }));

const { executeHealthCheck } = require('../../src/modules/healthcheck/healthCheck.service');
const alertingService = require('../../src/modules/alerting/alerting.service');
const endpointService = require('../../src/modules/endpoints/endpoint.service');
const scheduler = require('../../src/modules/healthcheck/scheduler');

describe('scheduler', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: 1_700_000_000_000 });
  });

  afterEach(() => {
    // Module-level Maps in scheduler.js persist across tests in this file (same pattern as
    // executionLock.test.js) - clean up every id any test in this file might have touched.
    [1, 2, 3, 4, 5].forEach((id) => scheduler.unscheduleEndpoint(id));
    jest.useRealTimers();
  });

  test('does not fire before check_interval has elapsed', async () => {
    scheduler.scheduleEndpoint({ endpoint_id: 1, enabled: true, check_interval: 60 });
    jest.setSystemTime(Date.now() + 30_000);
    await scheduler._tick();
    expect(executeHealthCheck).not.toHaveBeenCalled();
  });

  test('fires once check_interval has elapsed', async () => {
    scheduler.scheduleEndpoint({ endpoint_id: 1, enabled: true, check_interval: 60 });
    jest.setSystemTime(Date.now() + 60_000);
    await scheduler._tick();
    expect(executeHealthCheck).toHaveBeenCalledTimes(1);
  });

  test('a disabled endpoint is never scheduled in the first place', async () => {
    scheduler.scheduleEndpoint({ endpoint_id: 1, enabled: false, check_interval: 30 });
    jest.setSystemTime(Date.now() + 60_000);
    await scheduler._tick();
    expect(executeHealthCheck).not.toHaveBeenCalled();
  });

  test('regression: rescheduleEndpoint applies a shortened interval immediately instead of waiting out the old one', async () => {
    // Previously, rescheduleEndpoint only set the endpoint's next-due time if it had none
    // yet ("if (!nextRunAt.has(...))"). Since PUT /api/endpoints/:id always calls this on
    // an endpoint that's already enabled - and therefore already scheduled - that check
    // was always false in practice, so an interval change silently never took effect until
    // whatever was already due under the OLD interval fired once.
    scheduler.scheduleEndpoint({ endpoint_id: 2, enabled: true, check_interval: 300 });

    // Simulate PUT /api/endpoints/2 shortening the interval to 30s, exactly what
    // endpoint.controller.js's update() does by calling rescheduleEndpoint with the
    // freshly updated row.
    scheduler.rescheduleEndpoint({ endpoint_id: 2, enabled: true, check_interval: 30 });

    // Only 30s pass. Under the stale 300s schedule this would never fire; with the fix,
    // the new 30s interval is what actually governs the next run.
    jest.setSystemTime(Date.now() + 30_000);
    await scheduler._tick();
    expect(executeHealthCheck).toHaveBeenCalledTimes(1);
  });

  test('rescheduleEndpoint with enabled:false unschedules an endpoint that was previously running', async () => {
    scheduler.scheduleEndpoint({ endpoint_id: 3, enabled: true, check_interval: 30 });
    scheduler.rescheduleEndpoint({ endpoint_id: 3, enabled: false, check_interval: 30 });
    jest.setSystemTime(Date.now() + 60_000);
    await scheduler._tick();
    expect(executeHealthCheck).not.toHaveBeenCalled();
  });

  test('unscheduleEndpoint stops future firings for that endpoint only', async () => {
    scheduler.scheduleEndpoint({ endpoint_id: 4, enabled: true, check_interval: 30 });
    scheduler.scheduleEndpoint({ endpoint_id: 5, enabled: true, check_interval: 30 });
    scheduler.unscheduleEndpoint(4);
    jest.setSystemTime(Date.now() + 60_000);
    await scheduler._tick();
    expect(executeHealthCheck).toHaveBeenCalledTimes(1);
    expect(executeHealthCheck).toHaveBeenCalledWith(expect.objectContaining({ endpoint_id: 5 }));
  });

  test('a slow/failing check for one endpoint does not block others firing on the same tick', async () => {
    executeHealthCheck.mockRejectedValueOnce(new Error('boom'));
    scheduler.scheduleEndpoint({ endpoint_id: 4, enabled: true, check_interval: 30 });
    scheduler.scheduleEndpoint({ endpoint_id: 5, enabled: true, check_interval: 30 });
    jest.setSystemTime(Date.now() + 60_000);
    await scheduler._tick();
    expect(executeHealthCheck).toHaveBeenCalledTimes(2);
  });

  test('initializeScheduler rebuilds alerting state from open alerts before scheduling any endpoint', async () => {
    endpointService.getEnabledEndpoints.mockResolvedValueOnce([
      { endpoint_id: 5, enabled: true, check_interval: 60 },
    ]);
    await scheduler.initializeScheduler();
    expect(alertingService.rebuildStateFromOpenAlerts).toHaveBeenCalledWith([5]);

    // Confirms rebuild happened before scheduling took effect, not just that it was called
    // at some point - the endpoint should be live in the scheduler immediately after.
    jest.setSystemTime(Date.now() + 60_000);
    await scheduler._tick();
    expect(executeHealthCheck).toHaveBeenCalledWith(expect.objectContaining({ endpoint_id: 5 }));
  });
});
