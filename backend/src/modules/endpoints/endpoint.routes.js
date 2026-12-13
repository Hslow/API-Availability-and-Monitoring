const express = require('express');
const asyncHandler = require('../../middleware/asyncHandler');
const { registrationLimiter, testLimiter, emailTestLimiter } = require('../../middleware/rateLimiters');
const controller = require('./endpoint.controller');

const router = express.Router();

// register endpoint
router.post('/', registrationLimiter, asyncHandler(controller.register));
// test now
router.post('/test', testLimiter, asyncHandler(controller.test));
// send test email
router.post('/test-email', emailTestLimiter, asyncHandler(controller.testEmail));
router.get('/', asyncHandler(controller.list));
router.get('/:id', asyncHandler(controller.getOne));
router.put('/:id', asyncHandler(controller.update));
router.delete('/:id', asyncHandler(controller.remove));

module.exports = router;
