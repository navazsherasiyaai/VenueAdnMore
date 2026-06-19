const crypto = require('crypto');
const Inquiry = require('../models/Inquiry');
const AuditLog = require('../models/AuditLog');
const Notification = require('../models/Notification');

const CLIENT_TOKEN_DAYS = 90;

const generateInquiryCode = () => {
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    return `VP-${stamp}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
};

const generatePublicToken = () => crypto.randomBytes(32).toString('hex');

const tokenExpiry = () => {
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + CLIENT_TOKEN_DAYS);
    return expiresAt;
};

const maskedName = (fullName = '') => {
    const parts = fullName.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return 'Client';
    const first = parts[0];
    const lastInitial = parts.length > 1 ? `${parts[parts.length - 1][0]}.` : '';
    return [first, lastInitial].filter(Boolean).join(' ');
};

const canRevealContact = (inquiry) =>
    Boolean(inquiry?.bookingConfirmedAt || inquiry?.contactReveal?.revealed || inquiry?.status === 'Booked' || inquiry?.status === 'Event Completed');

const sanitizeInquiryForRole = (inquiryDoc, role = 'partner') => {
    const inquiry = typeof inquiryDoc.toObject === 'function' ? inquiryDoc.toObject() : { ...inquiryDoc };
    if (role === 'admin' || role === 'client' || canRevealContact(inquiry)) {
        inquiry.contactHidden = false;
        inquiry.clientDisplayName = inquiry.fullName;
        return inquiry;
    }

    inquiry.contactHidden = true;
    inquiry.clientDisplayName = maskedName(inquiry.fullName);
    inquiry.fullName = maskedName(inquiry.fullName);
    inquiry.email = '********';
    inquiry.phone = '********';
    return inquiry;
};

const recordAudit = async ({ inquiry, actorType, actor, action, metadata = {}, req }) =>
    AuditLog.create({
        inquiry,
        actorType,
        actor,
        action,
        metadata,
        ip: req?.ip,
        userAgent: req?.headers?.['user-agent']
    });

const transitionInquiry = async ({ inquiry, status, actorType = 'system', actor, action, metadata = {}, req }) => {
    const previousStatus = inquiry.status;
    inquiry.status = status;
    await inquiry.save();
    await recordAudit({
        inquiry: inquiry._id,
        actorType,
        actor,
        action: action || 'inquiry.status_changed',
        metadata: { previousStatus, status, ...metadata },
        req
    });
    return inquiry;
};

const createNotification = async ({ recipientType, recipient, inquiry, title, body, channel = 'dashboard' }) =>
    Notification.create({ recipientType, recipient, inquiry, title, body, channel });

const ensureInquiryPublicAccess = async (inquiry) => {
    if (!inquiry.inquiryCode) inquiry.inquiryCode = generateInquiryCode();
    if (!inquiry.publicToken) inquiry.publicToken = generatePublicToken();
    if (!inquiry.publicTokenExpiresAt) inquiry.publicTokenExpiresAt = tokenExpiry();
    await inquiry.save();
    return inquiry;
};

const findPublicInquiry = async (token) => {
    const inquiry = await Inquiry.findOne({ publicToken: token }).populate('property', 'propertyName images address');
    if (!inquiry) return null;
    if (inquiry.publicTokenExpiresAt && inquiry.publicTokenExpiresAt < new Date()) {
        const error = new Error('This inquiry link has expired.');
        error.status = 410;
        throw error;
    }
    return inquiry;
};

module.exports = {
    canRevealContact,
    createNotification,
    ensureInquiryPublicAccess,
    findPublicInquiry,
    generateInquiryCode,
    generatePublicToken,
    maskedName,
    recordAudit,
    sanitizeInquiryForRole,
    transitionInquiry
};
