const mongoose = require('mongoose');

const invoicePaymentMethodSchema = new mongoose.Schema({
    type: { type: String, default: '' },
    brand: { type: String, default: '' },
    last4: { type: String, default: '' },
    wallet: { type: String, default: '' }
}, { _id: false });

const subscriptionInvoiceSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'VenuePartner',
        required: true,
        index: true
    },
    venueSubscriptionId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'VenueSubscription',
        index: true
    },
    stripeCustomerId: {
        type: String,
        required: true,
        index: true
    },
    stripeSubscriptionId: {
        type: String,
        index: true
    },
    stripeInvoiceId: {
        type: String,
        required: true,
        unique: true,
        index: true
    },
    stripePaymentIntentId: String,
    invoiceNumber: String,
    hostedInvoiceUrl: String,
    invoicePdf: String,
    status: {
        type: String,
        required: true,
        index: true
    },
    billingReason: String,
    currency: {
        type: String,
        default: 'AED',
        uppercase: true
    },
    amountDue: {
        type: Number,
        default: 0
    },
    amountPaid: {
        type: Number,
        default: 0
    },
    amountRemaining: {
        type: Number,
        default: 0
    },
    attempted: {
        type: Boolean,
        default: false
    },
    attemptCount: {
        type: Number,
        default: 0
    },
    paidAt: Date,
    periodStart: Date,
    periodEnd: Date,
    failureReason: String,
    paymentMethod: invoicePaymentMethodSchema,
    emailSentAt: Date,
    failureEmailSentAt: Date
}, {
    timestamps: true
});

subscriptionInvoiceSchema.index({ createdAt: -1 });
subscriptionInvoiceSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('SubscriptionInvoice', subscriptionInvoiceSchema);
