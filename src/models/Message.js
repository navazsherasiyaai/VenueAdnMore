const mongoose = require('mongoose');

const messageSchema = new mongoose.Schema(
    {
        inquiry: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Inquiry',
            required: true,
            index: true
        },
        senderType: {
            type: String,
            enum: ['admin', 'partner', 'client', 'system'],
            required: true,
            index: true
        },
        sender: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'VenuePartner'
        },
        senderName: String,
        message: {
            type: String,
            trim: true
        },
        richText: String,
        attachments: [{
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Attachment'
        }],
        proposal: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Proposal'
        },
        readByClientAt: Date,
        readByPartnerAt: Date,
        readByAdminAt: Date
    },
    { timestamps: true }
);

module.exports = mongoose.model('Message', messageSchema);
