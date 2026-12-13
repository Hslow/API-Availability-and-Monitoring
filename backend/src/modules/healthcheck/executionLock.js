// execution lock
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
