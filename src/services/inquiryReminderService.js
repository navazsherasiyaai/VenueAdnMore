const Inquiry = require('../models/Inquiry');
const sendEmail = require('../utils/emailService');

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const DEFAULT_POLL_INTERVAL_MS = 60 * 1000;

let workerTimer = null;
let workerRunning = false;

const compactText = (value) => String(value || '').replace(/\s+/g, ' ').trim();

const uniqueEmails = (emails) => {
    const seen = new Set();
    return emails
        .map((email) => compactText(email).toLowerCase())
        .filter((email) => {
            if (!email || seen.has(email)) return false;
            seen.add(email);
            return true;
        });
};

const recipientsForAudience = (partner, audience) => {
    const primary = partner?.email;
    const manager = partner?.managerEmail;
    const director = partner?.directorEmail;

    if (audience === 'primary') return uniqueEmails([primary]);
    if (audience === 'primary_manager') return uniqueEmails([primary, manager]);
    return uniqueEmails([primary, manager, director]);
};

const formatDate = (value) => {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return 'N/A';
    return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC' });
};

const buildReminderEmail = ({ inquiry, propertyName, sequence, totalReminders, audience }) => `
<div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden;">
  <div style="background-color: #070c18; padding: 24px; text-align: center;">
    <h1 style="color: #c5a880; margin: 0; font-size: 22px; letter-spacing: 1px;">VENUES &amp; MORE</h1>
  </div>
  <div style="padding: 28px 24px; background-color: #ffffff; color: #1a202c;">
    <p style="margin: 0 0 8px; color: #b45309; font-size: 12px; font-weight: 700; text-transform: uppercase;">Pending Inquiry Reminder ${sequence}/${totalReminders}</p>
    <h2 style="font-size: 20px; margin: 0 0 14px; color: #0f172a;">Hotel response still pending</h2>
    <p style="font-size: 15px; line-height: 1.6; color: #475569; margin: 0 0 20px;">
      A booking inquiry for <strong>${propertyName}</strong> has not been replied to yet. Please review it and respond from the dashboard.
    </p>
    <table width="100%" cellpadding="0" cellspacing="0" style="border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden; margin-bottom: 20px;">
      <tr style="background:#f8fafc;">
        <td style="padding: 10px 14px; color:#64748b; font-size:13px; font-weight:700; width:38%;">Event Date</td>
        <td style="padding: 10px 14px; color:#0f172a; font-size:13px;">${formatDate(inquiry.eventDate)}</td>
      </tr>
      <tr>
        <td style="padding: 10px 14px; color:#64748b; font-size:13px; font-weight:700;">Event Type</td>
        <td style="padding: 10px 14px; color:#0f172a; font-size:13px;">${compactText(inquiry.eventType)}${inquiry.setupType ? ` - ${compactText(inquiry.setupType)}` : ''}</td>
      </tr>
      <tr style="background:#f8fafc;">
        <td style="padding: 10px 14px; color:#64748b; font-size:13px; font-weight:700;">Attendees</td>
        <td style="padding: 10px 14px; color:#0f172a; font-size:13px;">${inquiry.attendees || 'N/A'} Guests</td>
      </tr>
      <tr>
        <td style="padding: 10px 14px; color:#64748b; font-size:13px; font-weight:700;">Escalation</td>
        <td style="padding: 10px 14px; color:#0f172a; font-size:13px;">${audience.replace(/_/g, ' ')}</td>
      </tr>
    </table>
    <div style="text-align:center;">
      <a href="${process.env.FRONTEND_URL || 'http://localhost:8081'}/dashboard/inquiries" style="display:inline-block; padding:12px 28px; background:#c5a880; color:#070c18; border-radius:8px; font-weight:700; text-decoration:none;">Open Inquiry Dashboard</a>
    </div>
  </div>
  <div style="background:#f8fafc; padding:14px; text-align:center; color:#94a3b8; font-size:12px;">
    Reminder emails stop automatically once the inquiry is marked as Replied or Closed.
  </div>
</div>
`;

const buildClientReminderEmail = ({ inquiry, propertyName }) => `
<div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden;">
  <div style="background-color: #070c18; padding: 24px; text-align: center;">
    <h1 style="color: #c5a880; margin: 0; font-size: 22px; letter-spacing: 1px;">VENUES &amp; MORE</h1>
  </div>
  <div style="padding: 28px 24px; background-color: #ffffff; color: #1a202c;">
    <h2 style="font-size: 20px; margin: 0 0 14px; color: #0f172a;">We are following up on your inquiry</h2>
    <p style="font-size: 15px; line-height: 1.6; color: #475569; margin: 0 0 20px;">
      Hello <strong>${inquiry.fullName}</strong>,<br/>
      We wanted to let you know that we have sent a follow-up reminder to the venue team at <strong>${propertyName}</strong> regarding your inquiry for <strong>${formatDate(inquiry.eventDate)}</strong>.
    </p>
    <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px; margin-bottom: 24px;">
      <p style="margin: 0; font-size: 14px; line-height: 1.6; color: #64748b;">
        We are working to ensure you get a response as soon as possible. No further action is needed from your side at this moment.
      </p>
    </div>
  </div>
  <div style="background:#f8fafc; padding:14px; text-align:center; color:#94a3b8; font-size:12px;">
    © ${new Date().getFullYear()} Venues & More. All rights reserved.
  </div>
</div>
`;

const buildReminderPlan = (inquiry) => {
    const createdAt = new Date(inquiry?.createdAt || Date.now());
    const eventDate = new Date(inquiry?.eventDate || '');
    const msUntilEvent = eventDate.getTime() - createdAt.getTime();

    if (!Number.isFinite(msUntilEvent) || msUntilEvent <= 0) return null;

    if (msUntilEvent <= DAY_MS) {
        return {
            scenario: 'within_24_hours',
            reminders: [
                { offsetMs: 2 * HOUR_MS, audience: 'all' },
                { offsetMs: 4 * HOUR_MS, audience: 'all' },
                { offsetMs: 6 * HOUR_MS, audience: 'all' }
            ]
        };
    }

    if (msUntilEvent <= 3 * DAY_MS) {
        return {
            scenario: 'within_3_days',
            reminders: [
                { offsetMs: 4 * HOUR_MS, audience: 'all' },
                { offsetMs: 8 * HOUR_MS, audience: 'all' },
                { offsetMs: 12 * HOUR_MS, audience: 'all' }
            ]
        };
    }

    // Default or 7-day scenario
    return {
        scenario: 'within_7_days',
        reminders: [
            { offsetMs: 24 * HOUR_MS, audience: 'primary' },
            { offsetMs: 48 * HOUR_MS, audience: 'primary_manager' },
            { offsetMs: 72 * HOUR_MS, audience: 'all' }
        ]
    };
};

const scheduledAtFor = (inquiry, reminder) =>
    new Date(new Date(inquiry.createdAt || Date.now()).getTime() + reminder.offsetMs);

const getPartnerFromInquiry = (inquiry) => inquiry?.property?.partner || null;

const stopInquiryReminders = async (inquiryOrId, reason = 'responded') => {
    const id = inquiryOrId?._id || inquiryOrId;
    if (!id) return null;

    return Inquiry.findByIdAndUpdate(id, {
        $set: {
            'reminderWorkflow.enabled': false,
            'reminderWorkflow.completed': true,
            'reminderWorkflow.completedAt': new Date(),
            'reminderWorkflow.stoppedReason': reason
        },
        $unset: {
            'reminderWorkflow.nextReminderAt': ''
        }
    }, { returnDocument: 'after' });
};

const scheduleInquiryReminders = async (inquiryOrId) => {
    const inquiry = inquiryOrId?._id ? inquiryOrId : await Inquiry.findById(inquiryOrId);
    if (!inquiry) return null;

    if (inquiry.status !== 'New') {
        return stopInquiryReminders(inquiry, `status_${String(inquiry.status || '').toLowerCase()}`);
    }

    const plan = buildReminderPlan(inquiry);
    if (!plan) {
        return Inquiry.findByIdAndUpdate(inquiry._id, {
            $set: {
                'reminderWorkflow.enabled': false,
                'reminderWorkflow.scenario': 'none',
                'reminderWorkflow.totalReminders': 0,
                'reminderWorkflow.completed': true,
                'reminderWorkflow.completedAt': new Date(),
                'reminderWorkflow.stoppedReason': 'outside_reminder_window'
            },
            $unset: { 'reminderWorkflow.nextReminderAt': '' }
        }, { returnDocument: 'after' });
    }

    const sentCount = inquiry.reminderWorkflow?.sent?.length || 0;
    const nextReminder = plan.reminders[sentCount];
    const nextReminderAt = nextReminder ? scheduledAtFor(inquiry, nextReminder) : undefined;

    const update = {
        $set: {
            'reminderWorkflow.enabled': Boolean(nextReminderAt),
            'reminderWorkflow.scenario': plan.scenario,
            'reminderWorkflow.totalReminders': plan.reminders.length,
            'reminderWorkflow.completed': !nextReminderAt,
            'reminderWorkflow.stoppedReason': nextReminderAt ? '' : 'all_reminders_sent',
            ...(nextReminderAt ? { 'reminderWorkflow.nextReminderAt': nextReminderAt } : { 'reminderWorkflow.completedAt': new Date() })
        },
        ...(nextReminderAt
            ? { $unset: { 'reminderWorkflow.completedAt': '' } }
            : { $unset: { 'reminderWorkflow.nextReminderAt': '' } })
    };

    return Inquiry.findByIdAndUpdate(inquiry._id, {
        ...update
    }, { returnDocument: 'after' });
};

const markReminderFailure = async (inquiry, error) => {
    const retryAt = new Date(Date.now() + Number(process.env.INQUIRY_REMINDER_RETRY_MS || 15 * 60 * 1000));
    await Inquiry.findByIdAndUpdate(inquiry._id, {
        $set: {
            'reminderWorkflow.lastError': error.message || String(error),
            'reminderWorkflow.nextReminderAt': retryAt
        }
    });
};

const sendDueReminder = async (inquiryId) => {
    const inquiry = await Inquiry.findById(inquiryId).populate({
        path: 'property',
        select: 'propertyName partner',
        populate: {
            path: 'partner',
            select: 'name email managerEmail directorEmail'
        }
    });

    if (!inquiry) return;
    if (inquiry.status !== 'New') {
        await stopInquiryReminders(inquiry, `status_${String(inquiry.status || '').toLowerCase()}`);
        return;
    }

    const plan = buildReminderPlan(inquiry);
    if (!plan) {
        await scheduleInquiryReminders(inquiry);
        return;
    }

    const sentCount = inquiry.reminderWorkflow?.sent?.length || 0;
    const reminder = plan.reminders[sentCount];
    if (!reminder) {
        await stopInquiryReminders(inquiry, 'all_reminders_sent');
        return;
    }

    const dueAt = scheduledAtFor(inquiry, reminder);
    if (dueAt.getTime() > Date.now()) {
        await scheduleInquiryReminders(inquiry);
        return;
    }

    const partner = getPartnerFromInquiry(inquiry);
    const recipients = recipientsForAudience(partner, reminder.audience);
    if (!recipients.length) {
        await stopInquiryReminders(inquiry, 'no_recipient_emails');
        return;
    }

    const sequence = sentCount + 1;
    const propertyName = inquiry.property?.propertyName || 'your venue';

    try {
        // Send to Hotel Partners
        await sendEmail({
            email: recipients,
            subject: `Reminder ${sequence}/${plan.reminders.length}: Pending inquiry for ${propertyName}`,
            html: buildReminderEmail({
                inquiry,
                propertyName,
                sequence,
                totalReminders: plan.reminders.length,
                audience: reminder.audience
            })
        });

        // Also send follow-up notice to the Client (Customer)
        try {
            await sendEmail({
                email: inquiry.email,
                subject: `Follow-up: Regarding your inquiry for ${propertyName}`,
                html: buildClientReminderEmail({
                    inquiry,
                    propertyName
                })
            });
        } catch (clientErr) {
            console.error('[inquiryReminder] Failed to send client follow-up:', clientErr.message);
        }

        const nextReminder = plan.reminders[sequence];
        const update = {
            $push: {
                'reminderWorkflow.sent': {
                    sequence,
                    audience: reminder.audience,
                    recipients,
                    sentAt: new Date()
                }
            },
            $set: {
                'reminderWorkflow.enabled': Boolean(nextReminder),
                'reminderWorkflow.scenario': plan.scenario,
                'reminderWorkflow.totalReminders': plan.reminders.length,
                'reminderWorkflow.completed': !nextReminder,
                'reminderWorkflow.stoppedReason': nextReminder ? '' : 'all_reminders_sent',
                'reminderWorkflow.lastError': '',
                ...(nextReminder
                    ? { 'reminderWorkflow.nextReminderAt': scheduledAtFor(inquiry, nextReminder) }
                    : { 'reminderWorkflow.completedAt': new Date() })
            },
            ...(nextReminder
                ? { $unset: { 'reminderWorkflow.completedAt': '' } }
                : { $unset: { 'reminderWorkflow.nextReminderAt': '' } })
        };
        await Inquiry.findByIdAndUpdate(inquiry._id, update);
    } catch (error) {
        console.error('[inquiryReminder] Failed to send reminder:', error.message);
        await markReminderFailure(inquiry, error);
    }
};

const initializePendingInquiryReminders = async () => {
    const pending = await Inquiry.find({
        status: 'New',
        $or: [
            { 'reminderWorkflow.nextReminderAt': { $exists: false } },
            { 'reminderWorkflow.scenario': { $exists: false } }
        ]
    }).limit(500);

    for (const inquiry of pending) {
        await scheduleInquiryReminders(inquiry);
    }
};

const processDueReminders = async () => {
    if (workerRunning) return;
    workerRunning = true;

    try {
        const now = new Date();
        const due = await Inquiry.find({
            status: 'New',
            'reminderWorkflow.enabled': { $ne: false },
            'reminderWorkflow.completed': { $ne: true },
            'reminderWorkflow.nextReminderAt': { $lte: now }
        }).select('_id').limit(Number(process.env.INQUIRY_REMINDER_BATCH_SIZE || 25));

        for (const inquiry of due) {
            await sendDueReminder(inquiry._id);
        }
    } catch (error) {
        console.error('[inquiryReminder] Worker failed:', error.message);
    } finally {
        workerRunning = false;
    }
};

const startInquiryReminderWorker = async () => {
    if (process.env.INQUIRY_REMINDERS_ENABLED === 'false') {
        console.log('[inquiryReminder] Worker disabled by INQUIRY_REMINDERS_ENABLED=false');
        return;
    }
    if (workerTimer) return;

    if (process.env.INQUIRY_REMINDER_BACKFILL_ENABLED === 'true') {
        await initializePendingInquiryReminders();
    }
    await processDueReminders();

    const intervalMs = Number(process.env.INQUIRY_REMINDER_POLL_INTERVAL_MS || DEFAULT_POLL_INTERVAL_MS);
    workerTimer = setInterval(processDueReminders, intervalMs);
    console.log(`[inquiryReminder] Worker running every ${intervalMs}ms`);
};

module.exports = {
    recipientsForAudience,
    buildReminderPlan,
    scheduleInquiryReminders,
    stopInquiryReminders,
    processDueReminders,
    startInquiryReminderWorker
};
