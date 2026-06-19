const express = require('express');
const rateLimit = require('express-rate-limit');
const { protect } = require('../utils/authMiddleware');
const {
    cancelSubscription,
    changePlan,
    createCheckoutSession,
    createCustomerPortal,
    getCheckoutSession,
    getCurrentSubscription,
    getInvoiceDownload,
    getInvoices,
    getPlans,
    resumeSubscription,
    retryFailedPayment
} = require('../controllers/subscriptionController');

const router = express.Router();

const checkoutLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
        success: false,
        message: 'Too many subscription requests. Please wait and try again.'
    }
});

router.get('/plans', getPlans);
router.get('/me', protect, getCurrentSubscription);
router.get('/checkout-session/:sessionId', protect, getCheckoutSession);
router.post('/checkout-session', protect, checkoutLimiter, createCheckoutSession);
router.post('/change-plan', protect, checkoutLimiter, changePlan);
router.post('/cancel', protect, checkoutLimiter, cancelSubscription);
router.post('/resume', protect, checkoutLimiter, resumeSubscription);
router.post('/retry-payment', protect, checkoutLimiter, retryFailedPayment);
router.post('/customer-portal', protect, checkoutLimiter, createCustomerPortal);
router.get('/invoices', protect, getInvoices);
router.get('/invoices/:invoiceId/download', protect, getInvoiceDownload);

module.exports = router;
