const stripeService = require('../services/stripeService');
const subscriptionService = require('../services/subscriptionService');

exports.handleStripeWebhook = async (req, res) => {
    const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET;

    if (!endpointSecret) {
        return res.status(500).json({
            success: false,
            message: 'STRIPE_WEBHOOK_SECRET is not configured'
        });
    }

    const signature = req.headers['stripe-signature'];
    let event;

    try {
        event = stripeService.getStripe().webhooks.constructEvent(req.body, signature, endpointSecret);
    } catch (error) {
        console.error('Stripe webhook signature verification failed:', error.message);
        return res.status(400).send(`Webhook Error: ${error.message}`);
    }

    try {
        switch (event.type) {
            case 'checkout.session.completed':
                await subscriptionService.handleCheckoutSessionCompleted(event.data.object);
                break;
            case 'customer.subscription.created':
            case 'customer.subscription.updated':
                await subscriptionService.handleSubscriptionUpdated(event.data.object);
                break;
            case 'customer.subscription.deleted':
                await subscriptionService.handleSubscriptionDeleted(event.data.object);
                break;
            // Invoice lifecycle — fires in order: created → finalized → payment_succeeded / payment_failed
            case 'invoice.created':
            case 'invoice.finalized':
            case 'invoice.paid':
            case 'invoice.payment_succeeded':
                await subscriptionService.handleInvoicePaymentSucceeded(event.data.object);
                break;
            case 'invoice.payment_failed':
                await subscriptionService.handleInvoicePaymentFailed(event.data.object);
                break;
            default:
                // Unhandled event type — no action needed
                break;
        }

        res.json({ received: true });
    } catch (error) {
        console.error(`Stripe webhook handler failed for ${event.type}:`, error);
        res.status(500).json({
            success: false,
            message: 'Webhook handler failed'
        });
    }
};
