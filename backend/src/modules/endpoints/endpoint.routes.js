const express = require('express');
const asyncHandler = require('../../middleware/asyncHandler');
const { registrationLimiter, testLimiter, emailTestLimiter } = require('../../middleware/rateLimiters');
const controller = require('./endpoint.controller');

const router = express.Router();

// OWASP API4: registration is the more expensive/abusable path (DNS/SSRF check, DB
// write, scheduler growth), so it gets its own tighter limit rather than the general one.
router.post('/', registrationLimiter, asyncHandler(controller.register));
// "Test now" makes an outbound request on demand, so it is throttled like registration.
// Declared before the /:id routes for readability (they are GET/PUT/DELETE, so no clash).
router.post('/test', testLimiter, asyncHandler(controller.test));
// Sends real email to any address typed in, so it is limited tightly to stop it being used for spam.
router.post('/test-email', emailTestLimiter, asyncHandler(controller.testEmail));
router.get('/', asyncHandler(controller.list));
router.get('/:id', asyncHandler(controller.getOne));
router.put('/:id', asyncHandler(controller.update));
router.delete('/:id', asyncHandler(controller.remove));

module.exports = router;
