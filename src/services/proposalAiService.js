const OpenAI = require('openai');

const AI_TIMEOUT_MS = Number(process.env.PROPOSAL_AI_TIMEOUT_MS || 90000);

const BUILT_IN_TEMPLATES = {
    executive_event: {
        label: 'Executive Event Proposal',
        tone: 'polished, premium, concise',
        sections: ['Executive Summary', 'Event Understanding', 'Recommended Venue Plan', 'Guest Experience', 'Commercials', 'Next Steps']
    },
    corporate_conference: {
        label: 'Corporate Conference Proposal',
        tone: 'professional, operational, clear',
        sections: ['Overview', 'Agenda Support', 'Venue and Seating Plan', 'AV and Production', 'Food and Beverage', 'Commercials', 'Next Steps']
    },
    wedding_celebration: {
        label: 'Wedding Celebration Proposal',
        tone: 'warm, elegant, detail-rich',
        sections: ['Celebration Vision', 'Venue Experience', 'Ceremony and Reception Flow', 'Hospitality', 'Decor and Production', 'Commercials', 'Next Steps']
    },
    social_event: {
        label: 'Social Event Proposal',
        tone: 'inviting, stylish, practical',
        sections: ['Event Concept', 'Venue Fit', 'Experience Flow', 'Inclusions', 'Commercials', 'Next Steps']
    }
};

const compactText = (value) => String(value || '').replace(/\s+/g, ' ').trim();

const parseJson = (text) => {
    const raw = String(text || '').trim()
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```$/i, '')
        .trim();

    try {
        return JSON.parse(raw);
    } catch (error) {
        const match = raw.match(/\{[\s\S]*\}/);
        if (!match) throw error;
        return JSON.parse(match[0]);
    }
};

const withTimeout = (promise, ms, label) =>
    new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
        Promise.resolve(promise)
            .then(resolve)
            .catch(reject)
            .finally(() => clearTimeout(timer));
    });

const numberFrom = (value, fallback = 0) => {
    const parsed = Number(String(value || '').replace(/[^\d.]/g, ''));
    return Number.isFinite(parsed) ? parsed : fallback;
};

const normalizeLineItems = (items = [], currency = 'AED') => {
    const lineItems = Array.isArray(items) ? items : [];
    return lineItems.map((item) => {
        const quantity = Math.max(1, numberFrom(item.quantity, 1));
        const unitPrice = numberFrom(item.unitPrice, 0);
        const total = numberFrom(item.total, quantity * unitPrice);
        return {
            description: compactText(item.description || 'Proposal item'),
            quantity,
            unitPrice,
            total
        };
    }).filter(item => item.description);
};

const normalizeProposal = (proposal, context = {}) => {
    const template = BUILT_IN_TEMPLATES[context.templateKey] || BUILT_IN_TEMPLATES.executive_event;
    const manual = context.manualDetails || {};
    const currency = compactText(proposal?.totals?.currency || manual.currency || 'AED') || 'AED';
    const lineItems = normalizeLineItems(proposal?.lineItems, currency);
    const subtotal = lineItems.reduce((sum, item) => sum + item.total, 0);
    const discount = numberFrom(proposal?.totals?.discount, 0);
    const tax = numberFrom(proposal?.totals?.tax, 0);
    const total = numberFrom(proposal?.totals?.total, Math.max(0, subtotal - discount + tax));

    const sections = Array.isArray(proposal?.sections) && proposal.sections.length
        ? proposal.sections
        : template.sections.map((title, index) => ({
            key: title.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
            title,
            body: index === 0
                ? `A tailored ${manual.eventType || 'event'} proposal for ${manual.clientName || 'your client'}, designed around ${manual.venueName || context.partner?.venueName || 'the selected venue'}.`
                : '',
            items: []
        }));

    return {
        title: compactText(proposal?.title || manual.proposalTitle || `${manual.eventName || manual.eventType || 'Event'} Proposal`),
        clientName: compactText(proposal?.clientName || manual.clientName || ''),
        clientCompany: compactText(proposal?.clientCompany || manual.clientCompany || ''),
        eventName: compactText(proposal?.eventName || manual.eventName || ''),
        eventType: compactText(proposal?.eventType || manual.eventType || ''),
        eventDate: compactText(proposal?.eventDate || manual.eventDate || ''),
        venueName: compactText(proposal?.venueName || manual.venueName || context.partner?.venueName || ''),
        sections: sections.map((section) => ({
            key: compactText(section.key || section.title || 'section').toLowerCase().replace(/[^a-z0-9]+/g, '_'),
            title: compactText(section.title || 'Section'),
            body: compactText(section.body || ''),
            items: Array.isArray(section.items) ? section.items.map(compactText).filter(Boolean) : []
        })),
        lineItems,
        totals: {
            subtotal,
            discount,
            tax,
            total,
            currency
        },
        emailSubject: compactText(proposal?.emailSubject || `Proposal: ${manual.eventName || manual.eventType || 'Your event'}`),
        emailBody: compactText(proposal?.emailBody || ''),
        assumptions: Array.isArray(proposal?.assumptions) ? proposal.assumptions.map(compactText).filter(Boolean) : [],
        nextSteps: Array.isArray(proposal?.nextSteps) ? proposal.nextSteps.map(compactText).filter(Boolean) : [
            'Confirm preferred date and venue availability.',
            'Review inclusions and commercial terms.',
            'Approve proposal to proceed with booking.'
        ],
        confidence: numberFrom(proposal?.confidence, 0.72)
    };
};

const buildPrompt = ({ partner, manualDetails, detailsText, templateText, templateKey, propertyContext }) => {
    const template = BUILT_IN_TEMPLATES[templateKey] || BUILT_IN_TEMPLATES.executive_event;
    return `
Create a premium venue/event proposal as structured JSON only.

Return exactly this JSON shape:
{
  "title": "",
  "clientName": "",
  "clientCompany": "",
  "eventName": "",
  "eventType": "",
  "eventDate": "",
  "venueName": "",
  "sections": [{"key": "", "title": "", "body": "", "items": [""]}],
  "lineItems": [{"description": "", "quantity": 1, "unitPrice": 0, "total": 0}],
  "totals": {"subtotal": 0, "discount": 0, "tax": 0, "total": 0, "currency": "AED"},
  "emailSubject": "",
  "emailBody": "",
  "assumptions": [""],
  "nextSteps": [""],
  "confidence": 0.0
}

Rules:
- Use the user's manual details as highest priority.
- Use uploaded detail documents to extract missing client, event, budget, dates, guest count, inclusions, pricing and requirements.
- If a custom template document is supplied, mirror its section order, terminology and commercial style where possible.
- If no custom template is supplied, use the built-in template: ${template.label}.
- Built-in tone: ${template.tone}.
- Built-in sections: ${template.sections.join(', ')}.
- Keep copy ready to send to a corporate client or hotel buyer.
- Do not invent exact prices if none are provided; use 0 and list pricing as an assumption.
- Currency defaults to AED unless another currency is clearly present.
- Body text should be concise but impressive, with practical venue/event details.
- JSON only. No markdown.

VENUE PARTNER:
${JSON.stringify({
        name: partner?.name,
        email: partner?.email,
        phone: `${partner?.phoneCode || ''}${partner?.phoneNumber || ''}`,
        venueName: partner?.venueName
    })}

SELECTED PROPERTY:
${JSON.stringify(propertyContext || {})}

MANUAL DETAILS:
${JSON.stringify(manualDetails || {})}

UPLOADED DETAIL DOCUMENT TEXT:
${detailsText || 'None'}

CUSTOM TEMPLATE TEXT:
${templateText || 'None'}
`;
};

const generateWithOpenAI = async (context) => {
    if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not configured');

    const model = process.env.PROPOSAL_OPENAI_MODEL || process.env.OPENAI_MODEL || 'gpt-4o-mini';
    const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const response = await withTimeout(client.chat.completions.create({
        model,
        temperature: 0.25,
        response_format: { type: 'json_object' },
        messages: [
            { role: 'system', content: 'You create high-converting venue and hotel event proposals. Return JSON only.' },
            { role: 'user', content: buildPrompt(context) }
        ]
    }), AI_TIMEOUT_MS, 'OpenAI proposal generation');

    const content = response.choices?.[0]?.message?.content;
    if (!content) throw new Error('OpenAI returned empty content');
    return {
        proposal: parseJson(content),
        meta: { provider: 'openai', model, warnings: [] }
    };
};

const generateWithGemini = async (context) => {
    if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not configured');

    const model = process.env.PROPOSAL_GEMINI_MODEL || process.env.GEMINI_MODEL || 'gemini-1.5-flash-latest';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${process.env.GEMINI_API_KEY}`;
    const response = await withTimeout(fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: buildPrompt(context) }] }],
            generationConfig: {
                temperature: 0.25,
                responseMimeType: 'application/json',
                maxOutputTokens: Number(process.env.PROPOSAL_GEMINI_MAX_TOKENS || 12000)
            }
        })
    }), AI_TIMEOUT_MS, 'Gemini proposal generation');

    if (!response.ok) {
        let message = `Gemini HTTP ${response.status}`;
        try {
            const body = await response.json();
            message = body.error?.message || message;
        } catch {}
        throw new Error(message);
    }

    const data = await response.json();
    const content = data.candidates?.[0]?.content?.parts?.map(part => part.text || '').join('\n') || '';
    if (!content) throw new Error('Gemini returned empty content');
    return {
        proposal: parseJson(content),
        meta: { provider: 'gemini', model, warnings: [] }
    };
};

const fallbackProposal = (context, errors = []) => {
    const manual = context.manualDetails || {};
    const template = BUILT_IN_TEMPLATES[context.templateKey] || BUILT_IN_TEMPLATES.executive_event;
    const venueName = manual.venueName || context.partner?.venueName || context.propertyContext?.propertyName || 'Venue';
    const clientName = manual.clientName || manual.clientCompany || 'Client';
    const eventType = manual.eventType || 'Event';
    const guestCount = manual.guestCount || manual.attendees || '';
    const budget = manual.budget || '';

    const proposal = {
        title: manual.proposalTitle || `${eventType} Proposal for ${clientName}`,
        clientName,
        clientCompany: manual.clientCompany || '',
        eventName: manual.eventName || eventType,
        eventType,
        eventDate: manual.eventDate || '',
        venueName,
        sections: [
            {
                key: 'executive_summary',
                title: template.sections[0] || 'Executive Summary',
                body: `${venueName} is pleased to present a tailored proposal for ${clientName}. The plan is structured around the event brief, guest experience, venue readiness and commercial clarity.`,
                items: [
                    guestCount ? `Expected guests: ${guestCount}` : '',
                    manual.eventDate ? `Preferred date: ${manual.eventDate}` : '',
                    budget ? `Budget reference: ${budget}` : ''
                ].filter(Boolean)
            },
            {
                key: 'event_plan',
                title: 'Event Plan',
                body: manual.notes || manual.requirements || 'The event flow can be refined once the final agenda, setup and production requirements are confirmed.',
                items: [
                    manual.setupType ? `Setup: ${manual.setupType}` : '',
                    manual.packageName ? `Package: ${manual.packageName}` : '',
                    manual.inclusions ? `Inclusions: ${manual.inclusions}` : ''
                ].filter(Boolean)
            },
            {
                key: 'commercials',
                title: 'Commercials',
                body: 'Commercials are prepared based on the details available. Any missing rates, taxes or third-party costs should be confirmed before final approval.',
                items: []
            },
            {
                key: 'next_steps',
                title: 'Next Steps',
                body: 'Confirm availability, approve inclusions, and proceed with booking documentation.',
                items: ['Share final agenda', 'Confirm menu and setup', 'Approve proposal']
            }
        ],
        lineItems: budget ? [{ description: `${eventType} package estimate`, quantity: 1, unitPrice: numberFrom(budget, 0), total: numberFrom(budget, 0) }] : [],
        totals: { currency: manual.currency || 'AED' },
        emailSubject: `Proposal: ${manual.eventName || eventType}`,
        emailBody: `Dear ${clientName}, please find the proposal prepared for your ${eventType}.`,
        assumptions: ['AI provider was unavailable, so a structured local draft was created.', 'Confirm all prices and availability before sending.'],
        nextSteps: ['Confirm date and venue availability.', 'Finalize inclusions and commercial terms.', 'Approve proposal to proceed.'],
        confidence: 0.45
    };

    return {
        proposal,
        meta: {
            provider: 'local_fallback',
            model: 'deterministic',
            warnings: errors.length ? errors : ['No AI provider configured']
        }
    };
};

const generateProposalDraft = async (context) => {
    const provider = String(process.env.PROPOSAL_AI_PROVIDER || 'auto').toLowerCase();
    const providers = provider === 'openai'
        ? ['openai']
        : provider === 'gemini'
            ? ['gemini']
            : ['openai', 'gemini'];

    const errors = [];
    for (const current of providers) {
        try {
            const result = current === 'openai'
                ? await generateWithOpenAI(context)
                : await generateWithGemini(context);
            const normalized = normalizeProposal(result.proposal, context);
            return {
                proposal: normalized,
                meta: { ...result.meta, confidence: normalized.confidence }
            };
        } catch (error) {
            errors.push(`${current}: ${error.message}`);
        }
    }

    const fallback = fallbackProposal(context, errors);
    const normalized = normalizeProposal(fallback.proposal, context);
    return {
        proposal: normalized,
        meta: { ...fallback.meta, confidence: normalized.confidence }
    };
};

module.exports = {
    BUILT_IN_TEMPLATES,
    generateProposalDraft,
    normalizeProposal
};
