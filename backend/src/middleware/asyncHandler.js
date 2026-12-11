// Wraps async route handlers so rejected promises reach errorHandler instead of hanging
module.exports = function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
};
