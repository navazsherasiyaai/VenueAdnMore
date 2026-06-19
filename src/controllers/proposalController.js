const Proposal = require('../models/Proposal');
const Property = require('../models/Property');
const {
    combineParsedText,
    parseUploadedFile,
    parseUploadedFiles
} = require('../services/proposalDocumentParser');
const { BUILT_IN_TEMPLATES, generateProposalDraft, normalizeProposal } = require('../services/proposalAiService');
const { generatePdfBuffer, proposalToPlainText, renderProposalHtml } = require('../services/proposalPdfService');

const parseJsonField = (value, fallback = {}) => {
    if (!value) return fallback;
    if (typeof value === 'object') return value;
    try {
        return JSON.parse(value);
    } catch {
        return fallback;
    }
};

const proposalFilter = (req, extra = {}) => ({
    venuePartner: req.user._id,
    ...extra
});

const getPropertyContext = async (propertyId, partnerId) => {
    if (!propertyId) return null;
    const property = await Property.findOne({ _id: propertyId, partner: partnerId })
        .select('propertyName propertyType overview address capacity priceFrom venues amenities popularAmenities fnb production contactInfo');

    if (!property) return null;

    return {
        propertyName: property.propertyName,
        propertyType: property.propertyType,
        city: property.address?.city,
        overview: property.overview,
        capacity: property.capacity,
        priceFrom: property.priceFrom,
        venues: (property.venues || []).slice(0, 12).map(venue => ({
            title: venue.title,
            type: venue.type,
            capacity: venue.capacity,
            layouts: venue.layouts
        })),
        amenities: property.amenities,
        popularAmenities: property.popularAmenities,
        fnb: property.fnb,
        production: property.production,
        contactInfo: property.contactInfo
    };
};

exports.getProposalTemplates = async (req, res) => {
    res.status(200).json({
        success: true,
        data: Object.entries(BUILT_IN_TEMPLATES).map(([key, template]) => ({
            key,
            label: template.label,
            tone: template.tone,
            sections: template.sections
        }))
    });
};

exports.getProposals = async (req, res) => {
    try {
        const { search, status, page = 1, limit = 12 } = req.query;
        const filter = proposalFilter(req);

        if (status && status !== 'all') filter.status = status;
        if (search) {
            filter.$or = [
                { title: { $regex: search, $options: 'i' } },
                { clientName: { $regex: search, $options: 'i' } },
                { clientCompany: { $regex: search, $options: 'i' } },
                { eventName: { $regex: search, $options: 'i' } },
                { venueName: { $regex: search, $options: 'i' } }
            ];
        }

        const parsedPage = Math.max(1, parseInt(page, 10));
        const parsedLimit = Math.min(50, Math.max(1, parseInt(limit, 10)));
        const skip = (parsedPage - 1) * parsedLimit;
        const total = await Proposal.countDocuments(filter);
        const proposals = await Proposal.find(filter)
            .sort({ updatedAt: -1 })
            .skip(skip)
            .limit(parsedLimit)
            .select('-plainText');

        res.status(200).json({
            success: true,
            total,
            page: parsedPage,
            pages: Math.ceil(total / parsedLimit),
            data: proposals
        });
    } catch (error) {
        console.error('getProposals error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

exports.getProposalById = async (req, res) => {
    try {
        const proposal = await Proposal.findOne(proposalFilter(req, { _id: req.params.id }));
        if (!proposal) {
            return res.status(404).json({ success: false, message: 'Proposal not found' });
        }
        res.status(200).json({ success: true, data: proposal });
    } catch (error) {
        console.error('getProposalById error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

exports.createProposal = async (req, res) => {
    try {
        const data = parseJsonField(req.body.data, req.body);
        const manualDetails = {
            ...parseJsonField(req.body.manualDetails, {}),
            ...(data.manualDetails || {}),
            ...data
        };

        delete manualDetails.manualDetails;

        const templateKey = data.templateKey || manualDetails.templateKey || 'executive_event';
        const template = BUILT_IN_TEMPLATES[templateKey] || BUILT_IN_TEMPLATES.executive_event;
        const detailFiles = req.files?.detailFiles || [];
        const templateFile = req.files?.templateFile?.[0];

        const parsedDetailFiles = await parseUploadedFiles(detailFiles, 'details');
        const parsedTemplate = templateFile ? [await parseUploadedFile(templateFile, 'template')] : [];

        const detailsText = combineParsedText(parsedDetailFiles);
        const templateText = combineParsedText(parsedTemplate);
        const propertyContext = await getPropertyContext(manualDetails.propertyId, req.user._id);
        const templateMode = templateText ? 'custom_upload' : 'built_in';

        const { proposal: aiProposal, meta } = await generateProposalDraft({
            partner: req.user,
            manualDetails,
            detailsText,
            templateText,
            templateKey,
            propertyContext
        });

        const normalized = normalizeProposal(aiProposal, {
            partner: req.user,
            manualDetails,
            templateKey,
            propertyContext
        });

        const html = renderProposalHtml(normalized, req.user);
        const proposal = await Proposal.create({
            venuePartner: req.user._id,
            title: normalized.title,
            status: 'generated',
            templateKey,
            templateLabel: template.label,
            templateMode,
            clientName: normalized.clientName,
            clientCompany: normalized.clientCompany,
            eventName: normalized.eventName,
            eventType: normalized.eventType,
            eventDate: normalized.eventDate,
            venueName: normalized.venueName,
            manualDetails,
            extractedDetails: {
                propertyContext,
                detailTextChars: detailsText.length,
                templateTextChars: templateText.length
            },
            sections: normalized.sections,
            lineItems: normalized.lineItems,
            totals: normalized.totals,
            emailSubject: normalized.emailSubject,
            emailBody: normalized.emailBody,
            assumptions: normalized.assumptions,
            nextSteps: normalized.nextSteps,
            html,
            plainText: proposalToPlainText(normalized),
            sourceFiles: [...parsedDetailFiles, ...parsedTemplate].map(item => item.meta),
            aiMeta: meta
        });

        res.status(201).json({ success: true, data: proposal });
    } catch (error) {
        console.error('createProposal error:', error);
        res.status(500).json({ success: false, message: error.message || 'Server error' });
    }
};

exports.updateProposal = async (req, res) => {
    try {
        const existing = await Proposal.findOne(proposalFilter(req, { _id: req.params.id }));
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Proposal not found' });
        }

        const allowed = [
            'title',
            'status',
            'clientName',
            'clientCompany',
            'eventName',
            'eventType',
            'eventDate',
            'venueName',
            'sections',
            'lineItems',
            'totals',
            'emailSubject',
            'emailBody',
            'assumptions',
            'nextSteps',
            'manualDetails'
        ];

        allowed.forEach((key) => {
            if (Object.prototype.hasOwnProperty.call(req.body, key)) {
                existing[key] = req.body[key];
            }
        });

        const normalized = normalizeProposal(existing.toObject(), {
            partner: req.user,
            manualDetails: existing.manualDetails,
            templateKey: existing.templateKey
        });

        existing.title = normalized.title;
        existing.sections = normalized.sections;
        existing.lineItems = normalized.lineItems;
        existing.totals = normalized.totals;
        existing.html = renderProposalHtml(normalized, req.user);
        existing.plainText = proposalToPlainText(normalized);

        await existing.save();
        res.status(200).json({ success: true, data: existing });
    } catch (error) {
        console.error('updateProposal error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

exports.deleteProposal = async (req, res) => {
    try {
        const proposal = await Proposal.findOneAndDelete(proposalFilter(req, { _id: req.params.id }));
        if (!proposal) {
            return res.status(404).json({ success: false, message: 'Proposal not found' });
        }
        res.status(200).json({ success: true, message: 'Proposal deleted successfully' });
    } catch (error) {
        console.error('deleteProposal error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

exports.exportProposalPdf = async (req, res) => {
    try {
        const proposal = await Proposal.findOne(proposalFilter(req, { _id: req.params.id }));
        if (!proposal) {
            return res.status(404).json({ success: false, message: 'Proposal not found' });
        }

        const html = proposal.html || renderProposalHtml(proposal.toObject(), req.user);
        const pdf = await generatePdfBuffer(html);
        const safeTitle = String(proposal.title || 'proposal').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase();

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${safeTitle || 'proposal'}.pdf"`);
        res.setHeader('Content-Length', pdf.length);
        res.send(pdf);
    } catch (error) {
        console.error('exportProposalPdf error:', error);
        res.status(500).json({ success: false, message: error.message || 'PDF export failed' });
    }
};
