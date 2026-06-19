const Inquiry = require('../models/Inquiry');
const { recordAudit } = require('./communicationProtectionService');

const markStalledNegotiations = async () => {
    const cutoff = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const inquiries = await Inquiry.find({
        status: { $in: ['Replied', 'Negotiation'] },
        lastPartnerMessageAt: { $lte: cutoff }
    });

    for (const inquiry of inquiries) {
        if (inquiry.lastClientMessageAt && inquiry.lastClientMessageAt > inquiry.lastPartnerMessageAt) {
            continue;
        }
        const previousStatus = inquiry.status;
        inquiry.status = 'Follow-up Needed';
        await inquiry.save();
        await recordAudit({
            inquiry: inquiry._id,
            actorType: 'system',
            action: 'inquiry.follow_up_needed',
            metadata: { previousStatus, status: inquiry.status }
        });
    }
};

const startStatusAutomationWorker = () => {
    markStalledNegotiations().catch((error) => console.error('Status automation failed:', error.message));
    return setInterval(() => {
        markStalledNegotiations().catch((error) => console.error('Status automation failed:', error.message));
    }, 15 * 60 * 1000);
};

module.exports = { markStalledNegotiations, startStatusAutomationWorker };
