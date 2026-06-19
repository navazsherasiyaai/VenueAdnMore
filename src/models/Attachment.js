const mongoose = require('mongoose');

const attachmentSchema = new mongoose.Schema(
    {
        inquiry: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Inquiry',
            required: true,
            index: true
        },
        uploadedByType: {
            type: String,
            enum: ['admin', 'partner', 'client', 'system'],
            required: true
        },
        uploadedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'VenuePartner'
        },
        originalName: String,
        fileName: String,
        mimeType: String,
        size: Number,
        url: String,
        storageKey: String,
        kind: {
            type: String,
            enum: ['message', 'proposal', 'booking', 'other'],
            default: 'message'
        }
    },
    { timestamps: true }
);

module.exports = mongoose.model('Attachment', attachmentSchema);
