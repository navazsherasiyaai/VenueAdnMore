const mongoose = require('mongoose');

const bookingSchema = new mongoose.Schema({
    inquiry: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Inquiry',
        index: true
    },
    proposal: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Proposal'
    },
    customerName: {
        type: String,
        required: [true, 'Please add customer name']
    },
    customerEmail: {
        type: String,
        required: [true, 'Please add customer email']
    },
    customerPhone: {
        type: String,
        required: [true, 'Please add customer phone']
    },
    customerCompany: String,
    customerDesignation: String,
    venueId: {
        type: mongoose.Schema.ObjectId,
        ref: 'VenuePartner',
        required: true
    },
    eventDate: {
        type: Date,
        required: [true, 'Please add event date']
    },
    guestCount: {
        type: Number,
        required: [true, 'Please add guest count']
    },
    eventType: {
        type: String,
        required: [true, 'Please add event type']
    },
    status: {
        type: String,
        enum: ['pending', 'confirmed', 'cancelled', 'completed'],
        default: 'confirmed'
    },
    commission: {
        eligible: {
            type: Boolean,
            default: true
        },
        rate: {
            type: Number,
            default: 0.1
        },
        amount: {
            type: Number,
            default: 0
        },
        currency: {
            type: String,
            default: 'AED'
        }
    },
    confirmedAt: Date,
    completedAt: Date,
    message: String,
    createdAt: {
        type: Date,
        default: Date.now
    }
});

module.exports = mongoose.model('Booking', bookingSchema);
