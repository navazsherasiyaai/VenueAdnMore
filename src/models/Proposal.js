const mongoose = require('mongoose');

const sourceFileSchema = new mongoose.Schema(
    {
        role: {
            type: String,
            enum: ['details', 'template'],
            default: 'details'
        },
        originalName: String,
        mimeType: String,
        size: Number,
        parsedChars: {
            type: Number,
            default: 0
        },
        status: {
            type: String,
            enum: ['parsed', 'skipped', 'failed'],
            default: 'parsed'
        },
        message: String
    },
    { _id: false }
);

const proposalSectionSchema = new mongoose.Schema(
    {
        key: String,
        title: String,
        body: String,
        items: {
            type: [String],
            default: []
        }
    },
    { _id: false }
);

const lineItemSchema = new mongoose.Schema(
    {
        description: String,
        quantity: {
            type: Number,
            default: 1
        },
        unitPrice: {
            type: Number,
            default: 0
        },
        total: {
            type: Number,
            default: 0
        }
    },
    { _id: false }
);

const proposalSchema = new mongoose.Schema(
    {
        venuePartner: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'VenuePartner',
            required: true,
            index: true
        },
        inquiry: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Inquiry',
            index: true
        },
        title: {
            type: String,
            required: true,
            trim: true
        },
        status: {
            type: String,
            enum: ['draft', 'generated', 'sent', 'opened', 'viewed', 'accepted', 'rejected', 'archived'],
            default: 'generated',
            index: true
        },
        sentAt: Date,
        openedAt: Date,
        viewedAt: Date,
        acceptedAt: Date,
        rejectedAt: Date,
        publicUrl: String,
        pdfUrl: String,
        templateKey: {
            type: String,
            default: 'executive_event'
        },
        templateLabel: {
            type: String,
            default: 'Executive Event Proposal'
        },
        templateMode: {
            type: String,
            enum: ['built_in', 'custom_upload'],
            default: 'built_in'
        },
        clientName: String,
        clientCompany: String,
        eventName: String,
        eventType: String,
        eventDate: String,
        venueName: String,
        manualDetails: {
            type: mongoose.Schema.Types.Mixed,
            default: {}
        },
        extractedDetails: {
            type: mongoose.Schema.Types.Mixed,
            default: {}
        },
        sections: {
            type: [proposalSectionSchema],
            default: []
        },
        lineItems: {
            type: [lineItemSchema],
            default: []
        },
        totals: {
            subtotal: { type: Number, default: 0 },
            discount: { type: Number, default: 0 },
            tax: { type: Number, default: 0 },
            total: { type: Number, default: 0 },
            currency: { type: String, default: 'AED' }
        },
        emailSubject: String,
        emailBody: String,
        assumptions: {
            type: [String],
            default: []
        },
        nextSteps: {
            type: [String],
            default: []
        },
        html: String,
        plainText: String,
        images: {
            type: [{
                url: String,
                caption: String
            }],
            default: []
        },
        sourceFiles: {
            type: [sourceFileSchema],
            default: []
        },
        aiMeta: {
            provider: String,
            model: String,
            confidence: Number,
            warnings: {
                type: [String],
                default: []
            }
        }
    },
    { timestamps: true }
);

module.exports = mongoose.model('Proposal', proposalSchema);
