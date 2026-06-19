const mongoose = require('mongoose');

const paymentMethodSchema = new mongoose.Schema({
    type: { type: String, default: '' },
    brand: { type: String, default: '' },
    last4: { type: String, default: '' },
    wallet: { type: String, default: '' },
    bankName: { type: String, default: '' },
    expMonth: Number,
    expYear: Number
}, { _id: false });

const venueSubscriptionSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'VenuePartner',
        required: true,
        unique: true,
        index: true
    },
    stripeCustomerId: {
        type: String,
        required: true,
        index: true
    },
    stripeSubscriptionId: {
        type: String,
        unique: true,
        sparse: true,
        index: true
    },
    stripePriceId: {
        type: String,
        required: true,
        index: true
    },
    planKey: {
        type: String,
        required: true,
        enum: ['starter', 'premium', 'enterprise', 'custom']
    },
    planName: {
        type: String,
        required: true
    },
    monthlyPrice: {
        type: Number,
        required: true,
        min: 0
    },
    currency: {
        type: String,
        required: true,
        default: 'AED',
        uppercase: true
    },
    status: {
        type: String,
        required: true,
        default: 'pending_checkout',
        enum: [
            'pending_checkout',
            'incomplete',
            'incomplete_expired',
            'trialing',
            'active',
            'past_due',
            'canceled',
            'unpaid',
            'paused'
        ],
        index: true
    },
    startDate: Date,
    endDate: Date,
    renewalDate: Date,
    currentPeriodStart: Date,
    currentPeriodEnd: Date,
    cancelAt: Date,
    canceledAt: Date,
    cancelAtPeriodEnd: {
        type: Boolean,
        default: false
    },
    paymentMethod: paymentMethodSchema,
    latestInvoiceId: String,
    hostedInvoiceUrl: String,
    latestInvoicePdf: String,
    failureCount: {
        type: Number,
        default: 0
    },
    lastPaymentError: {
        type: String,
        default: ''
    },
    confirmationEmailSentAt: Date,
    metadata: {
        type: Map,
        of: String,
        default: {}
    }
}, {
    timestamps: true
});

venueSubscriptionSchema.index({ status: 1, planKey: 1 });
venueSubscriptionSchema.index({ createdAt: -1 });

module.exports = mongoose.model('VenueSubscription', venueSubscriptionSchema);
