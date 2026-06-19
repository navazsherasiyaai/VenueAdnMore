const mongoose = require('mongoose');

const notificationSchema = new mongoose.Schema(
    {
        recipientType: {
            type: String,
            enum: ['admin', 'partner'],
            required: true,
            index: true
        },
        recipient: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'VenuePartner',
            index: true
        },
        inquiry: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Inquiry',
            index: true
        },
        title: String,
        body: String,
        channel: {
            type: String,
            enum: ['dashboard', 'email'],
            default: 'dashboard'
        },
        readAt: Date
    },
    { timestamps: true }
);

module.exports = mongoose.model('Notification', notificationSchema);
