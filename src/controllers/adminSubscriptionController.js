const VenueSubscription = require('../models/VenueSubscription');
const SubscriptionInvoice = require('../models/SubscriptionInvoice');

const ACTIVE_STATUSES = ['active', 'trialing'];

const monthKey = (date) => {
    const d = new Date(date);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

exports.getSubscriptionAnalytics = async (req, res) => {
    try {
        const [
            totalSubscriptions,
            activeSubscriptions,
            failedPayments,
            planBreakdown,
            statusBreakdown,
            activeRows,
            recentPayments,
            paidInvoices
        ] = await Promise.all([
            VenueSubscription.countDocuments(),
            VenueSubscription.countDocuments({ status: { $in: ACTIVE_STATUSES } }),
            SubscriptionInvoice.countDocuments({ status: { $in: ['open', 'uncollectible', 'void'] }, amountRemaining: { $gt: 0 } }),
            VenueSubscription.aggregate([
                { $group: { _id: '$planKey', count: { $sum: 1 }, mrr: { $sum: { $cond: [{ $in: ['$status', ACTIVE_STATUSES] }, '$monthlyPrice', 0] } } } },
                { $sort: { count: -1 } }
            ]),
            VenueSubscription.aggregate([
                { $group: { _id: '$status', count: { $sum: 1 } } },
                { $sort: { count: -1 } }
            ]),
            VenueSubscription.find({ status: { $in: ACTIVE_STATUSES } }).select('monthlyPrice').lean(),
            SubscriptionInvoice.find().sort('-createdAt').limit(12).populate('userId', 'name email venueName').lean(),
            SubscriptionInvoice.find({ status: 'paid' }).sort('-paidAt').limit(120).lean()
        ]);

        const monthlyRecurringRevenue = activeRows.reduce((sum, sub) => sum + Number(sub.monthlyPrice || 0), 0);
        const revenueMap = paidInvoices.reduce((acc, invoice) => {
            const key = monthKey(invoice.paidAt || invoice.createdAt);
            if (!acc[key]) acc[key] = { month: key, revenue: 0, invoices: 0 };
            acc[key].revenue += Number(invoice.amountPaid || 0);
            acc[key].invoices += 1;
            return acc;
        }, {});

        res.json({
            success: true,
            data: {
                totalSubscriptions,
                activeSubscriptions,
                monthlyRecurringRevenue,
                failedPayments,
                planBreakdown: planBreakdown.map((item) => ({ planKey: item._id || 'unknown', count: item.count, mrr: item.mrr })),
                statusBreakdown: statusBreakdown.map((item) => ({ status: item._id || 'unknown', count: item.count })),
                monthlyRevenue: Object.values(revenueMap).sort((a, b) => a.month.localeCompare(b.month)).slice(-12),
                recentPayments
            }
        });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

exports.getSubscriptions = async (req, res) => {
    try {
        const { status, planKey, page = 1, limit = 25 } = req.query;
        const query = {};
        if (status && status !== 'all') query.status = status;
        if (planKey && planKey !== 'all') query.planKey = planKey;

        const skip = (Number(page) - 1) * Number(limit);
        const [subscriptions, total] = await Promise.all([
            VenueSubscription.find(query)
                .populate('userId', 'name email venueName phoneCode phoneNumber')
                .sort('-updatedAt')
                .skip(skip)
                .limit(Number(limit))
                .lean(),
            VenueSubscription.countDocuments(query)
        ]);

        res.json({
            success: true,
            count: subscriptions.length,
            total,
            totalPages: Math.ceil(total / Number(limit)) || 1,
            currentPage: Number(page),
            data: subscriptions
        });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

exports.getCustomerPaymentHistory = async (req, res) => {
    try {
        const subscription = await VenueSubscription.findById(req.params.id)
            .populate('userId', 'name email venueName phoneCode phoneNumber')
            .lean();

        if (!subscription) {
            return res.status(404).json({ success: false, message: 'Subscription not found' });
        }

        const invoices = await SubscriptionInvoice.find({ userId: subscription.userId._id || subscription.userId })
            .sort('-createdAt')
            .limit(36)
            .lean();

        res.json({
            success: true,
            data: {
                subscription,
                invoices
            }
        });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};
