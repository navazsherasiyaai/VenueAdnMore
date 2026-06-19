const mongoose = require('mongoose');

const statusValues = [
    'New Inquiry',
    'New',
    'Replied',
    'Negotiation',
    'Follow-up Needed',
    'Proposal Accepted',
    'Booked',
    'Event Completed',
    'Closed'
];

const inquirySchema = new mongoose.Schema({
    inquiryCode: {
        type: String,
        unique: true,
        sparse: true,
        index: true
    },
    publicToken: {
        type: String,
        unique: true,
        sparse: true,
        index: true
    },
    publicTokenExpiresAt: Date,
    bookingConfirmedAt: Date,
    contactReveal: {
        revealed: {
            type: Boolean,
            default: false
        },
        revealedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'VenuePartner'
        },
        revealedAt: Date
    },
    firstPartnerResponseAt: Date,
    lastClientMessageAt: Date,
    lastPartnerMessageAt: Date,
    lastMessageAt: Date,
    proposalCount: {
        type: Number,
        default: 0
    },
    acceptedProposal: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Proposal'
    },
    property: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Property',
        required: [true, 'Property is required']
    },
    venue: {
        type: String,
        required: [true, 'Venue is required']
    },
    eventDate: {
        type: Date,
        required: [true, 'Event date is required']
    },
    dateFlexible: {
        type: Boolean,
        default: false
    },
    attendees: {
        type: Number,
        required: [true, 'Number of attendees is required']
    },
    eventType: {
        type: String,
        required: [true, 'Event type is required']
    },
    eventSubType: {
        type: String
    },
    setupType: {
        type: String
    },
    budget: {
        type: Number,
        required: [true, 'Budget is required']
    },
    budgetCurrency: {
        type: String,
        default: 'AED'
    },
    notes: {
        type: String
    },
    infoType: {
        type: String,
        enum: ['Company', 'Individual'],
        default: 'Company'
    },
    companyName: {
        type: String
    },
    fullName: {
        type: String,
        required: [true, 'Full name is required']
    },
    email: {
        type: String,
        required: [true, 'Email is required']
    },
    phone: {
        type: String,
        required: [true, 'Phone number is required']
    },
    commMethods: [String],
    status: {
        type: String,
        enum: statusValues,
        default: 'New Inquiry'
    },
    reminderWorkflow: {
        enabled: {
            type: Boolean,
            default: true
        },
        scenario: {
            type: String,
            enum: ['within_24_hours', 'within_3_days', 'within_7_days', 'none'],
            default: 'none'
        },
        totalReminders: {
            type: Number,
            default: 0
        },
        nextReminderAt: Date,
        completed: {
            type: Boolean,
            default: false
        },
        completedAt: Date,
        stoppedReason: String,
        lastError: String,
        sent: [{
            sequence: Number,
            audience: String,
            recipients: [String],
            sentAt: Date
        }]
    },
    aiConversation: [
        {
            role: String,
            text: String,
            timestamp: { type: Date, default: Date.now }
        }
    ],
    createdAt: {
        type: Date,
        default: Date.now
    }
});

inquirySchema.pre('validate', function ensureDefaults() {
    if (this.status === 'New') this.status = 'New Inquiry';
});

module.exports = mongoose.model('Inquiry', inquirySchema);
