const cron = require('node-cron');
const endpointService = require('../endpoints/endpoint.service');
const { executeHealthCheck } = require('./healthCheck.service');
const alertingService = require('../alerting/alerting.service');
const logger = require('../../utils/logger');

// scheduler state
const nextRunAt = new Map(); // endpoint_id -> epoch ms
const endpointCache = new Map(); // endpoint_id -> endpoint row
let tickTask = null;

function scheduleEndpoint(endpoint) {
  if (!endpoint.enabled) return;
  endpointCache.set(endpoint.endpoint_id, endpoint);
  nextRunAt.set(endpoint.endpoint_id, Date.now() + endpoint.check_interval * 1000);
}

function rescheduleEndpoint(endpoint) {
  if (!endpoint.enabled) {
    unscheduleEndpoint(endpoint.endpoint_id);
    return;
  }
  endpointCache.set(endpoint.endpoint_id, endpoint);
  // set next run time
  nextRunAt.set(endpoint.endpoint_id, Date.now() + endpoint.check_interval * 1000);
}

function unscheduleEndpoint(endpointId) {
  const id = Number(endpointId);
  endpointCache.delete(id);
  nextRunAt.delete(id);
}

function getScheduledJobs() {
  return Array.from(endpointCache.keys());
}

async function tick() {
  const now = Date.now();
  for (const [endpointId, dueAt] of nextRunAt.entries()) {
    if (now >= dueAt) {
      const endpoint = endpointCache.get(endpointId);
      if (endpoint && endpoint.enabled) {
        executeHealthCheck(endpoint).catch((err) =>
          logger.error(`Health check failed for endpoint ${endpointId}:`, err.message)
        );
      }
      const intervalMs = endpoint ? endpoint.check_interval * 1000 : 60000;
      nextRunAt.set(endpointId, now + intervalMs);
    }
  }
}

// start scheduler
async function initializeScheduler() {
  const endpoints = await endpointService.getEnabledEndpoints();
  // restore alert state
  await alertingService.rebuildStateFromOpenAlerts(endpoints.map((e) => e.endpoint_id));
  endpoints.forEach(scheduleEndpoint);
  tickTask = cron.schedule('* * * * * *', tick);
  logger.info(`Scheduler initialised with ${endpoints.length} enabled endpoint(s)`);
  return tickTask;
}

function stopScheduler() {
  if (tickTask) tickTask.stop();
}

module.exports = {
  initializeScheduler,
  scheduleEndpoint,
  rescheduleEndpoint,
  unscheduleEndpoint,
  getScheduledJobs,
  stopScheduler,
  _tick: tick, // exposed for tests
};
