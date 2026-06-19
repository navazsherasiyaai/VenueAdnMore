const Stripe = require('stripe');
const VenueSubscription = require('../models/VenueSubscription');
const { requirePlan } = require('../config/subscriptionPlans');

let stripeClient;

const getStripe = () => {
    if (!process.env.STRIPE_SECRET_KEY) {
        const error = new Error('STRIPE_SECRET_KEY is not configured');
        error.status = 500;
        throw error;
    }

    if (!stripeClient) {
        stripeClient = new Stripe(process.env.STRIPE_SECRET_KEY, {
            apiVersion: process.env.STRIPE_API_VERSION || undefined
        });
    }

    return stripeClient;
};

const getFrontendUrl = () => (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/$/, '');

const parseCsv = (value) => String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

const ensureStripeCustomer = async (user) => {
    const stripe = getStripe();
    const existingSubscription = await VenueSubscription.findOne({ userId: user._id }).lean();

    if (existingSubscription?.stripeCustomerId) {
        try {
            await stripe.customers.retrieve(existingSubscription.stripeCustomerId);
            return existingSubscription.stripeCustomerId;
        } catch (error) {
            if (error?.statusCode !== 404) throw error;
        }
    }

    const customer = await stripe.customers.create({
        email: user.email,
        name: user.name,
        phone: `${user.phoneCode || ''}${user.phoneNumber || ''}`.trim() || undefined,
        metadata: {
            userId: user._id.toString(),
            venueName: user.venueName || ''
        }
    });

    return customer.id;
};

const buildCheckoutSessionParams = ({ user, customerId, plan }) => {
    const frontendUrl = getFrontendUrl();
    const params = {
        mode: 'subscription',
        customer: customerId,
        client_reference_id: user._id.toString(),
        line_items: [{ price: plan.stripePriceId, quantity: 1 }],
        success_url: `${frontendUrl}/dashboard/subscription/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${frontendUrl}/dashboard/subscription/cancel?plan=${plan.key}`,
        allow_promotion_codes: true,
        billing_address_collection: 'auto',
        payment_method_collection: 'always',
        customer_update: {
            address: 'auto',
            name: 'auto'
        },
        metadata: {
            userId: user._id.toString(),
            planKey: plan.key,
            planName: plan.name
        },
        subscription_data: {
            metadata: {
                userId: user._id.toString(),
                planKey: plan.key,
                planName: plan.name
            }
            // Note: Stripe automatically creates and finalizes invoices for subscriptions.
            // No extra config needed — invoice.payment_succeeded fires after checkout is complete.
        }

    };

    // If specific payment method types are set, use them.
    // Otherwise use a Payment Method Configuration (if set) or fall back to
    // letting the Stripe Dashboard control which methods appear.
    // DO NOT set payment_method_types = ['card'] — that blocks Apple Pay, Google Pay, Link, etc.
    const paymentMethodTypes = parseCsv(process.env.STRIPE_CHECKOUT_PAYMENT_METHOD_TYPES);
    if (paymentMethodTypes.length > 0) {
        // Explicit override — use with caution, this disables automatic method selection
        params.payment_method_types = paymentMethodTypes;
    } else if (process.env.STRIPE_PAYMENT_METHOD_CONFIGURATION_ID) {
        // Use a custom Payment Method Configuration from Stripe Dashboard
        params.payment_method_configuration = process.env.STRIPE_PAYMENT_METHOD_CONFIGURATION_ID;
    }
    // If neither is set → Stripe Checkout auto-shows all methods enabled in your Dashboard
    // (Cards, Apple Pay, Google Pay, Link, Tabby, Tamara, Bank Transfers, etc.)

    if (process.env.STRIPE_AUTOMATIC_TAX === 'true') {
        params.automatic_tax = { enabled: true };
    }

    if (process.env.STRIPE_REQUIRE_TERMS === 'true') {
        params.consent_collection = { terms_of_service: 'required' };
    }

    return params;
};

const createSubscriptionCheckoutSession = async ({ user, planKey }) => {
    const stripe = getStripe();
    const plan = requirePlan(planKey);
    const customerId = await ensureStripeCustomer(user);
    const params = buildCheckoutSessionParams({ user, customerId, plan });
    const session = await stripe.checkout.sessions.create(params);

    await VenueSubscription.findOneAndUpdate(
        { userId: user._id },
        {
            $set: {
                userId: user._id,
                stripeCustomerId: customerId,
                stripePriceId: plan.stripePriceId,
                planKey: plan.key,
                planName: plan.name,
                monthlyPrice: plan.monthlyPrice,
                currency: plan.currency.toUpperCase(),
                status: 'pending_checkout',
                metadata: {
                    checkoutSessionId: session.id
                }
            }
        },
        { upsert: true, new: true, runValidators: true }
    );

    return {
        sessionId: session.id,
        checkoutUrl: session.url,
        plan
    };
};

const retrieveCheckoutSession = (sessionId) => getStripe().checkout.sessions.retrieve(sessionId, {
    expand: ['subscription', 'customer']
});

const retrieveSubscription = (subscriptionId) => getStripe().subscriptions.retrieve(subscriptionId, {
    expand: [
        'default_payment_method',
        'latest_invoice',
        'latest_invoice.payment_intent',
        'latest_invoice.payment_intent.payment_method',
        'items.data.price'
    ]
});

const retrieveInvoice = (invoiceId) => getStripe().invoices.retrieve(invoiceId, {
    expand: ['payment_intent', 'payment_intent.payment_method', 'subscription']
});

const updateSubscriptionPrice = async ({ stripeSubscriptionId, planKey, userId }) => {
    const stripe = getStripe();
    const plan = requirePlan(planKey);
    const current = await stripe.subscriptions.retrieve(stripeSubscriptionId, {
        expand: ['items.data.price']
    });
    const subscriptionItem = current.items?.data?.[0];

    if (!subscriptionItem?.id) {
        const error = new Error('Stripe subscription has no billable subscription item');
        error.status = 409;
        throw error;
    }

    const updated = await stripe.subscriptions.update(stripeSubscriptionId, {
        cancel_at_period_end: false,
        items: [{ id: subscriptionItem.id, price: plan.stripePriceId }],
        metadata: {
            ...(current.metadata || {}),
            userId: String(userId),
            planKey: plan.key,
            planName: plan.name
        },
        payment_behavior: 'allow_incomplete',
        proration_behavior: 'always_invoice'
    });

    return retrieveSubscription(updated.id);
};

const cancelSubscriptionAtPeriodEnd = async (stripeSubscriptionId) => {
    const updated = await getStripe().subscriptions.update(stripeSubscriptionId, {
        cancel_at_period_end: true
    });
    return retrieveSubscription(updated.id);
};

const resumeSubscription = async (stripeSubscriptionId) => {
    const updated = await getStripe().subscriptions.update(stripeSubscriptionId, {
        cancel_at_period_end: false
    });
    return retrieveSubscription(updated.id);
};

const retryLatestInvoice = async (stripeSubscriptionId) => {
    const stripe = getStripe();
    const subscription = await stripe.subscriptions.retrieve(stripeSubscriptionId, {
        expand: ['latest_invoice']
    });
    const latestInvoice = subscription.latest_invoice;
    const invoiceId = typeof latestInvoice === 'string' ? latestInvoice : latestInvoice?.id;

    if (!invoiceId) {
        const error = new Error('No invoice is available for retry');
        error.status = 404;
        throw error;
    }

    const invoice = typeof latestInvoice === 'string'
        ? await retrieveInvoice(invoiceId)
        : latestInvoice;

    if (invoice.hosted_invoice_url) {
        return invoice;
    }

    return stripe.invoices.pay(invoiceId);
};

const listCustomerInvoices = async ({ stripeCustomerId, stripeSubscriptionId, limit = 24 }) => {
    const params = {
        customer: stripeCustomerId,
        limit
    };

    if (stripeSubscriptionId) {
        params.subscription = stripeSubscriptionId;
    }

    return getStripe().invoices.list(params);
};

const createBillingPortalSession = async ({ stripeCustomerId, returnPath = '/dashboard/subscription-plans' }) => {
    const returnUrl = `${getFrontendUrl()}${returnPath.startsWith('/') ? returnPath : `/${returnPath}`}`;
    return getStripe().billingPortal.sessions.create({
        customer: stripeCustomerId,
        return_url: returnUrl
    });
};

module.exports = {
    cancelSubscriptionAtPeriodEnd,
    createBillingPortalSession,
    createSubscriptionCheckoutSession,
    ensureStripeCustomer,
    getStripe,
    listCustomerInvoices,
    retrieveCheckoutSession,
    retrieveInvoice,
    retrieveSubscription,
    retryLatestInvoice,
    resumeSubscription,
    updateSubscriptionPrice
};
