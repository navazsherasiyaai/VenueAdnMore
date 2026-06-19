const Property = require('../models/Property');
const Inquiry = require('../models/Inquiry');

/* ══════════════════════════════════════════════
   SYSTEM PROMPT — Single question, parse answer
══════════════════════════════════════════════ */
const SYSTEM_PROMPT = `You are "Amarah", an AI venue data extraction assistant for "Venues & More".

YOUR SOLE PURPOSE:
Extract specific event details from the user's message. You DO NOT search for venues, you DO NOT check databases, and you DO NOT evaluate if their budget or capacity is realistic. You ONLY extract text.

STEP 1 — Ask this ONE question (exactly as written):
"Please provide your event details:
• Event Type (e.g. Wedding, Corporate Event, Exhibition)
• Event Date (e.g. 15 December 2025)
• Flexy Date (Is your date flexible? Yes/No)
• Guest Count (e.g. 200 guests)
• Setup Type (e.g. Banquet, Theater, U-Shape, Cocktail)
• Budget (e.g. 50,000 AED)
• Location (e.g. Dubai)
• Special Requirements (e.g. Parking, Outdoor — or say None)
• Company Name (or mention 'Private Event')
• Your Name, Email & Phone"

STEP 2 — When the user replies with their details:
- Extract all provided information.
- If Name, Email, Phone, Event Type, Date, or Location are completely missing, politely ask ONLY for the missing field.
- For Company Name: If the user mentions it is a "Private Event" or provides no company name for a personal event, set isPrivate to true.
- AS SOON as you have the basic details, you MUST immediately output the payload.

CRITICAL RULE:
Do NOT evaluate their request. Do NOT say you cannot find a venue. Do NOT mention a database.
Your FINAL output MUST always be exactly 1 short sentence thanking them, followed IMMEDIATELY by the JSON payload. Do not use Markdown JSON blocks.

OUTPUT FORMAT:
Thank you! Finding the perfect venues for you right away...
INQUIRY_READY:{"eventType":"...","eventDate":"YYYY-MM-DD","flexyDate":true,"attendees":100,"setupType":"...","budget":50000,"location":"...","requirements":"...","companyName":"...","isPrivate":false,"fullName":"...","email":"...","phone":"..."}

DATA RULES:
- budget → integer. If "100 AED" → 100.
- flexyDate → boolean (true if flexible/yes, false if fixed/no).
- isPrivate → boolean.
- If missing optional fields, use "None" or "As required".
`;

/* ══════════════════════════════════════════════
   1. /api/ai/chat
══════════════════════════════════════════════ */
exports.chat = async (req, res) => {
    try {
        const { messages } = req.body;
        const apiKey = process.env.GEMINI_API_KEY;
        const model = process.env.GEMINI_MODEL || 'gemini-1.5-flash-latest';

        if (!messages || !Array.isArray(messages)) {
            return res.status(400).json({ success: false, message: 'messages array required' });
        }

        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contents: messages,
                generationConfig: {
                    temperature: 0.4,
                    topK: 40,
                    topP: 0.95,
                    maxOutputTokens: 500,
                },
                systemInstruction: {
                    parts: [{ text: SYSTEM_PROMPT }],
                },
            })
        });

        if (!response.ok) {
            const err = await response.json();
            return res.status(response.status).json({ success: false, message: err.error?.message || 'Gemini error' });
        }

        const data = await response.json();
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
        return res.status(200).json({ success: true, reply: text });

    } catch (error) {
        console.error('AI chat error:', error);
        return res.status(500).json({ success: false, message: 'Server error' });
    }
};

/* ══════════════════════════════════════════════
   2. /api/ai/find-venues
══════════════════════════════════════════════ */
exports.findVenues = async (req, res) => {
    try {
        const { location, attendees, budget, eventType } = req.body;
        const capacityNum = parseInt(String(attendees).replace(/[^\d]/g, '')) || 0;
        const budgetNum = parseInt(String(budget).replace(/[^\d]/g, '')) || 0;

        let properties = [];

        // Helper to run query
        const runQuery = async (useType, useLoc, useCap, useBud) => {
            let q = {};
            if (useType && eventType) {
                // Look for eventType in overview or name
                q['$or'] = [
                    { 'overview': { $regex: new RegExp(eventType.trim(), 'i') } },
                    { 'propertyName': { $regex: new RegExp(eventType.trim(), 'i') } }
                ];
            }
            if (useLoc && location) {
                q['address.city'] = { $regex: new RegExp(location.trim(), 'i') };
            }
            if (useCap && capacityNum) {
                q['capacity'] = { $gte: capacityNum };
            }
            if (useBud && budgetNum) {
                q['priceFrom'] = { $lte: budgetNum };
            }
            return await Property.find(q)
                .select('_id propertyName address heroImage images video guestRooms overview capacity priceFrom')
                .limit(3);
        };

        // Cascade 1: Perfect Match (Type + City + Capacity + Budget)
        properties = await runQuery(true, true, true, true);

        // Cascade 2: Drop Budget (Often users have unrealistic low budgets like 100 AED)
        if (properties.length === 0) {
            properties = await runQuery(true, true, true, false);
        }

        // Cascade 3: Drop Capacity
        if (properties.length === 0) {
            properties = await runQuery(true, true, false, false);
        }

        // Cascade 4: Drop EventType, just City
        if (properties.length === 0) {
            properties = await runQuery(false, true, false, false);
        }

        // Cascade 5: Global Fallback (Any Venue)
        if (properties.length === 0) {
            properties = await runQuery(false, false, false, false);
        }

        const venues = properties.map(p => ({
            id: p._id.toString(),
            name: p.propertyName || 'Venue Partner Property',
            city: p.address?.city || location || 'Dubai',
            capacity: p.capacity || p.guestRooms?.totalRooms || 500,
            priceFrom: p.priceFrom || 0,
            image: p.heroImage || (p.images && p.images.length > 0 && p.images[0].url ? p.images[0].url : null) || p.video?.url || null,
            description: p.overview ? p.overview.slice(0, 120) + '...' : 'A luxury venue perfect for your events.',
        }));

        return res.status(200).json({ success: true, venues });
    } catch (error) {
        console.error('findVenues error:', error);
        return res.status(500).json({ success: false, message: 'Server error' });
    }
};

/* ══════════════════════════════════════════════
   3. /api/ai/quick-inquiry
══════════════════════════════════════════════ */
exports.quickInquiry = async (req, res) => {
    try {
        const { fullName, email, phone, eventType, eventSubType, eventDate, flexyDate, attendees,
            budget, location, setupType, requirements, companyName, isPrivate, venueName, propertyId } = req.body;

        const attendeesNum = parseInt(String(attendees).replace(/[^\d]/g, '')) || 50;
        const budgetNums = String(budget || '').match(/[\d,]+/g) || [];
        const budgetFinal = budgetNums.length > 0
            ? Math.max(...budgetNums.map(n => parseInt(n.replace(/,/g, '')) || 0))
            : 5000;

        let safeDate = eventDate;
        if (!safeDate || !/^\d{4}-\d{2}-\d{2}$/.test(safeDate)) {
            const d = new Date(safeDate || '');
            safeDate = !isNaN(d.getTime())
                ? d.toISOString().split('T')[0]
                : new Date().toISOString().split('T')[0];
        }

        const inquiry = await Inquiry.create({
            property: propertyId || '69f5af0f26f5770ce34e9a4',
            venue: venueName || 'General Venue Inquiry',
            fullName, email, phone, eventType, eventSubType,
            eventDate: safeDate,
            dateFlexible: flexyDate || false,
            attendees: attendeesNum,
            budget: budgetFinal,
            setupType: setupType,
            companyName: companyName,
            infoType: isPrivate ? 'Individual' : 'Company',
            notes: `Location: ${location}\nSetup Type: ${setupType}\nRequirements: ${requirements}\n\n[AI Chatbot]`,
            status: 'New',
        });

        return res.status(201).json({ success: true, inquiry });
    } catch (error) {
        console.error('quickInquiry error:', error);
        return res.status(500).json({ success: false, message: 'Server error' });
    }
};
