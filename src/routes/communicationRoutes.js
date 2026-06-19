const express = require('express');
const rateLimit = require('express-rate-limit');
const { protect } = require('../utils/authMiddleware');
const controller = require('../controllers/communicationController');

const router = express.Router();

const publicLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false
});

router.get('/threads/:id', protect, controller.getThread);
router.post('/threads/:id/messages', protect, controller.sendMessage);
router.post('/threads/:id/proposals', protect, controller.createProposalForInquiry);
router.post('/threads/:id/reveal-contact', protect, controller.revealContact);

router.get('/public/:token', publicLimiter, controller.getPublicPortal);
router.post('/public/:token/messages', publicLimiter, controller.sendPublicMessage);
router.post('/public/:token/proposals/:proposalId/view', publicLimiter, controller.trackProposalView);
router.post('/public/:token/proposals/:proposalId/respond', publicLimiter, controller.respondToProposal);

module.exports = router;
