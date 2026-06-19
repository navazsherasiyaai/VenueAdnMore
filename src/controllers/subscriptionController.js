const { listPlans } = require('../config/subscriptionPlans');
const VenueSubscription = require('../models/VenueSubscription');
const SubscriptionInvoice = require('../models/SubscriptionInvoice');
const stripeService = require('../services/stripeService');
const subscriptionService = require('../services/subscriptionService');

const paymentMethodGroups = [
    {
        group: 'Cards',
        methods: ['Visa', 'Mastercard', 'American Express', 'Mada'],
        note: 'Enabled automatically for all Stripe accounts. Mada available for Saudi Arabia.'
    },
    {
        group: 'Wallets',
        methods: ['Apple Pay', 'Google Pay', 'Stripe Link'],
        note: 'Shown automatically in Stripe Checkout when customer device/browser supports them.'
    },
    {
        group: 'Regional BNPL',
        methods: ['Tabby', 'Tamara'],
        note: 'Enable in your Stripe Dashboard → Settings → Payment Methods. One-time payments only; not available for recurring subscriptions.'
    },
    {
        group: 'Bank Transfers',
        methods: ['AED Bank Transfer', 'USD Bank Transfer', 'SEPA Transfer'],
        note: 'Enable in Stripe Dashboard. Stripe shows eligible options based on customer location and account currency.'
    }
];

const handleError = (res, error) => {
    res.status(error.status || 500).json({
        success: false,
        message: error.message || 'Subscription request failed'
    });
};

exports.getPlans = async (req, res) => {
    res.json({
        success: true,
        data: {
            plans: listPlans(),
            paymentMethods: paymentMethodGroups,
            currencySupport: 'Stripe supports 135+ currencies where enabled on your Stripe account.'
        }
    });
};

exports.getCurrentSubscription = async (req, res) => {
    try {
        const data = await subscriptionService.getCurrentSubscription(req.user._id);
        res.json({ success: true, data });
    } catch (error) {
        handleError(res, error);
    }
};

exports.createCheckoutSession = async (req, res) => {
    try {
        const planKey = req.body.planKey || req.body.planId;
        const checkout = await subscriptionService.createCheckoutForUser({
            user: req.user,
            planKey
        });

        res.status(201).json({
            success: true,
            data: checkout
        });
    } catch (error) {
        handleError(res, error);
    }
};

exports.changePlan = async (req, res) => {
    try {
        const planKey = req.body.planKey || req.body.planId;
        const result = await subscriptionService.changePlan({
            userId: req.user._id,
            planKey
        });

        res.json({ success: true, data: result });
    } catch (error) {
        handleError(res, error);
    }
};

exports.cancelSubscription = async (req, res) => {
    try {
        const subscription = await subscriptionService.cancelSubscription(req.user._id);
        res.json({
            success: true,
            message: 'Subscription cancellation scheduled for the end of the billing period',
            data: { subscription }
        });
    } catch (error) {
        handleError(res, error);
    }
};

exports.resumeSubscription = async (req, res) => {
    try {
        const subscription = await subscriptionService.resumeSubscription(req.user._id);
        res.json({
            success: true,
            message: 'Subscription renewal resumed',
            data: { subscription }
        });
    } catch (error) {
        handleError(res, error);
    }
};

exports.retryFailedPayment = async (req, res) => {
    try {
        const result = await subscriptionService.retryFailedPayment(req.user._id);
        res.json({
            success: true,
            data: result
        });
    } catch (error) {
        handleError(res, error);
    }
};

exports.getInvoices = async (req, res) => {
    try {
        const invoices = await subscriptionService.getInvoicesForUser(req.user._id);
        res.json({
            success: true,
            count: invoices.length,
            data: invoices
        });
    } catch (error) {
        handleError(res, error);
    }
};

exports.getInvoiceDownload = async (req, res) => {
    try {
        const invoice = await SubscriptionInvoice.findOne({
            _id: req.params.invoiceId,
            userId: req.user._id
        }).lean();

        if (!invoice) {
            return res.status(404).json({ success: false, message: 'Invoice not found' });
        }

        res.json({
            success: true,
            data: {
                invoicePdf: invoice.invoicePdf,
                hostedInvoiceUrl: invoice.hostedInvoiceUrl
            }
        });
    } catch (error) {
        handleError(res, error);
    }
};

exports.getCheckoutSession = async (req, res) => {
    try {
        const session = await stripeService.retrieveCheckoutSession(req.params.sessionId);
        if (session.client_reference_id !== req.user._id.toString()) {
            return res.status(403).json({ success: false, message: 'Checkout session does not belong to this user' });
        }

        const subscription = await VenueSubscription.findOne({ userId: req.user._id }).lean();
        res.json({
            success: true,
            data: {
                session: {
                    id: session.id,
                    status: session.status,
                    paymentStatus: session.payment_status,
                    customer: session.customer?.id || session.customer,
                    subscription: session.subscription?.id || session.subscription
                },
                subscription
            }
        });
    } catch (error) {
        handleError(res, error);
    }
};

exports.createCustomerPortal = async (req, res) => {
    try {
        const session = await subscriptionService.createCustomerPortal({
            userId: req.user._id,
            returnPath: req.body.returnPath || '/dashboard/subscription-plans'
        });

        res.json({
            success: true,
            data: { url: session.url }
        });
    } catch (error) {
        handleError(res, error);
    }
};
