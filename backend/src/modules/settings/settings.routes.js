const express = require('express');
const asyncHandler = require('../../middleware/asyncHandler');
const { settingsLimiter } = require('../../middleware/rateLimiters');
const controller = require('./settings.controller');

const router = express.Router();

router.get('/email', asyncHandler(controller.getEmail));
router.get('/email/log', asyncHandler(controller.getEmailLog));
// Saving signs in to Gmail with the submitted password - throttled so it can't be used to guess
// passwords (or get the Gmail account locked by repeated failed logins).
router.put('/email', settingsLimiter, asyncHandler(controller.putEmail));
router.delete('/email', settingsLimiter, asyncHandler(controller.deleteEmail));

module.exports = router;
