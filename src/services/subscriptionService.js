const VenuePartner = require('../models/VenuePartner');
const VenueSubscription = require('../models/VenueSubscription');
const SubscriptionInvoice = require('../models/SubscriptionInvoice');
const sendEmail = require('../utils/emailService');
const stripeService = require('./stripeService');
const { getPlanByStripePriceId, requirePlan } = require('../config/subscriptionPlans');

const ACTIVE_STATUSES = ['active', 'trialing'];

const toDate = (unixSeconds) => unixSeconds ? new Date(unixSeconds * 1000) : undefined;

const toMajorAmount = (amount) => Number(((amount || 0) / 100).toFixed(2));

const getStripeId = (value) => {
    if (!value) return '';
    if (typeof value === 'string') return value;
    return value.id || '';
};

const getSubscriptionIdFromInvoice = (invoice) => {
    return getStripeId(invoice.subscription)
        || invoice.subscription_details?.subscription
        || invoice.parent?.subscription_details?.subscription
        || '';
};

const getUserIdFromStripeObject = async ({ stripeSubscriptionId, stripeCustomerId, metadata = {} }) => {
    if (metadata.userId) return metadata.userId;

    const existing = await VenueSubscription.findOne({
        $or: [
            stripeSubscriptionId ? { stripeSubscriptionId } : null,
            stripeCustomerId ? { stripeCustomerId } : null
        ].filter(Boolean)
    }).lean();

    return existing?.userId || null;
};

const extractPaymentMethod = (source) => {
    const paymentMethod = typeof source === 'object' && source ? source : null;
    if (!paymentMethod) return undefined;

    if (paymentMethod.type === 'card' && paymentMethod.card) {
        return {
            type: 'card',
            brand: paymentMethod.card.brand || '',
            last4: paymentMethod.card.last4 || '',
            wallet: paymentMethod.card.wallet?.type || '',
            expMonth: paymentMethod.card.exp_month,
            expYear: paymentMethod.card.exp_year
        };
    }

    if (paymentMethod.type === 'link') {
        return { type: 'link', brand: 'Link' };
    }

    if (paymentMethod.type === 'customer_balance') {
        return { type: 'bank_transfer', brand: 'Bank transfer' };
    }

    return {
        type: paymentMethod.type || '',
        brand: paymentMethod.type || ''
    };
};

const getPaymentMethodFromSubscription = (subscription) => {
    const direct = extractPaymentMethod(subscription.default_payment_method);
    if (direct) return direct;

    const invoicePaymentMethod = subscription.latest_invoice?.payment_intent?.payment_method;
    return extractPaymentMethod(invoicePaymentMethod);
};

const resolvePlanDetails = (subscription) => {
    const price = subscription.items?.data?.[0]?.price || {};
    const configuredPlan = getPlanByStripePriceId(price.id) || null;

    if (configuredPlan) {
        return {
            planKey: configuredPlan.key,
            planName: configuredPlan.name,
            monthlyPrice: configuredPlan.monthlyPrice,
            currency: configuredPlan.currency.toUpperCase(),
            stripePriceId: configuredPlan.stripePriceId
        };
    }

    return {
        planKey: subscription.metadata?.planKey || 'custom',
        planName: subscription.metadata?.planName || price.nickname || 'Custom Plan',
        monthlyPrice: toMajorAmount(price.unit_amount),
        currency: String(price.currency || 'aed').toUpperCase(),
        stripePriceId: price.id || ''
    };
};

const syncSubscriptionFromStripe = async (stripeSubscriptionOrId) => {
    const stripeSubscriptionId = typeof stripeSubscriptionOrId === 'string'
        ? stripeSubscriptionOrId
        : stripeSubscriptionOrId.id;
    const subscription = await stripeService.retrieveSubscription(stripeSubscriptionId);
    const stripeCustomerId = getStripeId(subscription.customer);
    const userId = await getUserIdFromStripeObject({
        stripeSubscriptionId: subscription.id,
        stripeCustomerId,
        metadata: subscription.metadata || {}
    });

    if (!userId) {
        console.warn(`Unable to sync Stripe subscription ${subscription.id}: missing userId metadata`);
        return null;
    }

    const plan = resolvePlanDetails(subscription);
    const latestInvoice = typeof subscription.latest_invoice === 'object' ? subscription.latest_invoice : null;
    const currentPeriodEnd = toDate(subscription.current_period_end);
    const cancelAt = toDate(subscription.cancel_at);
    const canceledAt = toDate(subscription.canceled_at);

    const update = {
        userId,
        stripeCustomerId,
        stripeSubscriptionId: subscription.id,
        stripePriceId: plan.stripePriceId,
        planKey: plan.planKey,
        planName: plan.planName,
        monthlyPrice: plan.monthlyPrice,
        currency: plan.currency,
        status: subscription.status,
        startDate: toDate(subscription.start_date),
        endDate: subscription.status === 'canceled'
            ? (canceledAt || currentPeriodEnd || new Date())
            : (subscription.cancel_at_period_end ? currentPeriodEnd : undefined),
        renewalDate: subscription.cancel_at_period_end ? undefined : currentPeriodEnd,
        currentPeriodStart: toDate(subscription.current_period_start),
        currentPeriodEnd,
        cancelAt,
        canceledAt,
        cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
        paymentMethod: getPaymentMethodFromSubscription(subscription),
        latestInvoiceId: getStripeId(latestInvoice) || undefined,
        hostedInvoiceUrl: latestInvoice?.hosted_invoice_url || undefined,
        latestInvoicePdf: latestInvoice?.invoice_pdf || undefined,
        lastPaymentError: subscription.latest_invoice?.payment_intent?.last_payment_error?.message || ''
    };

    if (subscription.status !== 'past_due') {
        update.failureCount = 0;
    }

    return VenueSubscription.findOneAndUpdate(
        { userId },
        { $set: update },
        { new: true, upsert: true, runValidators: true }
    ).populate('userId', 'name email venueName phoneCode phoneNumber');
};

const upsertInvoiceFromStripe = async (stripeInvoiceOrId) => {
    const invoice = typeof stripeInvoiceOrId === 'string'
        ? await stripeService.retrieveInvoice(stripeInvoiceOrId)
        : stripeInvoiceOrId;
    const stripeCustomerId = getStripeId(invoice.customer);
    const stripeSubscriptionId = getSubscriptionIdFromInvoice(invoice);
    const userId = await getUserIdFromStripeObject({
        stripeSubscriptionId,
        stripeCustomerId,
        metadata: {
            ...(invoice.metadata || {}),
            ...(invoice.subscription_details?.metadata || {}),
            ...(invoice.parent?.subscription_details?.metadata || {})
        }
    });

    if (!userId) {
        console.warn(`Unable to sync Stripe invoice ${invoice.id}: missing userId metadata`);
        return null;
    }

    const subscription = await VenueSubscription.findOne({ userId });
    const paymentIntent = typeof invoice.payment_intent === 'object' ? invoice.payment_intent : null;
    const paymentMethod = extractPaymentMethod(paymentIntent?.payment_method);
    const linePeriod = invoice.lines?.data?.[0]?.period || {};
    const paidAt = invoice.status_transitions?.paid_at ? toDate(invoice.status_transitions.paid_at) : undefined;

    return SubscriptionInvoice.findOneAndUpdate(
        { stripeInvoiceId: invoice.id },
        {
            $set: {
                userId,
                venueSubscriptionId: subscription?._id,
                stripeCustomerId,
                stripeSubscriptionId,
                stripeInvoiceId: invoice.id,
                stripePaymentIntentId: getStripeId(paymentIntent),
                invoiceNumber: invoice.number || '',
                hostedInvoiceUrl: invoice.hosted_invoice_url || '',
                invoicePdf: invoice.invoice_pdf || '',
                status: invoice.status || 'draft',
                billingReason: invoice.billing_reason || '',
                currency: String(invoice.currency || 'aed').toUpperCase(),
                amountDue: toMajorAmount(invoice.amount_due),
                amountPaid: toMajorAmount(invoice.amount_paid),
                amountRemaining: toMajorAmount(invoice.amount_remaining),
                attempted: Boolean(invoice.attempted),
                attemptCount: invoice.attempt_count || 0,
                paidAt,
                periodStart: toDate(invoice.period_start || linePeriod.start),
                periodEnd: toDate(invoice.period_end || linePeriod.end),
                failureReason: paymentIntent?.last_payment_error?.message || '',
                paymentMethod
            }
        },
        { new: true, upsert: true, runValidators: true }
    );
};

const canSendEmail = () => process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS;

const sendSubscriptionConfirmation = async (subscriptionDoc, invoiceDoc) => {
    if (!subscriptionDoc || subscriptionDoc.confirmationEmailSentAt || !canSendEmail()) return;

    const user = subscriptionDoc.userId?.email
        ? subscriptionDoc.userId
        : await VenuePartner.findById(subscriptionDoc.userId);
    if (!user?.email) return;

    const invoiceLink = invoiceDoc?.hostedInvoiceUrl
        ? `<p style="margin:16px 0;"><a href="${invoiceDoc.hostedInvoiceUrl}" style="color:#0f4c81;">View invoice</a></p>`
        : '';

    try {
        await sendEmail({
            email: user.email,
            subject: `${subscriptionDoc.planName} is active`,
            html: `
                <div style="font-family:Arial,sans-serif;line-height:1.6;color:#111827;">
                    <h2>Your Venue & More subscription is active</h2>
                    <p>Hello ${user.name || 'there'},</p>
                    <p>Your ${subscriptionDoc.planName} subscription is now active at ${subscriptionDoc.currency} ${subscriptionDoc.monthlyPrice}/month.</p>
                    <p>Renewal date: ${subscriptionDoc.renewalDate ? subscriptionDoc.renewalDate.toDateString() : 'Pending confirmation'}</p>
                    ${invoiceLink}
                    <p>Thank you for partnering with Venue & More.</p>
                </div>
            `
        });

        await VenueSubscription.findByIdAndUpdate(subscriptionDoc._id, {
            confirmationEmailSentAt: new Date()
        });
    } catch (error) {
        console.error('Subscription confirmation email failed:', error.message);
    }
};

const sendPaymentFailureEmail = async (subscriptionDoc, invoiceDoc) => {
    if (!subscriptionDoc || !invoiceDoc || invoiceDoc.failureEmailSentAt || !canSendEmail()) return;

    const user = await VenuePartner.findById(subscriptionDoc.userId);
    if (!user?.email) return;

    try {
        await sendEmail({
            email: user.email,
            subject: 'Subscription payment failed',
            html: `
                <div style="font-family:Arial,sans-serif;line-height:1.6;color:#111827;">
                    <h2>Payment retry needed</h2>
                    <p>Hello ${user.name || 'there'},</p>
                    <p>We could not collect payment for your ${subscriptionDoc.planName} subscription.</p>
                    ${invoiceDoc.hostedInvoiceUrl ? `<p><a href="${invoiceDoc.hostedInvoiceUrl}" style="color:#0f4c81;">Retry payment</a></p>` : ''}
                    <p>Your subscription may become inactive if the invoice remains unpaid.</p>
                </div>
            `
        });

        await SubscriptionInvoice.findByIdAndUpdate(invoiceDoc._id, {
            failureEmailSentAt: new Date()
        });
    } catch (error) {
        console.error('Subscription failure email failed:', error.message);
    }
};

const handleCheckoutSessionCompleted = async (session) => {
    if (session.mode !== 'subscription' || !session.subscription) return null;
    const subscriptionDoc = await syncSubscriptionFromStripe(getStripeId(session.subscription));
    return subscriptionDoc;
};

const handleSubscriptionUpdated = async (subscription) => {
    return syncSubscriptionFromStripe(subscription.id);
};

const handleSubscriptionDeleted = async (subscription) => {
    const synced = await syncSubscriptionFromStripe(subscription.id);
    if (!synced) return null;

    return VenueSubscription.findByIdAndUpdate(
        synced._id,
        {
            status: 'canceled',
            endDate: synced.endDate || new Date(),
            renewalDate: undefined,
            cancelAtPeriodEnd: false
        },
        { new: true }
    );
};

const handleInvoicePaymentSucceeded = async (invoice) => {
    const invoiceDoc = await upsertInvoiceFromStripe(invoice);
    const stripeSubscriptionId = getSubscriptionIdFromInvoice(invoice);
    const subscriptionDoc = stripeSubscriptionId ? await syncSubscriptionFromStripe(stripeSubscriptionId) : null;
    await sendSubscriptionConfirmation(subscriptionDoc, invoiceDoc);
    return invoiceDoc;
};

const handleInvoicePaymentFailed = async (invoice) => {
    const invoiceDoc = await upsertInvoiceFromStripe(invoice);
    const stripeSubscriptionId = getSubscriptionIdFromInvoice(invoice);
    const subscriptionDoc = stripeSubscriptionId ? await syncSubscriptionFromStripe(stripeSubscriptionId) : null;

    if (subscriptionDoc) {
        await VenueSubscription.findByIdAndUpdate(subscriptionDoc._id, {
            $inc: { failureCount: 1 },
            $set: {
                status: subscriptionDoc.status === 'active' ? 'past_due' : subscriptionDoc.status,
                lastPaymentError: invoiceDoc?.failureReason || 'Invoice payment failed',
                hostedInvoiceUrl: invoiceDoc?.hostedInvoiceUrl,
                latestInvoicePdf: invoiceDoc?.invoicePdf
            }
        });
    }

    await sendPaymentFailureEmail(subscriptionDoc, invoiceDoc);
    return invoiceDoc;
};

const getCurrentSubscription = async (userId) => {
    const subscription = await VenueSubscription.findOne({ userId })
        .populate('userId', 'name email venueName phoneCode phoneNumber')
        .lean();

    const invoices = subscription
        ? await SubscriptionInvoice.find({ userId }).sort('-createdAt').limit(12).lean()
        : [];

    return { subscription, invoices };
};

const createCheckoutForUser = async ({ user, planKey }) => {
    const current = await VenueSubscription.findOne({ userId: user._id }).lean();
    if (current?.status && ACTIVE_STATUSES.includes(current.status) && current.planKey === planKey && !current.cancelAtPeriodEnd) {
        const error = new Error('You are already subscribed to this plan');
        error.status = 409;
        throw error;
    }

    if (current?.status && ACTIVE_STATUSES.includes(current.status) && current.stripeSubscriptionId) {
        const error = new Error('Use the plan change endpoint for an active subscription');
        error.status = 409;
        throw error;
    }

    return stripeService.createSubscriptionCheckoutSession({ user, planKey });
};

const changePlan = async ({ userId, planKey }) => {
    const plan = requirePlan(planKey);
    const current = await VenueSubscription.findOne({ userId });

    if (!current || !ACTIVE_STATUSES.includes(current.status) || !current.stripeSubscriptionId) {
        const user = await VenuePartner.findById(userId);
        return {
            requiresCheckout: true,
            checkout: await stripeService.createSubscriptionCheckoutSession({ user, planKey })
        };
    }

    if (current.planKey === plan.key && !current.cancelAtPeriodEnd) {
        const error = new Error('You are already subscribed to this plan');
        error.status = 409;
        throw error;
    }

    const stripeSubscription = await stripeService.updateSubscriptionPrice({
        stripeSubscriptionId: current.stripeSubscriptionId,
        planKey,
        userId
    });
    const subscription = await syncSubscriptionFromStripe(stripeSubscription.id);
    const invoice = stripeSubscription.latest_invoice?.id
        ? await upsertInvoiceFromStripe(stripeSubscription.latest_invoice.id)
        : null;

    return {
        requiresCheckout: false,
        subscription,
        invoicePaymentUrl: invoice?.hostedInvoiceUrl || ''
    };
};

const cancelSubscription = async (userId) => {
    const current = await VenueSubscription.findOne({ userId });
    if (!current?.stripeSubscriptionId) {
        const error = new Error('No Stripe subscription was found');
        error.status = 404;
        throw error;
    }

    const stripeSubscription = await stripeService.cancelSubscriptionAtPeriodEnd(current.stripeSubscriptionId);
    return syncSubscriptionFromStripe(stripeSubscription.id);
};

const resumeSubscription = async (userId) => {
    const current = await VenueSubscription.findOne({ userId });
    if (!current?.stripeSubscriptionId) {
        const error = new Error('No Stripe subscription was found');
        error.status = 404;
        throw error;
    }

    const stripeSubscription = await stripeService.resumeSubscription(current.stripeSubscriptionId);
    return syncSubscriptionFromStripe(stripeSubscription.id);
};

const retryFailedPayment = async (userId) => {
    const current = await VenueSubscription.findOne({ userId });
    if (!current?.stripeSubscriptionId) {
        const error = new Error('No Stripe subscription was found');
        error.status = 404;
        throw error;
    }

    const invoice = await stripeService.retryLatestInvoice(current.stripeSubscriptionId);
    const invoiceDoc = await upsertInvoiceFromStripe(invoice.id);
    return {
        invoice: invoiceDoc,
        paymentUrl: invoice.hosted_invoice_url || invoiceDoc?.hostedInvoiceUrl || ''
    };
};

const getInvoicesForUser = async (userId) => {
    const current = await VenueSubscription.findOne({ userId }).lean();
    const localInvoices = await SubscriptionInvoice.find({ userId }).sort('-createdAt').limit(36).lean();

    if (!current?.stripeCustomerId) {
        return localInvoices;
    }

    try {
        const stripeInvoices = await stripeService.listCustomerInvoices({
            stripeCustomerId: current.stripeCustomerId,
            stripeSubscriptionId: current.stripeSubscriptionId
        });

        await Promise.all(stripeInvoices.data.map((invoice) => upsertInvoiceFromStripe(invoice)));
        return SubscriptionInvoice.find({ userId }).sort('-createdAt').limit(36).lean();
    } catch (error) {
        console.error('Stripe invoice list failed:', error.message);
        return localInvoices;
    }
};

const createCustomerPortal = async ({ userId, returnPath }) => {
    const current = await VenueSubscription.findOne({ userId }).lean();
    if (!current?.stripeCustomerId) {
        const error = new Error('No Stripe customer was found');
        error.status = 404;
        throw error;
    }

    return stripeService.createBillingPortalSession({
        stripeCustomerId: current.stripeCustomerId,
        returnPath
    });
};

module.exports = {
    ACTIVE_STATUSES,
    cancelSubscription,
    changePlan,
    createCheckoutForUser,
    createCustomerPortal,
    getCurrentSubscription,
    getInvoicesForUser,
    handleCheckoutSessionCompleted,
    handleInvoicePaymentFailed,
    handleInvoicePaymentSucceeded,
    handleSubscriptionDeleted,
    handleSubscriptionUpdated,
    retryFailedPayment,
    resumeSubscription,
    syncSubscriptionFromStripe,
    upsertInvoiceFromStripe
};
