const SUBSCRIPTION_PLANS = {
    starter: {
        key: 'starter',
        name: 'Starter Plan',
        monthlyPrice: 199,
        currency: 'aed',
        interval: 'month',
        stripePriceEnv: 'STRIPE_STARTER_PRICE_ID',
        features: ['1 Property Listing', 'Basic Analytics', 'Email Support'],
        limits: {
            propertyListings: 1,
            analytics: 'basic',
            support: 'email'
        }
    },
    premium: {
        key: 'premium',
        name: 'Premium Plan',
        monthlyPrice: 499,
        currency: 'aed',
        interval: 'month',
        stripePriceEnv: 'STRIPE_PREMIUM_PRICE_ID',
        features: ['Up to 5 Properties', 'Advanced Analytics', 'Priority Inquiries', 'Featured Placement', '24/7 Support'],
        limits: {
            propertyListings: 5,
            analytics: 'advanced',
            priorityInquiries: true,
            featuredPlacement: true,
            support: '24/7'
        },
        popular: true
    },
    enterprise: {
        key: 'enterprise',
        name: 'Enterprise Plan',
        monthlyPrice: 1299,
        currency: 'aed',
        interval: 'month',
        stripePriceEnv: 'STRIPE_ENTERPRISE_PRICE_ID',
        features: ['Unlimited Properties', 'Dedicated Account Manager', 'Custom Branding', 'API Access', 'SLA Guarantees'],
        limits: {
            propertyListings: 'unlimited',
            accountManager: true,
            customBranding: true,
            apiAccess: true,
            sla: true
        }
    }
};

const normalizePlanKey = (planKey) => String(planKey || '').trim().toLowerCase();

const withStripePrice = (plan) => ({
    ...plan,
    stripePriceId: process.env[plan.stripePriceEnv] || ''
});

const isStripePriceConfigured = (priceId) => {
    if (!priceId) return false;
    // Must start with price_ and not be a placeholder
    return priceId.startsWith('price_') && !priceId.includes('replace_me');
};

const toPublicPlan = (plan) => {
    const configuredPlan = withStripePrice(plan);
    return {
        key: configuredPlan.key,
        name: configuredPlan.name,
        monthlyPrice: configuredPlan.monthlyPrice,
        currency: configuredPlan.currency.toUpperCase(),
        interval: configuredPlan.interval,
        features: configuredPlan.features,
        limits: configuredPlan.limits,
        popular: Boolean(configuredPlan.popular),
        stripePriceConfigured: isStripePriceConfigured(configuredPlan.stripePriceId)
    };
};

const getPlan = (planKey) => {
    const normalized = normalizePlanKey(planKey);
    const plan = SUBSCRIPTION_PLANS[normalized];
    return plan ? withStripePrice(plan) : null;
};

const requirePlan = (planKey) => {
    const plan = getPlan(planKey);
    if (!plan) {
        const error = new Error('Unknown subscription plan');
        error.status = 400;
        throw error;
    }

    if (!isStripePriceConfigured(plan.stripePriceId)) {
        const error = new Error(`${plan.stripePriceEnv} is not configured or has an invalid format. It must start with 'price_' and be a real Stripe Price ID.`);
        error.status = 500;
        throw error;
    }

    return plan;
};

const getPlanByStripePriceId = (stripePriceId) => {
    if (!stripePriceId) return null;
    return Object.values(SUBSCRIPTION_PLANS)
        .map(withStripePrice)
        .find((plan) => plan.stripePriceId === stripePriceId) || null;
};

const listPlans = () => Object.values(SUBSCRIPTION_PLANS).map(toPublicPlan);

module.exports = {
    SUBSCRIPTION_PLANS,
    getPlan,
    getPlanByStripePriceId,
    listPlans,
    normalizePlanKey,
    requirePlan
};
