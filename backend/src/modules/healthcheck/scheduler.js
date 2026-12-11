const cron = require('node-cron');
const endpointService = require('../endpoints/endpoint.service');
const { executeHealthCheck } = require('./healthCheck.service');
const alertingService = require('../alerting/alerting.service');
const logger = require('../../utils/logger');

// Job Scheduling Layer (Section 4.5.1, Component 8), backed by node-cron per Table 3.5.1.
//
// Implementation note: node-cron expressions describe fixed points on a clock (every minute,
// every N seconds where N divides 60, etc.), but check_interval is an arbitrary value from
// 30 to 86400 seconds (Section 3.4.1.2) - e.g. 45s, 90s, 300s all have to be supported, and
// none of those are expressible as a single cron pattern. This scheduler uses node-cron for
// a 1-second master tick (its Job Scheduling Layer role), and tracks a per-endpoint "next
// run" timestamp underneath that tick to realise the actual arbitrary interval. Each
// endpoint is still scheduled "independently according to its configured check interval"
// as required - the node-cron tick is just the clock it's measured against.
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
  // Debugging/logic-flaw pass finding: this used to only set nextRunAt when the endpoint
  // wasn't already scheduled ("if (!nextRunAt.has(...))"). Since PUT /api/endpoints/:id
  // always calls rescheduleEndpoint on an endpoint that's already enabled and therefore
  // already has a nextRunAt entry, that condition was false on every real update, and the
  // endpoint's timer was never actually rearmed. Concretely: changing check_interval from
  // 300s to 30s did nothing until whatever was already due under the OLD 300s schedule
  // fired once - so an "update" that should take effect immediately silently didn't, for
  // up to the old interval's length. FR4 (Endpoint Update) doesn't say "eventually" -
  // always recomputing nextRunAt from now here makes an interval change (or a disable/
  // re-enable round trip) take effect on the very next tick instead.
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

// NFR6 (Error Recovery): scheduled checks must resume automatically when the system starts
// or recovers, so every enabled endpoint is loaded from the database on startup.
async function initializeScheduler() {
  const endpoints = await endpointService.getEnabledEndpoints();
  // Debugging/logic-flaw pass finding: rebuild the alerting module's in-memory
  // consecutiveFailures/alertSent state from any still-open alert rows BEFORE scheduling
  // checks, so a restart mid-outage doesn't strand that alert unresolved forever or let a
  // continuing outage double-alert from a reset counter. See alerting.service.js for the
  // full explanation.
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
