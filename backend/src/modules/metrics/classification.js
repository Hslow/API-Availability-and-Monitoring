// FR9 / FR12 / Section 4.3.3.2 (Use Case 2, main flow step 6 and alternative flow):
// classify each health check result into one of four categories.
function classify(statusCode, timedOut) {
  if (timedOut || statusCode === null || statusCode === undefined) return 'timeout';
  if (statusCode >= 200 && statusCode < 300) return 'success';
  if (statusCode >= 300 && statusCode < 400) {
    // Section 4.3.3.2 alt flow: redirects are not followed. 301/302/304 are treated as
    // success; any other 3xx is treated as non-success. The schema only defines four
    // classification buckets, so an "unexpected" 3xx maps to '4xx' as the closest one.
    return [301, 302, 304].includes(statusCode) ? 'success' : '4xx';
  }
  if (statusCode >= 400 && statusCode < 500) return '4xx';
  if (statusCode >= 500 && statusCode < 600) return '5xx';
  return 'timeout';
}

// Use Case 3 (Section 4.3.3.3, main flow step 2): failure = 4xx, 5xx, or timeout
function isFailure(classification) {
  return classification === '4xx' || classification === '5xx' || classification === 'timeout';
}

module.exports = { classify, isFailure };
