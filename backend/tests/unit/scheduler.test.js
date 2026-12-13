// scheduler tests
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
    // reset scheduler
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
    scheduler.scheduleEndpoint({ endpoint_id: 2, enabled: true, check_interval: 300 });

    // shorten interval
    scheduler.rescheduleEndpoint({ endpoint_id: 2, enabled: true, check_interval: 30 });

    // advance 30s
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

    // advance 60s
    jest.setSystemTime(Date.now() + 60_000);
    await scheduler._tick();
    expect(executeHealthCheck).toHaveBeenCalledWith(expect.objectContaining({ endpoint_id: 5 }));
  });
});
