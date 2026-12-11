const logger = require('../utils/logger');

// NFR13: error responses must be clear and actionable. 4xx messages are shown to the
// caller as-is; unexpected 5xx internals are logged but not leaked in the response body.
module.exports = function errorHandler(err, req, res, next) { // eslint-disable-line no-unused-vars
  const status = err.status || 500;
  if (status >= 500) {
    logger.error(err);
  }
  res.status(status).json({
    error: true,
    message: status >= 500 ? 'Internal server error' : err.message,
    ...(err.details ? { details: err.details } : {}),
  });
};
