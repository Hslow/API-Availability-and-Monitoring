const express = require('express');
const asyncHandler = require('../../middleware/asyncHandler');
const controller = require('./data.controller');

// FR19 (Data Isolation): these routers are GET-only, so no write path exists into
// checks/alerts from the outside world at all - not just "read-only by convention."
const checksRouter = express.Router();
checksRouter.get('/', asyncHandler(controller.listChecks));

const alertsRouter = express.Router();
alertsRouter.get('/', asyncHandler(controller.listAlerts));

module.exports = { checksRouter, alertsRouter };
