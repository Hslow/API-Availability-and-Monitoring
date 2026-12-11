// FR8 / Section 4.5.1 (Component 3): per-endpoint execution lock preventing overlapping
// health checks. In-memory, as specified (Section 4.5.3 In-Memory State Pattern).
const locks = new Set();

function isLocked(endpointId) {
  return locks.has(endpointId);
}

function acquireLock(endpointId) {
  if (locks.has(endpointId)) return false;
  locks.add(endpointId);
  return true;
}

function releaseLock(endpointId) {
  locks.delete(endpointId);
}

module.exports = { isLocked, acquireLock, releaseLock };
