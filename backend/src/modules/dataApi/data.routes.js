const express = require('express');
const asyncHandler = require('../../middleware/asyncHandler');
const controller = require('./data.controller');

// read-only routes
const checksRouter = express.Router();
checksRouter.get('/', asyncHandler(controller.listChecks));

const alertsRouter = express.Router();
alertsRouter.get('/', asyncHandler(controller.listAlerts));

module.exports = { checksRouter, alertsRouter };
