const mongoose = require('mongoose');

const auditLogSchema = new mongoose.Schema(
    {
        inquiry: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Inquiry',
            index: true
        },
        actorType: {
            type: String,
            enum: ['admin', 'partner', 'client', 'system'],
            required: true,
            index: true
        },
        actor: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'VenuePartner'
        },
        action: {
            type: String,
            required: true,
            index: true
        },
        metadata: {
            type: mongoose.Schema.Types.Mixed,
            default: {}
        },
        ip: String,
        userAgent: String
    },
    { timestamps: true }
);

module.exports = mongoose.model('AuditLog', auditLogSchema);
