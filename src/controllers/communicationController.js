const Booking = require('../models/Booking');
const Inquiry = require('../models/Inquiry');
const Message = require('../models/Message');
const Proposal = require('../models/Proposal');
const Property = require('../models/Property');
const Attachment = require('../models/Attachment');
const sendEmail = require('../utils/emailService');
const AuditLog = require('../models/AuditLog');
const {
    canRevealContact,
    createNotification,
    findPublicInquiry,
    recordAudit,
    sanitizeInquiryForRole,
    transitionInquiry
} = require('../services/communicationProtectionService');

const emitInquiryEvent = (req, inquiryId, event, payload) => {
    const io = req.app.get('io');
    if (io) io.to(`inquiry:${inquiryId}`).emit(event, payload);
};

const requirePartnerInquiry = async (req, inquiryId) => {
    const inquiry = await Inquiry.findById(inquiryId).populate('property', 'propertyName partner');
    if (!inquiry) return null;
    if (req.user.role === 'admin') return inquiry;
    if (inquiry.property?.partner?.toString() !== req.user._id.toString()) return false;
    return inquiry;
};

const listMessages = async (inquiryId) =>
    Message.find({ inquiry: inquiryId })
        .populate('attachments')
        .populate('proposal', 'title status totals pdfUrl html sentAt openedAt viewedAt acceptedAt rejectedAt')
        .sort('createdAt');

exports.getThread = async (req, res) => {
    try {
        const inquiry = await requirePartnerInquiry(req, req.params.id);
        if (!inquiry) return res.status(404).json({ success: false, message: 'Inquiry not found' });
        if (inquiry === false) return res.status(403).json({ success: false, message: 'Not allowed' });

        const [messages, proposals, bookings, audit] = await Promise.all([
            listMessages(inquiry._id),
            Proposal.find({ inquiry: inquiry._id }).sort('-createdAt'),
            Booking.find({ inquiry: inquiry._id }).sort('-createdAt'),
            req.user.role === 'admin' ? AuditLog.find({ inquiry: inquiry._id }).sort('-createdAt').limit(100) : []
        ]);

        res.json({
            success: true,
            data: {
                inquiry: sanitizeInquiryForRole(inquiry, req.user.role),
                messages,
                proposals,
                bookings,
                audit,
                contactRevealAllowed: canRevealContact(inquiry)
            }
        });
    } catch (error) {
        console.error('getThread Error:', error);
        res.status(400).json({ success: false, message: error.message });
    }
};

exports.sendMessage = async (req, res) => {
    try {
        const inquiry = await requirePartnerInquiry(req, req.params.id);
        if (!inquiry) return res.status(404).json({ success: false, message: 'Inquiry not found' });
        if (inquiry === false) return res.status(403).json({ success: false, message: 'Not allowed' });

        const senderType = req.user.role === 'admin' ? 'admin' : 'partner';
        const message = await Message.create({
            inquiry: inquiry._id,
            senderType,
            sender: req.user._id,
            senderName: req.user.name,
            message: req.body.message,
            richText: req.body.richText
        });

        inquiry.lastMessageAt = message.createdAt;
        if (senderType === 'partner') {
            inquiry.lastPartnerMessageAt = message.createdAt;
            if (!inquiry.firstPartnerResponseAt) inquiry.firstPartnerResponseAt = message.createdAt;
            if (inquiry.status === 'New Inquiry' || inquiry.status === 'New') inquiry.status = 'Replied';
        }
        await inquiry.save();

        await recordAudit({
            inquiry: inquiry._id,
            actorType: senderType,
            actor: req.user._id,
            action: 'message.sent',
            metadata: { messageId: message._id },
            req
        });

        await sendEmail({
            email: inquiry.email,
            subject: `New message for inquiry ${inquiry.inquiryCode || inquiry._id}`,
            html: `<p>You have a new message from ${inquiry.venue}. Open your secure inquiry page to reply.</p><p><a href="${process.env.FRONTEND_URL}/inquiry/${inquiry.publicToken}">View inquiry</a></p>`
        }).catch((error) => console.error('Message email failed:', error.message));

        emitInquiryEvent(req, inquiry._id, 'message:new', message);
        res.status(201).json({ success: true, data: message });
    } catch (error) {
        res.status(400).json({ success: false, message: error.message });
    }
};

exports.createProposalForInquiry = async (req, res) => {
    try {
        const inquiry = await requirePartnerInquiry(req, req.params.id);
        if (!inquiry) return res.status(404).json({ success: false, message: 'Inquiry not found' });
        if (inquiry === false) return res.status(403).json({ success: false, message: 'Not allowed' });

        const proposal = await Proposal.create({
            venuePartner: req.user._id,
            inquiry: inquiry._id,
            title: req.body.title || `Proposal for ${inquiry.eventType}`,
            status: 'sent',
            clientName: inquiry.fullName,
            clientCompany: inquiry.companyName,
            eventType: inquiry.eventType,
            eventDate: inquiry.eventDate?.toISOString?.() || inquiry.eventDate,
            venueName: inquiry.venue,
            sections: req.body.sections || [],
            lineItems: req.body.lineItems || [],
            totals: req.body.totals || { total: inquiry.budget, currency: inquiry.budgetCurrency || 'AED' },
            html: req.body.html,
            plainText: req.body.plainText || req.body.message,
            pdfUrl: req.body.pdfUrl,
            sentAt: new Date(),
            publicUrl: `${process.env.FRONTEND_URL}/inquiry/${inquiry.publicToken}`
        });

        await Message.create({
            inquiry: inquiry._id,
            senderType: 'partner',
            sender: req.user._id,
            senderName: req.user.name,
            message: req.body.message || `Proposal sent: ${proposal.title}`,
            proposal: proposal._id
        });

        inquiry.proposalCount += 1;
        inquiry.lastPartnerMessageAt = new Date();
        inquiry.lastMessageAt = new Date();
        inquiry.status = 'Negotiation';
        await inquiry.save();

        await recordAudit({
            inquiry: inquiry._id,
            actorType: 'partner',
            actor: req.user._id,
            action: 'proposal.sent',
            metadata: { proposalId: proposal._id },
            req
        });

        await sendEmail({
            email: inquiry.email,
            subject: `Proposal ready for ${inquiry.venue}`,
            html: `<p>Your venue proposal is ready.</p><p><a href="${process.env.FRONTEND_URL}/inquiry/${inquiry.publicToken}">Open secure proposal</a></p>`
        }).catch((error) => console.error('Proposal email failed:', error.message));

        emitInquiryEvent(req, inquiry._id, 'proposal:sent', proposal);
        res.status(201).json({ success: true, data: proposal });
    } catch (error) {
        res.status(400).json({ success: false, message: error.message });
    }
};

exports.getPublicPortal = async (req, res) => {
    try {
        const inquiry = await findPublicInquiry(req.params.token);
        if (!inquiry) return res.status(404).json({ success: false, message: 'Inquiry not found' });

        const [messages, proposals] = await Promise.all([
            listMessages(inquiry._id),
            Proposal.find({ inquiry: inquiry._id, status: { $ne: 'draft' } }).sort('-createdAt')
        ]);

        await Message.updateMany({ inquiry: inquiry._id, senderType: { $ne: 'client' }, readByClientAt: { $exists: false } }, { readByClientAt: new Date() });
        await recordAudit({ inquiry: inquiry._id, actorType: 'client', action: 'portal.viewed', req });

        res.json({
            success: true,
            data: {
                inquiry: sanitizeInquiryForRole(inquiry, 'client'),
                messages,
                proposals
            }
        });
    } catch (error) {
        res.status(error.status || 400).json({ success: false, message: error.message });
    }
};

exports.sendPublicMessage = async (req, res) => {
    try {
        const inquiry = await findPublicInquiry(req.params.token);
        if (!inquiry) return res.status(404).json({ success: false, message: 'Inquiry not found' });

        const message = await Message.create({
            inquiry: inquiry._id,
            senderType: 'client',
            senderName: inquiry.fullName,
            message: req.body.message,
            richText: req.body.richText
        });

        inquiry.lastClientMessageAt = message.createdAt;
        inquiry.lastMessageAt = message.createdAt;
        await inquiry.save();

        await recordAudit({
            inquiry: inquiry._id,
            actorType: 'client',
            action: 'message.sent',
            metadata: { messageId: message._id },
            req
        });

        if (inquiry.property) {
            const property = await Property.findById(inquiry.property).populate('partner');
            if (property?.partner) {
                await createNotification({
                    recipientType: 'partner',
                    recipient: property.partner._id,
                    inquiry: inquiry._id,
                    title: 'Client replied',
                    body: `${inquiry.fullName} replied to ${inquiry.inquiryCode || 'an inquiry'}`
                });
            }
        }

        emitInquiryEvent(req, inquiry._id, 'message:new', message);
        res.status(201).json({ success: true, data: message });
    } catch (error) {
        res.status(error.status || 400).json({ success: false, message: error.message });
    }
};

exports.trackProposalView = async (req, res) => {
    try {
        const inquiry = await findPublicInquiry(req.params.token);
        if (!inquiry) return res.status(404).json({ success: false, message: 'Inquiry not found' });

        const proposal = await Proposal.findOne({ _id: req.params.proposalId, inquiry: inquiry._id });
        if (!proposal) return res.status(404).json({ success: false, message: 'Proposal not found' });

        proposal.status = proposal.status === 'sent' ? 'opened' : proposal.status;
        proposal.openedAt = proposal.openedAt || new Date();
        proposal.viewedAt = new Date();
        await proposal.save();

        await recordAudit({
            inquiry: inquiry._id,
            actorType: 'client',
            action: 'proposal.viewed',
            metadata: { proposalId: proposal._id },
            req
        });

        res.json({ success: true, data: proposal });
    } catch (error) {
        res.status(error.status || 400).json({ success: false, message: error.message });
    }
};

exports.respondToProposal = async (req, res) => {
    try {
        const inquiry = await findPublicInquiry(req.params.token);
        if (!inquiry) return res.status(404).json({ success: false, message: 'Inquiry not found' });

        const action = req.body.action;
        if (!['accepted', 'rejected'].includes(action)) {
            return res.status(400).json({ success: false, message: 'Action must be accepted or rejected' });
        }

        const proposal = await Proposal.findOne({ _id: req.params.proposalId, inquiry: inquiry._id });
        if (!proposal) return res.status(404).json({ success: false, message: 'Proposal not found' });

        proposal.status = action;
        proposal[`${action}At`] = new Date();
        await proposal.save();

        if (action === 'accepted') {
            const booking = await Booking.create({
                inquiry: inquiry._id,
                proposal: proposal._id,
                customerName: inquiry.fullName,
                customerEmail: inquiry.email,
                customerPhone: inquiry.phone,
                customerCompany: inquiry.companyName,
                venueId: proposal.venuePartner,
                eventDate: inquiry.eventDate,
                guestCount: inquiry.attendees,
                eventType: inquiry.eventType,
                status: 'confirmed',
                confirmedAt: new Date(),
                commission: {
                    eligible: true,
                    rate: req.body.commissionRate || 0.1,
                    amount: Number(proposal.totals?.total || inquiry.budget || 0) * (req.body.commissionRate || 0.1),
                    currency: proposal.totals?.currency || inquiry.budgetCurrency || 'AED'
                }
            });

            inquiry.acceptedProposal = proposal._id;
            inquiry.bookingConfirmedAt = booking.confirmedAt;
            inquiry.contactReveal = {
                revealed: true,
                revealedBy: proposal.venuePartner,
                revealedAt: booking.confirmedAt
            };
            await transitionInquiry({
                inquiry,
                status: 'Booked',
                actorType: 'client',
                action: 'proposal.accepted_booking_created',
                metadata: { proposalId: proposal._id, bookingId: booking._id },
                req
            });
        } else {
            await transitionInquiry({
                inquiry,
                status: 'Negotiation',
                actorType: 'client',
                action: 'proposal.rejected',
                metadata: { proposalId: proposal._id },
                req
            });
        }

        await Message.create({
            inquiry: inquiry._id,
            senderType: 'system',
            senderName: 'VenuePartner',
            message: action === 'accepted' ? 'Client accepted the proposal. Booking confirmed and contact details are now available.' : 'Client rejected the proposal.'
        });

        emitInquiryEvent(req, inquiry._id, `proposal:${action}`, proposal);
        res.json({ success: true, data: proposal });
    } catch (error) {
        res.status(error.status || 400).json({ success: false, message: error.message });
    }
};

exports.revealContact = async (req, res) => {
    try {
        const inquiry = await requirePartnerInquiry(req, req.params.id);
        if (!inquiry) return res.status(404).json({ success: false, message: 'Inquiry not found' });
        if (inquiry === false) return res.status(403).json({ success: false, message: 'Not allowed' });
        if (!canRevealContact(inquiry)) {
            return res.status(403).json({ success: false, message: 'Contact details are available only after booking confirmation.' });
        }

        inquiry.contactReveal = {
            revealed: true,
            revealedBy: req.user._id,
            revealedAt: new Date()
        };
        await inquiry.save();

        await recordAudit({
            inquiry: inquiry._id,
            actorType: req.user.role === 'admin' ? 'admin' : 'partner',
            actor: req.user._id,
            action: 'contact.revealed',
            req
        });

        res.json({
            success: true,
            data: {
                fullName: inquiry.fullName,
                email: inquiry.email,
                phone: inquiry.phone,
                revealedAt: inquiry.contactReveal.revealedAt
            }
        });
    } catch (error) {
        res.status(400).json({ success: false, message: error.message });
    }
};
