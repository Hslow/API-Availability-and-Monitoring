// classify result
function classify(statusCode, timedOut) {
  if (timedOut || statusCode === null || statusCode === undefined) return 'timeout';
  if (statusCode >= 200 && statusCode < 300) return 'success';
  if (statusCode >= 300 && statusCode < 400) {
    // redirects
    return [301, 302, 304].includes(statusCode) ? 'success' : '4xx';
  }
  if (statusCode >= 400 && statusCode < 500) return '4xx';
  if (statusCode >= 500 && statusCode < 600) return '5xx';
  return 'timeout';
}

// failure check
function isFailure(classification) {
  return classification === '4xx' || classification === '5xx' || classification === 'timeout';
}

module.exports = { classify, isFailure };
