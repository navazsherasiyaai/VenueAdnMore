/**
 * websiteScannerService.js
 * Production-ready AI Website Property Scanner
 *
 * Flow:
 *  1. Crawl website with Playwright (JS-rendered) + plain fetch fallback
 *  2. Prioritise venue / event / meeting pages
 *  3. Run heuristic extraction (regex / keyword)
 *  4. Refine with OpenAI/Gemini AI extraction
 *  5. Normalise → save Property + embedded Venues to MongoDB
 */

'use strict';

const cheerio = require('cheerio');
const OpenAI = require('openai');
const { chromium } = require('playwright');
const Property = require('../models/Property');

let PDFParse = null;
try {
    ({ PDFParse } = require('pdf-parse'));
} catch {
    PDFParse = null;
}

// ─── Tunables ─────────────────────────────────────────────────────────────────
const MAX_PAGES = Number(process.env.SCANNER_MAX_PAGES || 60);
const MAX_DEPTH = Number(process.env.SCANNER_MAX_DEPTH || 2);
const MAX_PAGE_TEXT = Number(process.env.SCANNER_MAX_PAGE_TEXT || 15000);
const MAX_AI_PAGES = 60;
const SCRAPEDO_API_URL = 'https://api.scrape.do/';
const REQUEST_TIMEOUT_MS = Number(process.env.SCANNER_REQUEST_TIMEOUT_MS || 15000);
const SCRAPEDO_TIMEOUT_MS = Number(process.env.SCRAPEDO_TIMEOUT_MS || 45000);
const PLAYWRIGHT_TIMEOUT_MS = Number(process.env.SCANNER_PLAYWRIGHT_TIMEOUT_MS || process.env.SCANNER_PUPPETEER_TIMEOUT_MS || 35000);
const PAGE_SCAN_TIMEOUT_MS = Number(process.env.SCANNER_PAGE_TIMEOUT_MS || 70000);
const SCAN_JOB_TIMEOUT_MS = Number(process.env.SCANNER_JOB_TIMEOUT_MS || 900000);
const OPENAI_TIMEOUT_MS = Number(process.env.SCANNER_OPENAI_TIMEOUT_MS || 60000);
const GEMINI_TIMEOUT_MS = Number(process.env.SCANNER_GEMINI_TIMEOUT_MS || 90000);
const REQUIRE_AI_EXTRACTION = process.env.SCANNER_REQUIRE_AI !== 'false';
const SCANNER_AI_PROVIDER = (process.env.SCANNER_AI_PROVIDER || 'auto').toLowerCase();
const MIN_PAGES_BEFORE_FAST_STOP = Number(process.env.SCANNER_MIN_PAGES_BEFORE_FAST_STOP || 8);
const MIN_VENUES_BEFORE_FAST_STOP = Number(process.env.SCANNER_MIN_VENUES_BEFORE_FAST_STOP || 100);
const SCRAPEDO_MIN_QUALITY_SCORE = Number(process.env.SCRAPEDO_MIN_QUALITY_SCORE || 125);
const MAX_PDFS_TO_PARSE = Number(process.env.SCANNER_MAX_PDFS_TO_PARSE || 12);
const MAX_PDF_TEXT = Number(process.env.SCANNER_MAX_PDF_TEXT || 18000);
const PDF_PARSE_TIMEOUT_MS = Number(process.env.SCANNER_PDF_TIMEOUT_MS || 45000);
const MIN_VENUE_CONFIDENCE = Number(process.env.SCANNER_MIN_VENUE_CONFIDENCE || 70);

// ─── Keyword lists ────────────────────────────────────────────────────────────
const PRIORITY_KEYWORDS = [
    'venue', 'venues', 'event-space', 'meeting-room', 'meeting-space',
    'ballroom', 'conference', 'wedding', 'weddings', 'banquet', 'event',
    'gallery', 'facilities', 'rooms', 'spaces', 'floorplan', 'capacity', 'contact',
    'meeting', 'meetings', 'boardroom', 'floor-plan', 'fact-sheet', 'catering',
    'dining', 'brochure', 'location', 'amenities', 'services', 'restaurants', 'suites',
    'accommodations', 'map', 'directions', 'factsheet'
];

const VENUE_KEYWORDS = [
    'ballroom', 'meeting room', 'meeting space', 'conference room', 'conference',
    'banquet hall', 'banquet', 'hall', 'salon', 'terrace', 'garden', 'lawn',
    'rooftop', 'boardroom', 'pre-function', 'function room', 'event space',
    'event hall', 'breakout room', 'auditorium', 'amphitheatre', 'amphitheater',
    'pavilion', 'marquee', 'chapel', 'loft', 'courtyard',
    'poolside', 'beachside', 'beach venue', 'venue'
];

const SOURCE_TYPES = ['website', 'pdf', 'floorplan', 'capacity_chart', 'factsheet'];

const SOURCE_PRIORITY = {
    website: 1,
    pdf: 2,
    factsheet: 3,
    floorplan: 4,
    capacity_chart: 5
};

const LAYOUT_ALIASES = {
    theatre: 'Theatre',
    theater: 'Theatre',
    classroom: 'Classroom',
    'u shape': 'U Shape',
    'u-shape': 'U Shape',
    ushape: 'U Shape',
    boardroom: 'Boardroom',
    reception: 'Reception',
    banquet: 'Banquet',
    cabaret: 'Cabaret',
    'hollow square': 'Hollow Square',
    hollowsquare: 'Hollow Square',
    cocktail: 'Cocktail'
};

const ALLOWED_LAYOUT_TYPES = Object.values(LAYOUT_ALIASES);

const VIEW_PATTERNS = [
    ['Beach View', /\bbeach\s+view\b/i],
    ['Burj Khalifa View', /\bburj\s+khalifa\s+view\b/i],
    ['Canal View', /\bcanal\s+view\b/i],
    ['City View', /\bcity\s+view\b/i],
    ['Creek View', /\bcreek\s+view\b/i],
    ['Desert View', /\bdesert\s+view\b/i],
    ['Garden View', /\bgarden\s+view\b/i],
    ['Golf Course View', /\bgolf\s+course\s+view\b/i],
    ['Harbor View', /\bharbou?r\s+view\b/i],
    ['Historical Site View', /\bhistorical\s+site\s+view\b/i],
    ['Lagoon View', /\blagoon\s+view\b/i],
    ['Lake View', /\blake\s+view\b/i],
    ['Landmark View', /\blandmark\s+view\b/i],
    ['Meadow/Field', /\b(?:meadow|field|meadow\/field)\b/i],
    ['No View', /\bno\s+view\b/i],
    ['Ocean View', /\bocean\s+view\b/i],
    ['Partial Sea View', /\bpartial\s+sea\s+view\b/i],
    ['Polo View', /\bpolo\s+view\b/i],
    ['Pool View', /\bpool\s+view\b/i],
    ['Sea View', /\bsea\s+view\b/i],
    ['Skyline View', /\bskyline\s+view\b/i],
    ['Street View', /\bstreet\s+view\b/i],
    ['Sunrise View', /\bsunrise\s+view\b/i],
    ['Sunset View', /\bsunset\s+view\b/i],
    ['Track View', /\btrack\s+view\b/i],
    ['Urban View', /\burban\s+view\b/i]
];

const AMENITY_KEYWORDS = [
    'wifi', 'parking', 'valet', 'pool', 'spa', 'fitness', 'gym', 'beach',
    'restaurant', 'bar', 'airport transfer', 'business center', 'concierge',
    'wheelchair', 'accessibility'
];

const AV_KEYWORDS = [
    'projector', 'screen', 'microphone', 'sound system', 'pa system', 'lighting',
    'stage', 'dance floor', 'led wall', 'video conferencing', 'hybrid meeting'
];

const FOOD_KEYWORDS = [
    'buffet', 'coffee break', 'canapes', 'cocktail', 'gala dinner', 'breakfast',
    'lunch', 'dinner', 'catering', 'halal', 'vegetarian', 'vegan', 'kosher'
];

const MONTHS = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
];

const CITY_HINTS = [
    'Dubai', 'Abu Dhabi', 'Sharjah', 'Ajman', 'Ras Al Khaimah', 'Ras Al-Khaimah',
    'Doha', 'Riyadh', 'Jeddah', 'Manama', 'Muscat', 'Kuwait City', 'London',
    'Singapore', 'Mumbai', 'Delhi', 'Bengaluru', 'Hyderabad', 'Chennai', 'Goa'
];

// ─── Tiny utilities ───────────────────────────────────────────────────────────
const uniq = (items) => [...new Set((items || []).filter(Boolean))];

const compactText = (v = '') =>
    String(v).replace(/\s+/g, ' ').replace(/\u00a0/g, ' ').trim();

const truncate = (v = '', max = MAX_PAGE_TEXT) => {
    const t = compactText(v);
    return t.length > max ? `${t.slice(0, max)}…` : t;
};

const seconds = (ms) => Math.round(ms / 1000);

const withTimeout = (promise, ms, label) =>
    new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${label} timed out after ${seconds(ms)}s`)), ms);
        Promise.resolve(promise)
            .then(resolve)
            .catch(reject)
            .finally(() => clearTimeout(timer));
    });

const fetchWithTimeout = async (url, options = {}, ms = REQUEST_TIMEOUT_MS, label = 'Request') => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);

    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } catch (error) {
        if (error.name === 'AbortError') {
            throw new Error(`${label} timed out after ${seconds(ms)}s`);
        }
        throw error;
    } finally {
        clearTimeout(timer);
    }
};

const assertWithinDeadline = (deadline, label = 'Website scan') => {
    if (deadline && Date.now() > deadline) {
        throw new Error(`${label} timed out after ${seconds(SCAN_JOB_TIMEOUT_MS)}s`);
    }
};

const normalizeWebsiteUrl = (raw) => {
    if (!raw || typeof raw !== 'string') throw new Error('Website URL is required');
    const withProto = /^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`;
    const p = new URL(withProto);
    p.hash = '';
    return p.toString();
};

const hostKey = (url) => new URL(url).hostname.replace(/^www\./i, '').toLowerCase();

const toAbsoluteUrl = (href, base) => {
    if (!href) return null;
    if (/^(mailto:|tel:|javascript:|#)/i.test(href)) return null;
    try { const p = new URL(href, base); p.hash = ''; return p.toString(); }
    catch { return null; }
};

const stripTracking = (raw) => {
    try {
        const p = new URL(raw);
        ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid']
            .forEach(k => p.searchParams.delete(k));
        p.hash = '';
        return p.toString();
    } catch { return raw; }
};

const isSameDomain = (url, root) => { try { return hostKey(url) === root; } catch { return false; } };

const pickPropertyName = (url, pages, jsonLd) => {
    // 1. Try JSON-LD
    const fromLd = jsonLd.find(obj => obj['@type'] === 'Hotel' || obj['@type'] === 'LodgingBusiness')?.name;
    if (fromLd) return compactText(fromLd);

    // 2. Try Title of home page
    const home = pages.find(p => p.url === url || p.depth === 0);
    if (home?.title) {
        let t = home.title.split(/[|–-]/)[0].trim();
        // Clean common suffixes and Hyatt/Marriott slugs
        t = t.replace(/\b(auhgh|auh|dxb|doh|ryd|hotel|resort|official site|luxury hotel|luxury resort)\b/gi, '').trim();
        if (t.length > 5) return compactText(t);
    }

    // 3. Fallback to URL path
    try {
        const parts = new URL(url).pathname.split('/').filter(Boolean);
        const last = parts[parts.length - 1] || '';
        return last.split('-').map(w => {
            if (w.toLowerCase() === 'auhgh') return ''; // specific Hyatt slug
            return w.charAt(0).toUpperCase() + w.slice(1);
        }).filter(Boolean).join(' ');
    } catch { return 'New Property'; }
};

const isLikelyAsset = (url) =>
    /\.(jpg|jpeg|png|gif|webp|svg|mp4|mov|avi|zip|docx?|xlsx?|pptx?)($|\?)/i.test(url);

const scoreUrl = (url) => {
    const lower = decodeURIComponent(url).toLowerCase();
    return PRIORITY_KEYWORDS.reduce((s, kw) => s + (lower.includes(kw) ? 8 : 0), 0);
};

const isLowValueScanUrl = (url) => {
    try {
        const parsed = new URL(url);
        const path = decodeURIComponent(parsed.pathname).toLowerCase();
        const segments = path.split('/').filter(Boolean);
        const last = segments[segments.length - 1] || '';
        const hasVenueIntent = /(venue|venues|meeting|meetings|event|events|wedding|weddings|ballroom|conference|capacity|floor|banquet|special-events)/i.test(path);

        if (hasVenueIntent) return false;
        if (/(booking|book-now|reservation|reservations|offer|offers|deal|deals|experience|experiences|attractions|privacy|terms|login|signin|signup|account|cart|checkout)/i.test(path)) return true;
        if (segments.includes('rooms') && /^[a-z0-9]{3,5}$/i.test(last)) return true;
        if (/^[a-z]{3,5}\d?$/i.test(last) && segments.length > 4) return true;

        return false;
    } catch {
        return false;
    }
};

const humanizeFromUrl = (url) => {
    try {
        const p = new URL(url);
        const seg = decodeURIComponent(p.pathname.split('/').filter(Boolean).pop() || p.hostname);
        return compactText(
            seg.replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ')
                .replace(/\b\w/g, c => c.toUpperCase())
        );
    } catch { return 'Document'; }
};

const normalizeSourceType = (source) => {
    const s = compactText(source || '').toLowerCase();
    return SOURCE_TYPES.includes(s) ? s : '';
};

const classifyPdfSource = (pdf = {}) => {
    const label = `${pdf.title || ''} ${pdf.url || ''}`.toLowerCase();
    const hay = `${label} ${pdf.text || ''}`.toLowerCase();
    if (/\b(capacity|capacities|seating)\b/.test(label) ||
        (/\b(capacity|capacities|seating|setup|set-up|theatre|theater|classroom|u[-\s]?shape|boardroom|banquet|cabaret|hollow square|cocktail|reception)\b/.test(hay) &&
            /\b(chart|table|matrix|capacity|capacities|seating)\b/.test(hay))) {
        return 'capacity_chart';
    }
    if (/\b(fact\s*sheet|factsheet|fact-sheet|brochure|specification|specifications)\b/.test(label)) {
        return 'factsheet';
    }
    if (/\b(floor\s*plan|floorplan|floor-plan|layout|layouts|dimensions?|dimensioned|area|sq\s*m|sq\s*ft|sqm|sqft|m2|ft2)\b/.test(hay)) {
        return 'floorplan';
    }
    if (/\b(fact\s*sheet|factsheet|fact-sheet|brochure|specification|specifications)\b/.test(hay)) {
        return 'factsheet';
    }
    return 'pdf';
};

const extractExplicitView = (text = '') => {
    const match = VIEW_PATTERNS.find(([, pattern]) => pattern.test(text));
    return match ? match[0] : '';
};

const normalizeLayoutType = (value = '') => {
    const key = compactText(value).toLowerCase().replace(/[_/]+/g, ' ');
    return LAYOUT_ALIASES[key] || LAYOUT_ALIASES[key.replace(/\s+/g, '')] || '';
};

const bestSource = (...sources) =>
    sources
        .map(normalizeSourceType)
        .filter(Boolean)
        .sort((a, b) => (SOURCE_PRIORITY[b] || 0) - (SOURCE_PRIORITY[a] || 0))[0] || '';

const getScrapeDoToken = () =>
    process.env.SCRAPEDO_TOKEN ||
    process.env.SCRAPE_DO_TOKEN ||
    process.env.SCRAPEDO_API_KEY ||
    '';

let scrapeDoUnavailableUntil = 0;

const markScrapeDoUnavailable = () => {
    scrapeDoUnavailableUntil = Date.now() + Number(process.env.SCRAPEDO_UNAVAILABLE_RETRY_MS || 10 * 60 * 1000);
};

const isScrapeDoAvailable = () =>
    Boolean(getScrapeDoToken()) && Date.now() >= scrapeDoUnavailableUntil;

const shouldUseScrapeDoFirst = () =>
    isScrapeDoAvailable() && process.env.SCRAPEDO_FIRST !== 'false';

const parseSrcset = (srcset = '') =>
    srcset
        .split(',')
        .map(part => compactText(part).split(/\s+/)[0])
        .filter(Boolean);

const decodeEscapedHtml = (value = '') =>
    String(value)
        .replace(/\\u002F/gi, '/')
        .replace(/\\u0026/gi, '&')
        .replace(/\\u003D/gi, '=')
        .replace(/\\u003F/gi, '?')
        .replace(/\\u003A/gi, ':')
        .replace(/\\\//g, '/')
        .replace(/&amp;/gi, '&')
        .replace(/&quot;/gi, '"')
        .replace(/&#x27;|&#39;/gi, "'");

const cleanUrlCandidate = (value = '') =>
    decodeEscapedHtml(value)
        .trim()
        .replace(/^[("'`\[]+/, '')
        .replace(/[)"'`\],;]+$/, '');

const unwrapImageProxyUrl = (absoluteUrl) => {
    try {
        const parsed = new URL(absoluteUrl);
        const nested = parsed.searchParams.get('url') ||
            parsed.searchParams.get('src') ||
            parsed.searchParams.get('image') ||
            parsed.searchParams.get('img');

        if (!nested) return absoluteUrl;
        const decoded = decodeURIComponent(cleanUrlCandidate(nested));
        return toAbsoluteUrl(decoded, absoluteUrl) || absoluteUrl;
    } catch {
        return absoluteUrl;
    }
};

const isUsableImageUrl = (url = '') => {
    const lower = cleanUrlCandidate(url).toLowerCase();
    if (!lower || /\.(svg|gif|ico|css|js|json|xml)($|[?#/])/i.test(lower)) return false;
    if (/(favicon|sprite|logo|icon|placeholder|blank|transparent|tracking-pixel)/i.test(lower) &&
        !/(venue|meeting|event|wedding|ballroom|conference|gallery|photo|image|room|hotel|resort|restaurant)/i.test(lower)) {
        return false;
    }
    if (/\.(jpg|jpeg|png|webp|avif)($|[?#/])/i.test(lower)) return true;
    return /(image|img|photo|gallery|media|assets|uploads|cdn|cloudinary|scene7|dam|contentful|akamai)/i.test(lower);
};

const normalizeImageUrl = (src, baseUrl) => {
    const cleaned = cleanUrlCandidate(src);
    if (!cleaned) return null;
    const absolute = toAbsoluteUrl(cleaned, baseUrl);
    if (!absolute) return null;
    const unwrapped = unwrapImageProxyUrl(absolute);
    return isUsableImageUrl(unwrapped) ? stripTracking(unwrapped) : null;
};

const canonicalMediaKey = (url = '') => {
    try {
        const parsed = new URL(url);
        [
            'imwidth', 'imheight', 'width', 'height', 'w', 'h', 'q', 'quality',
            'fit', 'crop', 'auto', 'format', 'fm', 'dpr'
        ].forEach(param => parsed.searchParams.delete(param));
        parsed.hash = '';
        return parsed.toString().toLowerCase();
    } catch {
        return compactText(url).toLowerCase();
    }
};

const uniqByMediaKey = (items, getUrl = item => item) => {
    const seen = new Set();
    return safeArray(items).filter(item => {
        const key = canonicalMediaKey(getUrl(item));
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
};

const extractImageUrlsFromHtml = (html, baseUrl) => {
    const normalised = decodeEscapedHtml(html || '');
    const candidates = [];
    const patterns = [
        /https?:\/\/[^\s"'<>\\)]+/gi,
        /["'`](\/[^"'`<>\\)]*\.(?:jpg|jpeg|png|webp|avif)(?:\?[^"'`<>\\)]*)?)["'`]/gi,
        /\b(?:src|data-src|data-original|data-lazy-src|data-image|poster|content|href)\s*=\s*["']([^"']{3,900})["']/gi,
        /["'](?:url|src|image|images|imageUrl|image_url|thumbnail|thumbnailUrl|poster)["']\s*:\s*["']([^"']{3,900})["']/gi,
        /url\(["']?([^"')]+)["']?\)/gi
    ];

    patterns.forEach((pattern, index) => {
        let match;
        while ((match = pattern.exec(normalised)) !== null) {
            const value = index === 0 ? match[0] : match[1];
            if (value) candidates.push(value);
        }
    });

    return uniq(candidates.map(src => normalizeImageUrl(src, baseUrl)).filter(Boolean)).slice(0, 120);
};

const extractUrlsFromHtml = (html, baseUrl) => {
    const normalised = String(html || '')
        .replace(/\\u002F/g, '/')
        .replace(/\\\//g, '/');

    const absoluteUrls = normalised.match(/https?:\/\/[^\s"'<>\\)]+/gi) || [];
    const relativeMatches = [];
    const relativePattern = /["'](\/[^"'<> ]*(?:venue|venues|meeting|meetings|event|events|wedding|weddings|ballroom|conference|special-events|hotel-info|rooms|dining|restaurant|gallery|photo|capacity|floor)[^"'<> ]*)["']/gi;
    let match;

    while ((match = relativePattern.exec(normalised)) !== null) {
        relativeMatches.push(match[1]);
    }

    return uniq([...absoluteUrls, ...relativeMatches]
        .map(url => toAbsoluteUrl(url, baseUrl))
        .filter(Boolean)
        .map(stripTracking));
};

const buildLikelyChildUrls = (startUrl) => {
    const sections = [
        'special-events',
        'meetings',
        'meetings-and-events',
        'events',
        'weddings',
        'hotel-info',
        'rooms',
        'dining',
        'amenities',
        'gallery',
        'location'
    ];

    try {
        const parsed = new URL(startUrl);
        const basePath = parsed.pathname.replace(/\/+$/, '');
        return uniq(sections.map(section => {
            const child = new URL(parsed.toString());
            child.pathname = `${basePath}/${section}`;
            child.hash = '';
            return child.toString();
        }));
    } catch {
        return [];
    }
};

const hasUsefulVenueSignal = (text = '') =>
    /(venue|meeting|meetings|event space|event spaces|ballroom|boardroom|conference|wedding|capacity|guests|pax|sq\s*m|sq\s*ft|square meters|square feet)/i.test(text);

const scoreHtmlQuality = (html = '', url = '') => {
    const $ = cheerio.load(html);
    const text = compactText($.text());
    const hay = `${url} ${text}`.toLowerCase();
    const linkCount = (html.match(/<a\s/gi) || []).length;
    const imageCount = extractImageUrlsFromHtml(html, url).length;
    const capacitySignals = (hay.match(/\b(capacity|guests?|pax|people|sq\s*m|sq\s*ft|square meters|square feet)\b/g) || []).length;
    const venueSignals = VENUE_KEYWORDS.reduce((count, keyword) => count + (hay.includes(keyword) ? 1 : 0), 0);
    const blocked = /(captcha|access denied|enable javascript|robot check|cloudflare|attention required|temporarily unavailable|rotation_failed|forbidden)/i.test(hay);

    let score = 0;
    score += Math.min(text.length / 90, 90);
    score += Math.min(linkCount, 35);
    score += Math.min(imageCount * 3, 60);
    score += Math.min(capacitySignals * 12, 120);
    score += Math.min(venueSignals * 15, 150);
    score += scoreUrl(url);
    if (hasUsefulVenueSignal(hay)) score += 50;
    if (blocked) score -= 400;
    return Math.round(score);
};

const looksSparseHtml = (html = '') => {
    const text = compactText(cheerio.load(html).text());
    const linkCount = (html.match(/<a\s/gi) || []).length;
    if (hasUsefulVenueSignal(text) && text.length > 700) return false;
    return text.length < 1400 && linkCount < 4;
};

const requestScrapeDo = async (url, options = {}) => {
    const token = getScrapeDoToken();
    if (!token) throw new Error('Scrape.do token is not configured');
    if (!isScrapeDoAvailable()) throw new Error('Scrape.do is temporarily unavailable');

    const apiUrl = new URL(SCRAPEDO_API_URL);
    apiUrl.searchParams.set('token', token);
    apiUrl.searchParams.set('url', url);
    apiUrl.searchParams.set('super', process.env.SCRAPEDO_SUPER || 'true');

    if (options.render !== undefined) {
        apiUrl.searchParams.set('render', String(options.render));
    }

    if (process.env.SCRAPEDO_GEO_CODE) {
        apiUrl.searchParams.set('geoCode', process.env.SCRAPEDO_GEO_CODE);
    }

    const res = await fetchWithTimeout(apiUrl.toString(), {
        headers: {
            'User-Agent': 'VenuePartnerScanner/1.0',
            Accept: 'text/html,application/xhtml+xml,application/pdf,*/*;q=0.8'
        },
        redirect: 'follow'
    }, SCRAPEDO_TIMEOUT_MS, 'Scrape.do request');

    let contentType = res.headers.get('content-type') || '';
    let body = await res.text();
    if (!res.ok) {
        if (res.status === 401 || /monthly request limit exceeded|quota|invalid token|unauthorized/i.test(body)) {
            markScrapeDoUnavailable();
        }
        throw new Error(`Scrape.do HTTP ${res.status}: ${body.slice(0, 220)}`);
    }

    if (/application\/json/i.test(contentType)) {
        try {
            const parsed = JSON.parse(body);
            if (parsed.ErrorCode || parsed.ErrorType || parsed.StatusCode >= 400) {
                if (/monthly request limit exceeded|quota|invalid token|unauthorized/i.test(JSON.stringify(parsed))) {
                    markScrapeDoUnavailable();
                }
                throw new Error(parsed.Message?.join?.(' ') || parsed.ErrorType || 'Scrape.do JSON error');
            }
            const htmlPayload = parsed.html || parsed.body || parsed.content || parsed.result?.html || parsed.result?.body;
            if (typeof htmlPayload === 'string' && htmlPayload.trim()) {
                body = htmlPayload;
                contentType = 'text/html';
            }
        } catch (error) {
            if (error.message !== 'Unexpected end of JSON input') {
                throw error;
            }
        }
    }

    if (/application\/pdf/i.test(contentType) || /\.pdf($|\?)/i.test(url)) {
        return { url, contentType, isPdf: true, html: '', provider: 'scrapedo' };
    }

    if (!body || looksSparseHtml(body)) {
        throw new Error(`Scrape.do returned sparse content (${body.length} bytes)`);
    }

    return {
        url,
        contentType: contentType || 'text/html',
        html: body,
        isPdf: false,
        isSkippedAsset: false,
        provider: 'scrapedo',
        qualityScore: scoreHtmlQuality(body, url)
    };
};

const fetchWithScrapeDo = async (url) => {
    const attempts = process.env.SCRAPEDO_RENDER_FIRST === 'true'
        ? [{ render: true }, { render: false }, {}]
        : [{ render: false }, {}, { render: true }];

    const errors = [];
    const successes = [];
    for (const attempt of attempts) {
        try {
            const result = await requestScrapeDo(url, attempt);
            successes.push(result);
            if (result.qualityScore >= SCRAPEDO_MIN_QUALITY_SCORE || process.env.SCRAPEDO_COMPARE_RENDER === 'false') {
                return result;
            }
        } catch (error) {
            errors.push(error.message);
        }
    }

    if (successes.length) {
        return successes.sort((a, b) => (b.qualityScore || 0) - (a.qualityScore || 0))[0];
    }

    throw new Error(`Scrape.do failed: ${errors.join(' | ')}`);
};

// ─── Playwright browser (singleton) ──────────────────────────────────────────
let _browser = null;
const getBrowser = async () => {
    if (!_browser || !_browser.isConnected()) {
        _browser = await withTimeout(chromium.launch({
            headless: true,
            args: [
                '--no-sandbox',
                '--disable-blink-features=AutomationControlled',
                '--disable-dev-shm-usage'
            ]
        }), PLAYWRIGHT_TIMEOUT_MS, 'Browser launch');
    }
    return _browser;
};

const fetchWithPlaywright = async (url) => {
    const browser = await getBrowser();
    const context = await browser.newContext({
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        extraHTTPHeaders: { 'Accept-Language': 'en-US,en;q=0.9' }
    });
    const page = await context.newPage();
    try {
        await page.addInitScript(() => {
            Object.defineProperty(navigator, 'webdriver', { get: () => false });
        });

        let response;
        try {
            response = await page.goto(url, { waitUntil: 'networkidle', timeout: PLAYWRIGHT_TIMEOUT_MS });
        } catch {
            response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: Math.min(15000, PLAYWRIGHT_TIMEOUT_MS) });
        }

        // Scroll multiple times for Hyatt/Marriott infinite loaders
        await page.evaluate(async () => {
            for (let i = 0; i < 3; i++) {
                window.scrollTo(0, document.body.scrollHeight);
                await new Promise(r => setTimeout(r, 600));
            }
        }).catch(() => { });
        await new Promise(r => setTimeout(r, 2000));

        const html = await page.content();
        const contentType = response?.headers()?.['content-type'] || 'text/html';
        const finalUrl = page.url() || url;
        await context.close();
        return { url: finalUrl, contentType, html, isPdf: false, isSkippedAsset: false };
    } catch (err) {
        await context.close().catch(() => { });
        throw err;
    }
};

// ─── Page fetch (fetch → Playwright → Firecrawl) ─────────────────────────────
const fetchPage = async (url) => {
    let scrapeDoError = null;

    if (shouldUseScrapeDoFirst()) {
        try {
            return await fetchWithScrapeDo(url);
        } catch (err) {
            scrapeDoError = err;
        }
    }

    try {
        const res = await fetchWithTimeout(url, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                Accept: 'text/html,application/xhtml+xml,*/*;q=0.8'
            },
            redirect: 'follow'
        }, REQUEST_TIMEOUT_MS, 'Website request');

        const contentType = res.headers.get('content-type') || '';

        if ([403, 401, 503, 429].includes(res.status)) throw new Error(`Protected: ${res.status}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        if (/application\/pdf/i.test(contentType) || /\.pdf($|\?)/i.test(url))
            return { url: res.url || url, contentType, isPdf: true, html: '' };

        if (!/text\/html|application\/xhtml/i.test(contentType))
            return { url: res.url || url, contentType, isSkippedAsset: true, html: '' };

        const html = await res.text();
        if (isScrapeDoAvailable() && looksSparseHtml(html)) {
            try {
                return await fetchWithScrapeDo(url);
            } catch (err) {
                scrapeDoError = err;
            }
        }

        return { url: res.url || url, contentType, html };
    } catch {
        // Playwright fallback
        if (!/\.pdf($|\?)/i.test(url)) {
            try { return await withTimeout(fetchWithPlaywright(url), PLAYWRIGHT_TIMEOUT_MS + 10000, 'Browser render'); } catch (puppErr) {
                if (isScrapeDoAvailable() && !shouldUseScrapeDoFirst()) {
                    try {
                        return await fetchWithScrapeDo(url);
                    } catch (err) {
                        scrapeDoError = err;
                    }
                }

                // Firecrawl last resort
                if (process.env.FIRECRAWL_API_KEY) {
                    try {
                        const FC = require('@mendable/firecrawl-js');
                        const app = new (FC.default || FC)({ apiKey: process.env.FIRECRAWL_API_KEY });
                        const r = await app.scrapeUrl(url, { formats: ['html'] });
                        if (r?.html) return { url: r.metadata?.sourceURL || url, contentType: 'text/html', html: r.html };
                    } catch { /* silent */ }
                }
                if (scrapeDoError) throw new Error(`${puppErr.message}; Scrape.do failed: ${scrapeDoError.message}`);
                throw puppErr;
            }
        }
        throw new Error('Fetch failed');
    }
};

// ─── HTML parsing ─────────────────────────────────────────────────────────────
const parsePdfText = async (pdf) => {
    if (!PDFParse) throw new Error('pdf-parse is not available');

    const parser = new PDFParse({ url: pdf.url });
    try {
        const result = await withTimeout(parser.getText(), PDF_PARSE_TIMEOUT_MS, `PDF parse ${pdf.title || pdf.url}`);
        return truncate(result?.text || '', MAX_PDF_TEXT);
    } finally {
        await parser.destroy().catch(() => { });
    }
};

const enrichPdfsWithText = async (pdfs, warnings, onProgress = () => { }, deadline = null) => {
    const uniquePdfs = uniq((pdfs || []).map(p => p.url))
        .map(url => {
            const base = (pdfs || []).find(p => p.url === url) || {};
            return {
                url,
                title: compactText(base.title || humanizeFromUrl(url)),
                text: compactText(base.text || ''),
                sourceType: classifyPdfSource(base)
            };
        });

    if (!uniquePdfs.length) return [];

    if (!PDFParse) {
        warnings.push('PDF parser is unavailable; using PDF URLs/titles only.');
        return uniquePdfs;
    }

    const parseQueue = [...uniquePdfs]
        .sort((a, b) => (SOURCE_PRIORITY[classifyPdfSource(b)] || 0) - (SOURCE_PRIORITY[classifyPdfSource(a)] || 0))
        .slice(0, MAX_PDFS_TO_PARSE);

    for (const pdf of parseQueue) {
        assertWithinDeadline(deadline);
        try {
            onProgress(`Reading PDF: ${pdf.title}`);
            pdf.text = await parsePdfText(pdf);
            pdf.sourceType = classifyPdfSource(pdf);
        } catch (error) {
            warnings.push(`Could not read PDF ${pdf.url}: ${error.message}`);
        }
    }

    return uniquePdfs.map(pdf => parseQueue.find(item => item.url === pdf.url) || pdf);
};

const extractJsonLd = ($) => {
    const blocks = [];
    $('script[type="application/ld+json"]').each((_, el) => {
        try { blocks.push(JSON.parse($(el).contents().text())); } catch { /* ignore */ }
    });
    return blocks;
};

const extractUsefulScriptText = ($) => {
    const snippets = [];
    const usefulPattern = /(venue|meeting|meetings|event|events|ballroom|boardroom|conference|capacity|guests?|pax|sq\s*m|sq\s*ft|square meters|square feet|image|photo|gallery|restaurant|dining|amenit|address|telephone|phone|email)/i;

    $('script').each((_, el) => {
        const raw = decodeEscapedHtml($(el).contents().text() || '');
        if (!raw || !usefulPattern.test(raw)) return;
        if (/\b(utag_data|__ENV|NEXT_PUBLIC_|webpack|tealium|dataLayer|analytics|gtag|GTM-|window\s*[\[.])\b/i.test(raw)) return;

        const cleaned = raw
            .replace(/<[^>]+>/g, ' ')
            .replace(/[{}\[\]",:]/g, ' ');

        if (cleaned.length <= 4500) {
            snippets.push(cleaned);
            return;
        }

        const indexes = [];
        let match;
        const matcher = new RegExp(usefulPattern.source, 'gi');
        while ((match = matcher.exec(cleaned)) !== null && indexes.length < 10) {
            indexes.push(match.index);
        }

        indexes.forEach(index => {
            const start = Math.max(0, index - 900);
            const end = Math.min(cleaned.length, index + 1800);
            snippets.push(cleaned.slice(start, end));
        });
    });

    return truncate(snippets.join(' '), Math.min(MAX_PAGE_TEXT, 12000));
};

const extractPageData = (url, html) => {
    const $ = cheerio.load(html);
    const jsonLd = extractJsonLd($);
    const usefulScriptText = extractUsefulScriptText($);
    const embeddedLinks = extractUrlsFromHtml(html, url);
    const embeddedImages = extractImageUrlsFromHtml(html, url);
    $('script, style, noscript, iframe').remove();

    const title = compactText($('title').first().text());
    const description = compactText(
        $('meta[name="description"]').attr('content') ||
        $('meta[property="og:description"]').attr('content') || ''
    );
    const h1 = compactText($('h1').first().text());
    const headings = $('h1,h2,h3').map((_, el) => compactText($(el).text())).get().filter(Boolean).slice(0, 200);
    const bodyText = truncate(`${usefulScriptText} ${$('body').text()}`);

    const domLinks = $('a[href], link[href]').map((_, el) => toAbsoluteUrl($(el).attr('href'), url)).get()
        .filter(Boolean).map(stripTracking);
    const links = uniq([...domLinks, ...embeddedLinks]);

    const images = [];
    const addImage = (src, label = '', titleLabel = '') => {
        const absolute = normalizeImageUrl(src, url);
        if (!absolute) return;
        images.push({
            url: absolute,
            alt: compactText(label),
            title: compactText(titleLabel)
        });
    };

    $('img').each((_, el) => {
        ['src', 'data-src', 'data-original', 'data-lazy-src'].forEach(attr => addImage($(el).attr(attr), $(el).attr('alt'), $(el).attr('title')));
        parseSrcset($(el).attr('srcset')).forEach(src => addImage(src, $(el).attr('alt'), $(el).attr('title')));
    });

    $('source').each((_, el) => {
        parseSrcset($(el).attr('srcset')).forEach(src => addImage(src, $(el).attr('alt'), $(el).attr('title')));
    });

    $('meta[property="og:image"], meta[name="twitter:image"], meta[itemprop="image"], link[rel="preload"][as="image"], link[rel="image_src"]').each((_, el) => {
        addImage($(el).attr('content') || $(el).attr('href'));
    });

    $('[style*="background"]').each((_, el) => {
        const style = $(el).attr('style') || '';
        const match = style.match(/url\(["']?([^"')]+)["']?\)/i);
        if (match) addImage(match[1]);
    });

    embeddedImages.forEach(src => addImage(src));

    const pdfs = links.filter(l => /\.pdf($|\?)/i.test(l))
        .map(l => ({ url: l, title: humanizeFromUrl(l) }));

    return {
        url, title, description, h1, headings,
        text: bodyText,
        links: uniq(links),
        images: uniq(images.map(img => img.url)).map(imageUrl => images.find(img => img.url === imageUrl)).slice(0, 60),
        pdfs,
        jsonLd,
        score: scoreUrl(url)
    };
};

// ─── Crawler ─────────────────────────────────────────────────────────────────
const crawlWebsite = async (startUrl, onProgress = () => { }, deadline = null) => {
    onProgress('Crawling Website');
    const rootHost = hostKey(startUrl);
    const visited = new Set();
    const queue = [
        { url: startUrl, depth: 0, score: 100 },
        ...buildLikelyChildUrls(startUrl).map(url => ({ url, depth: 1, score: 96 + scoreUrl(url) }))
    ];
    const pages = [];
    const pdfs = [];
    const warnings = [];
    let attemptedPages = 0;

    while (queue.length > 0 && pages.length < MAX_PAGES) {
        assertWithinDeadline(deadline);
        queue.sort((a, b) => b.score - a.score || a.depth - b.depth);
        const next = queue.shift();
        if (!next || visited.has(next.url) || next.depth > MAX_DEPTH || isLikelyAsset(next.url) || isLowValueScanUrl(next.url)) continue;

        visited.add(next.url);
        attemptedPages++;
        try {
            onProgress(`Scanning page ${attemptedPages}/${MAX_PAGES}: ${humanizeFromUrl(next.url)}`);
            const fetched = await withTimeout(fetchPage(next.url), PAGE_SCAN_TIMEOUT_MS, `Page scan ${next.url}`);
            const fetchedUrl = stripTracking(fetched.url || next.url);

            if (fetched.isPdf) { pdfs.push({ url: fetchedUrl, title: humanizeFromUrl(fetchedUrl) }); continue; }
            if (fetched.isSkippedAsset || !fetched.html) continue;

            const page = extractPageData(fetchedUrl, fetched.html);
            pages.push(page);
            pdfs.push(...page.pdfs);

            if (pages.length % 5 === 0) onProgress(`Crawling Website (${pages.length} pages scanned)`);

            const venueSignalCount = pages.reduce((total, candidatePage) => {
                const cardCount = extractVenueCardsFromPage(candidatePage, pdfs).length;
                const compactCardCount = extractCompactVenueCardsFromPage(candidatePage, pdfs).length;
                return total + cardCount + compactCardCount + (looksLikeVenuePage(candidatePage) ? 1 : 0);
            }, 0);

            if (pages.length >= MIN_PAGES_BEFORE_FAST_STOP && venueSignalCount >= MIN_VENUES_BEFORE_FAST_STOP && pdfs.length > 0) {
                onProgress(`Venue data found (${venueSignalCount} venue signals). Finishing scan early.`);
                break;
            }

            if (next.depth < MAX_DEPTH) {
                page.links
                    .filter(l => isSameDomain(l, rootHost))
                    .filter(l => !visited.has(l))
                    .filter(l => !isLowValueScanUrl(l))
                    .filter(l => !isLikelyAsset(l) || /\.pdf($|\?)/i.test(l))
                    .slice(0, 45)
                    .forEach(l => queue.push({ url: l, depth: next.depth + 1, score: scoreUrl(l) }));
            }
        } catch (err) {
            warnings.push(`Could not scan ${next.url}: ${err.message}`);
        }
    }

    const enrichedPdfs = await enrichPdfsWithText(
        uniq(pdfs.map(p => p.url)).map(u => ({ url: u, title: humanizeFromUrl(u) })),
        warnings,
        onProgress,
        deadline
    );

    return {
        startUrl, pages,
        pdfs: enrichedPdfs,
        warnings
    };
};

// ─── JSON-LD helpers ──────────────────────────────────────────────────────────
const readJsonLdValue = (blocks, keys) => {
    const found = [];
    const visit = (v) => {
        if (!v) return;
        if (Array.isArray(v)) { v.forEach(visit); return; }
        if (typeof v !== 'object') return;
        keys.forEach(k => { if (v[k]) found.push(v[k]); });
        Object.values(v).forEach(c => { if (c && typeof c === 'object') visit(c); });
    };
    blocks.forEach(visit);
    return found.flat().find(Boolean);
};

// ─── Inference helpers ────────────────────────────────────────────────────────
const inferPropertyType = (text) => {
    const l = text.toLowerCase();
    if (l.includes('resort')) return 'Resort';
    if (l.includes('hotel')) return 'Hotel';
    if (l.includes('conference center') || l.includes('conference centre')) return 'Conference Center';
    if (l.includes('banquet')) return 'Banquet Hall';
    if (l.includes('restaurant')) return 'Restaurant';
    if (l.includes('villa') || l.includes('house')) return 'Villa';
    return 'Event Venue';
};

const inferVenueType = (text) => {
    const l = text.toLowerCase();
    if (l.includes('ballroom')) return 'Ballroom';
    if (l.includes('meeting')) return 'Meeting Room';
    if (l.includes('conference')) return 'Conference Room';
    if (l.includes('boardroom')) return 'Boardroom';
    if (l.includes('terrace')) return 'Terrace';
    if (l.includes('rooftop')) return 'Rooftop';
    if (l.includes('garden')) return 'Garden';
    if (l.includes('lawn')) return 'Lawn';
    if (l.includes('event hall') || l.includes('hall')) return 'Event Hall';
    if (l.includes('function room')) return 'Function Room';
    if (l.includes('banquet')) return 'Banquet Hall';
    if (l.includes('event space')) return 'Event Space';
    return '';
};

const inferEventTypes = (text) => {
    const l = text.toLowerCase();
    const t = [];
    if (l.includes('wedding')) t.push('Wedding');
    if (l.includes('meeting') || l.includes('conference') || l.includes('corporate')) t.push('Corporate Event');
    if (l.includes('gala') || l.includes('banquet')) t.push('Gala Dinner');
    if (l.includes('social') || l.includes('celebration') || l.includes('party')) t.push('Social Event');
    if (l.includes('exhibition') || l.includes('trade show')) t.push('Exhibition');
    return t;
};

const inferEnvironment = (text) => {
    const l = text.toLowerCase();
    if (/\b(indoor|indoors|inside)\b/.test(l)) return 'Indoor';
    if (/\b(outdoor|outdoors|outside|open-air|open air|al fresco)\b/.test(l)) return 'Outdoor';
    return 'Unknown';
};

const findMatchingKeywords = (text, keywords) => {
    const l = text.toLowerCase();
    return keywords.filter(k => l.includes(k)).map(k => k.replace(/\b\w/g, c => c.toUpperCase()));
};

const extractEmails = (text) => uniq(text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || []);
const extractPhones = (text) =>
    uniq((text.match(/(?:\+\d{1,3}[\s-]?)?(?:\(?\d{2,4}\)?[\s-]?)?\d{3,4}[\s-]?\d{3,4}/g) || [])
        .map(p => compactText(p)).filter(p => p.replace(/\D/g, '').length >= 7));

const extractCoordinates = (blocks, text) => {
    const geo = readJsonLdValue(blocks, ['geo']);
    const lat = Number(geo?.latitude || geo?.lat);
    const lng = Number(geo?.longitude || geo?.lng);
    if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
    const m = text.match(/(-?\d{1,2}\.\d{4,})\s*,\s*(-?\d{1,3}\.\d{4,})/);
    if (m) return { lat: Number(m[1]), lng: Number(m[2]) };
    return undefined;
};

const extractLayouts = (text) => {
    const layouts = [];
    const patterns = [
        /(theatre|theater|banquet|classroom|boardroom|reception|cocktail|u-shape|u shape|cabaret|hollow square)[^\d]{0,40}(\d{1,5})/gi,
        /(\d{1,5})[^\n\r]{0,40}(theatre|theater|banquet|classroom|boardroom|reception|cocktail|u-shape|u shape|cabaret|hollow square)/gi
    ];
    patterns.forEach(pattern => {
        let m;
        while ((m = pattern.exec(text)) !== null && layouts.length < 12) {
            const firstIsCapacity = Number(m[1]) && !Number(m[2]);
            const type = firstIsCapacity ? normalizeLayoutType(m[2]) : normalizeLayoutType(m[1]);
            const capacity = Number(firstIsCapacity ? m[1] : m[2]);
            if (type && Number.isFinite(capacity) && capacity > 0) layouts.push({ type, capacity });
        }
    });
    const seen = new Set();
    return layouts.filter(layout => {
        const key = `${layout.type}:${layout.capacity}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
};

const extractAddress = (pages, jsonLdBlocks, fullText) => {
    const schema = readJsonLdValue(jsonLdBlocks, ['address']);
    const addr = { title: '', street: '', city: '', state: '', zipCode: '', country: '' };
    if (schema && typeof schema === 'object') {
        addr.street = compactText(schema.streetAddress || '');
        addr.city = compactText(schema.addressLocality || '');
        addr.state = compactText(schema.addressRegion || '');
        addr.zipCode = compactText(schema.postalCode || '');
        addr.country = compactText(schema.addressCountry?.name || schema.addressCountry || '');
    }
    if (!addr.city) addr.city = CITY_HINTS.find(c => fullText.toLowerCase().includes(c.toLowerCase())) || '';
    if (!addr.title) addr.title = addr.city || pages[0]?.title || '';
    return addr;
};



const looksLikeVenuePage = (page) => {
    const hay = `${page.url} ${page.title} ${page.h1} ${page.headings.join(' ')} ${page.text}`.toLowerCase();
    return VENUE_KEYWORDS.some(k => hay.includes(k));
};

const titleFromVenuePage = (page) => {
    const candidates = [page.h1, ...page.headings, page.title, humanizeFromUrl(page.url)]
        .map(c => compactText(c)).filter(Boolean);
    const best = candidates.find(c => VENUE_KEYWORDS.some(k => c.toLowerCase().includes(k)));
    return best || candidates[0] || '';
};

const extractVenueImages = (page) =>
    uniq((page.images || [])
        .filter(img => !`${img.url} ${img.alt} ${img.title}`.toLowerCase().match(/logo|icon|sprite|banner/))
        .map(img => img.url))
        .slice(0, 10);

const NON_VENUE_HEADINGS = [
    'meetings & events',
    'meetings and events',
    'events',
    'event spaces',
    'venues',
    'weddings',
    'catering',
    'contact us',
    'request pricing',
    'request proposal',
    'explore our hotel',
    'hotel information',
    'rooms',
    'dining',
    'amenities',
    'offers',
    'photos',
    'location',
    'rooms & suites',
    'rooms and suites',
    'offers',
    'dining',
    'restaurants',
    'restaurant',
    'spa',
    'gallery',
    'about us',
    'about',
    'social',
    'blog',
    'reviews',
    'review',
    'testimonials',
    'testimonial'
];

const sectionTextForHeading = (page, heading) => {
    const text = page.text || '';
    const lowerText = text.toLowerCase();
    const headingIndex = lowerText.indexOf(heading.toLowerCase());
    if (headingIndex < 0) return '';

    const nextIndexes = page.headings
        .filter(h => h && h !== heading)
        .map(h => lowerText.indexOf(h.toLowerCase(), headingIndex + heading.length))
        .filter(index => index > headingIndex)
        .sort((a, b) => a - b);

    const end = nextIndexes[0] || Math.min(text.length, headingIndex + 2500);
    return text.slice(headingIndex, end);
};

const looksLikeVenueHeading = (heading, sectionText, page) => {
    const title = compactText(heading);
    if (title.length < 2 || title.length > 90) return false;

    const lowerTitle = title.toLowerCase();
    if (NON_VENUE_HEADINGS.includes(lowerTitle)) return false;
    if (/^\d[\d,\s]*(sq|m|ft|guests|guest|pax|people)/i.test(title)) return false;
    if (/^(capacity|guests|guest|sq ft|sq m|square feet|square meters)$/i.test(title)) return false;
    if (lowerTitle.includes('grand hyatt') || lowerTitle.includes('hotel and residences')) return false;
    if (page.title && lowerTitle === page.title.toLowerCase()) return false;

    const hay = `${title} ${sectionText}`.toLowerCase();
    const hasVenueWord = VENUE_KEYWORDS.some(k => hay.includes(k));
    const hasCapacitySignal = /(capacity|guests|pax|people|sq\s*ft|sq\s*m|square feet|square meters|theatre|theater|banquet|classroom|boardroom|reception)/i.test(sectionText);

    return hasVenueWord || hasCapacitySignal;
};

const imagesForVenueCard = (page, title) => {
    const titleWords = title.toLowerCase().split(/\s+/).filter(word => word.length > 2);
    const labelled = uniq((page.images || [])
        .filter(img => {
            const hay = `${img.url} ${img.alt} ${img.title}`.toLowerCase();
            return titleWords.some(word => hay.includes(word));
        })
        .map(img => img.url));

    return (labelled.length ? labelled : extractVenueImages(page)).slice(0, 8);
};

const extractPdfVenueHeadings = (text = '', title = '') => {
    const lines = compactText(text)
        .split(/(?<=[a-zA-Z])\s+(?=[A-Z][A-Za-z0-9'&()./-]{1,40}(?:\s|$))/)
        .map(line => compactText(line))
        .filter(line => line.length >= 2 && line.length <= 90);

    return uniq([
        compactText(title),
        ...lines.filter(line =>
            !isNonVenueTitle(line) &&
            (VENUE_KEYWORDS.some(keyword => line.toLowerCase().includes(keyword)) ||
                /\b(ballroom|meeting|conference|boardroom|terrace|rooftop|garden|lawn|hall|function)\b/i.test(line))
        )
    ]).slice(0, 150);
};

const parseChartNumber = (value = '') => {
    const cleaned = compactText(value).replace(/,/g, '');
    if (!cleaned || cleaned === '-') return undefined;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

const titleFromChartCell = (value = '') =>
    compactText(value)
        .replace(/\s+/g, ' ')
        .replace(/[\u2018\u2019\u02BC]/g, "'")
        .toLowerCase()
        .replace(/\b([a-z])([a-z']*)/g, (_, first, rest) => `${first.toUpperCase()}${rest}`)
        .replace(/\bVip\b/g, 'VIP');

const shouldSkipCapacityChartVenue = (title = '') => {
    const normalizedTitle = compactText(title);
    if (/^pre[-\s]?(function|funtion)\b/i.test(normalizedTitle)) return true;
    return /^(section\s+[ivx]+|vip lounge|bridal room|basement\s+\d+|podium\s+\d+|venue|capacity chart)$/i.test(normalizedTitle);
};

const inferCapacityChartVenueType = (title = '') => {
    const l = title.toLowerCase();
    if (l.includes('ballroom')) return 'Ballroom';
    if (l.includes('boardroom')) return 'Boardroom';
    if (l.includes('terrace')) return 'Terrace';
    if (l.includes('rooftop')) return 'Rooftop';
    if (l.includes('garden')) return 'Garden';
    if (l.includes('lawn')) return 'Lawn';
    if (l.includes('hall')) return 'Event Hall';
    return 'Meeting Room';
};

const extractCapacityChartVenues = (pdfs = []) => {
    const relevantPdfs = safeArray(pdfs);
    const documentUrls = relevantPdfs
        .filter(pdf => /floor|capacity|meeting|event|venue|fact|brochure|layout/i.test(`${pdf.url} ${pdf.title} ${pdf.sourceType || ''}`))
        .map(pdf => pdf.url);

    const venues = [];
    relevantPdfs
        .filter(pdf => (normalizeSourceType(pdf.sourceType) || classifyPdfSource(pdf)) === 'capacity_chart' && pdf.text)
        .forEach(pdf => {
            const lines = String(pdf.text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
            lines.forEach(line => {
                const cells = line.split(/\t+/).map(cell => compactText(cell)).filter(Boolean);
                if (cells.length < 10) return;

                const title = titleFromChartCell(cells[0]);
                if (!title || shouldSkipCapacityChartVenue(title)) return;
                if (!/\d/.test(cells[1]) || !/[x×]/i.test(cells[1])) return;

                const areaSqm = parseChartNumber(cells[2]);
                const layoutValues = [
                    ['Banquet', cells[3]],
                    ['Cocktail', cells[4]],
                    ['Theatre', cells[5]],
                    ['Classroom', cells[6]],
                    ['Cabaret', cells[7]],
                    ['U Shape', cells[8]],
                    ['Hollow Square', cells[9]]
                ];
                const layouts = layoutValues
                    .map(([type, value]) => ({ type, capacity: parseChartNumber(value) }))
                    .filter(layout => layout.capacity);
                if (!layouts.length) return;

                venues.push({
                    title,
                    type: inferCapacityChartVenueType(title),
                    eventTypes: [],
                    eventSubTypes: [],
                    view: '',
                    style: '',
                    environment: 'Unknown',
                    capacity: layouts.reduce((max, layout) => Math.max(max, layout.capacity), 0),
                    dimensions: cells[1],
                    areaSqm,
                    layouts,
                    pricing: {},
                    images: [],
                    video: '',
                    virtualTour: '',
                    floorPlans: uniq([pdf.url, ...documentUrls]),
                    sourceType: 'capacity_chart',
                    fieldSources: {
                        title: 'capacity_chart',
                        type: 'capacity_chart',
                        eventTypes: '',
                        eventSubTypes: '',
                        view: '',
                        style: '',
                        environment: '',
                        capacity: 'capacity_chart',
                        dimensions: 'capacity_chart',
                        areaSqm: 'capacity_chart',
                        layouts: 'capacity_chart',
                        pricing: '',
                        images: '',
                        video: '',
                        virtualTour: '',
                        floorPlans: 'capacity_chart'
                    },
                    confidenceScore: 100
                });
            });
        });

    return venues;
};

const numberFromText = (value = '') => {
    const parsed = Number(String(value).replace(/[^\d.]/g, ''));
    return Number.isFinite(parsed) ? parsed : undefined;
};

const cleanVenueTitleCandidate = (rawTitle = '', page = {}) => {
    let title = compactText(rawTitle)
        .replace(/^[^A-Za-z]+/, '')
        .replace(/[|,:;\-]+$/, '')
        .trim();

    const prefixes = [
        'Event Spaces',
        'Event Space',
        'Venue Spaces',
        'Venue Space',
        'Meeting Rooms',
        'Meeting Room',
        'Reset Filters',
        'Reset',
        'Filters',
        'Filter',
        'Results',
        'Result',
        'Units',
        'Feet',
        'Meters'
    ];

    let changed = true;
    while (changed) {
        changed = false;
        title = title.replace(/^[^A-Za-z]+/, '').trim();
        for (const prefix of prefixes) {
            const joinedPrefix = prefix.replace(/\s+/g, '');
            if (title.toLowerCase().startsWith(prefix.toLowerCase()) && title.length > prefix.length + 1) {
                title = title.slice(prefix.length).trim();
                changed = true;
            }
            if (title.toLowerCase().startsWith(joinedPrefix.toLowerCase()) && title.length > joinedPrefix.length + 1) {
                title = title.slice(joinedPrefix.length).trim();
                changed = true;
            }
        }
    }

    const titleWithoutTrailingNumber = title.replace(/\d+$/, '').trim();
    const matchedHeading = (page.headings || []).find(heading => {
        const h = compactText(heading);
        const hLower = h.toLowerCase();
        const tLower = title.toLowerCase();
        const tNoNumberLower = titleWithoutTrailingNumber.toLowerCase();
        return h &&
            !NON_VENUE_HEADINGS.includes(hLower) &&
            (hLower === tLower ||
                hLower === tNoNumberLower ||
                tLower.endsWith(hLower) ||
                tNoNumberLower.endsWith(hLower) ||
                hLower.endsWith(tLower) ||
                hLower.endsWith(tNoNumberLower));
    });
    if (matchedHeading) title = compactText(matchedHeading);

    if (title.length > 90) {
        const tail = title.match(/[A-Z][A-Za-z0-9'&().-]*(?:\s+(?:[A-Z][A-Za-z0-9'&().-]*|Al|El|The|and|of|de|du|la|le))*$/);
        if (tail) title = compactText(tail[0]);
    }

    title = title
        .replace(/\b(?:capacity|guests?|pax|people|persons|view details|learn more|book now|reserve)\b.*$/i, '')
        .trim();

    return title;
};

const isValidVenueTitle = (title = '', page = {}) => {
    const lower = compactText(title).toLowerCase();
    if (!lower || title.length < 2 || title.length > 90) return false;
    if (NON_VENUE_HEADINGS.includes(lower)) return false;
    if (/^(capacity|guests?|pax|people|sq\s*m|sq\s*ft|square meters|square feet|results?|filters?)$/i.test(title)) return false;
    if (/^\d/.test(title)) return false;
    if (page.title && lower === page.title.toLowerCase()) return false;
    return true;
};

const extractCompactVenueCardsFromPage = (page, pdfs) => {
    const text = compactText(page.text || '');
    if (!text || !/(capacity|guests?|pax|people|sq\s*m|sq\s*ft|sqm|sqft|square meters|square feet)/i.test(text)) return [];

    const venues = [];
    const seen = new Set();
    const pattern = /([A-Z][A-Za-z0-9'&().,\-\/ ]{1,120}?)(?<![\d,])(\d[\d,.]*)\s*(sq\.?\s*(?:m|ft)|sqm|sqft|m2|ft2|m\u00b2|ft\u00b2|square\s*(?:meters|metres|feet))\s*(?:total\s*)?(?:capacity|max(?:imum)?\s*capacity|up\s*to)?\s*(\d[\d,]*)\s*(?:guests?|pax|people|persons|delegates|attendees)?/gi;
    const matches = [];
    let match;

    while ((match = pattern.exec(text)) !== null && matches.length < 150) {
        matches.push({
            index: match.index,
            end: pattern.lastIndex,
            rawTitle: match[1],
            area: numberFromText(match[2]),
            unit: compactText(match[3]),
            capacity: numberFromText(match[4])
        });
    }

    matches.forEach((row, index) => {
        const title = cleanVenueTitleCandidate(row.rawTitle, page);
        const key = title.toLowerCase();
        if (!isValidVenueTitle(title, page) || seen.has(key)) return;
        if (!row.capacity || row.capacity < 2 || row.capacity > 100000) return;

        const next = matches[index + 1]?.index || Math.min(text.length, row.end + 2400);
        const sectionText = text.slice(row.index, next);
        const layoutCandidates = extractLayouts(sectionText)
            .filter(layout => Number(layout.capacity) !== row.area);
        const layoutSeen = new Set();
        const layouts = layoutCandidates
            .filter(layout => {
                const layoutKey = `${layout.type}:${layout.capacity}`;
                if (layoutSeen.has(layoutKey)) return false;
                layoutSeen.add(layoutKey);
                return true;
            });

        seen.add(key);
        venues.push({
            title,
            type: inferVenueType(`${title} ${sectionText}`),
            eventTypes: inferEventTypes(`${title} ${sectionText}`),
            eventSubTypes: [],
            view: extractExplicitView(sectionText),
            style: /modern|contemporary/i.test(sectionText) ? 'Modern' : /classic|elegant|luxury/i.test(sectionText) ? 'Elegant' : '',
            environment: inferEnvironment(sectionText),
            capacity: row.capacity,
            layouts: layouts.slice(0, 12),
            pricing: {},
            images: imagesForVenueCard(page, title),
            video: '',
            virtualTour: '',
            sourceType: normalizeSourceType(page.sourceType) || 'website',
            floorPlans: pdfs
                .filter(pdf => /floor|capacity|meeting|event|venue|fact|brochure|layout/i.test(`${pdf.url} ${pdf.title}`))
                .map(pdf => pdf.url).slice(0, 6)
        });
    });

    return venues;
};

const extractVenueCardsFromPage = (page, pdfs) => {
    const venues = [];
    const seen = new Set();

    page.headings.forEach(heading => {
        const title = compactText(heading);
        const key = title.toLowerCase();
        if (seen.has(key)) return;

        const sectionText = sectionTextForHeading(page, title);
        if (!looksLikeVenueHeading(title, sectionText, page)) return;

        seen.add(key);
        venues.push({
            title,
            type: inferVenueType(`${title} ${sectionText}`),
            eventTypes: inferEventTypes(`${title} ${sectionText}`),
            eventSubTypes: [],
            view: extractExplicitView(sectionText),
            style: /modern|contemporary/i.test(sectionText) ? 'Modern' : /classic|elegant|luxury/i.test(sectionText) ? 'Elegant' : '',
            environment: inferEnvironment(sectionText),
            layouts: extractLayouts(sectionText),
            pricing: {},
            images: imagesForVenueCard(page, title),
            video: '',
            virtualTour: '',
            sourceType: normalizeSourceType(page.sourceType) || 'website',
            floorPlans: pdfs
                .filter(pdf => /floor|capacity|meeting|event|venue|fact|brochure|layout/i.test(`${pdf.url} ${pdf.title}`))
                .map(pdf => pdf.url).slice(0, 6)
        });
    });

    return venues;
};

const extractSocialLinks = (pages) =>
    uniq(pages.flatMap(p => p.links || [])
        .filter(l => /instagram\.com|facebook\.com|linkedin\.com|youtube\.com|twitter\.com|x\.com/i.test(l)))
        .slice(0, 10);

// ─── Heuristic extraction ─────────────────────────────────────────────────────
const extractHeuristicVenues = (pages, pdfs) => {
    const capacityChartVenues = extractCapacityChartVenues(pdfs);
    const pdfPages = safeArray(pdfs)
        .filter(pdf => pdf.text)
        .map(pdf => ({
            url: pdf.url,
            title: pdf.title,
            description: '',
            h1: pdf.title,
            headings: extractPdfVenueHeadings(pdf.text, pdf.title),
            text: pdf.text,
            images: [],
            pdfs: [pdf],
            jsonLd: [],
            score: 250 + (SOURCE_PRIORITY[pdf.sourceType] || 0),
            sourceType: normalizeSourceType(pdf.sourceType) || classifyPdfSource(pdf)
        }));
    const sourcePages = [...pages, ...pdfPages];
    const cardVenuesByUrl = new Map();
    sourcePages.forEach(page => {
        const compactCards = extractCompactVenueCardsFromPage(page, pdfs);
        const headingCards = extractVenueCardsFromPage(page, pdfs);
        const seen = new Set();
        cardVenuesByUrl.set(page.url, [...compactCards, ...headingCards].filter(venue => {
            const key = venue.title.toLowerCase();
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        }));
    });

    const venuePages = sourcePages
        .filter(looksLikeVenuePage)
        .filter(page => (cardVenuesByUrl.get(page.url) || []).length === 0)
        .sort((a, b) => b.score - a.score);

    const cardVenues = [...cardVenuesByUrl.values()].flat();
    // No cap — discover all venue pages
    const pageVenues = venuePages.map(page => {
        const title = titleFromVenuePage(page);
        const text = `${title} ${page.description} ${page.headings.join(' ')} ${page.text}`;
        return {
            title,
            type: inferVenueType(text),
            eventTypes: inferEventTypes(text),
            eventSubTypes: [],
            view: extractExplicitView(text),
            style: /modern|contemporary/i.test(text) ? 'Modern' : /classic|elegant|luxury/i.test(text) ? 'Elegant' : '',
            environment: inferEnvironment(text),
            layouts: extractLayouts(text),
            pricing: {},
            images: extractVenueImages(page),
            video: '',
            virtualTour: '',
            sourceType: normalizeSourceType(page.sourceType) || 'website',
            floorPlans: pdfs
                .filter(pdf => /floor|capacity|meeting|event|venue|fact|brochure/i.test(`${pdf.url} ${pdf.title}`))
                .map(pdf => pdf.url).slice(0, 6)
        };
    });

    const venues = [...capacityChartVenues, ...cardVenues, ...pageVenues];

    // Deduplicate by title
    const seen = new Set();
    return venues.filter(v => { const k = v.title.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
};

const buildHeuristicExtraction = (crawl) => {
    const pages = crawl.pages;
    const jsonLd = pages.flatMap(p => p.jsonLd || []);
    const fullText = truncate(pages.map(p => `${p.url} ${p.title} ${p.description} ${p.text}`).join(' '), 60000);
    const propName = pickPropertyName(crawl.startUrl, pages, jsonLd);
    const coordinates = extractCoordinates(jsonLd, fullText);
    const emails = extractEmails(fullText);
    const phones = extractPhones(fullText);
    const allImages = uniq(pages.flatMap(p => extractVenueImages(p))).slice(0, 30);
    const amenities = findMatchingKeywords(fullText, AMENITY_KEYWORDS);
    const av = findMatchingKeywords(fullText, AV_KEYWORDS);
    const food = findMatchingKeywords(fullText, FOOD_KEYWORDS);
    const venues = extractHeuristicVenues(pages, crawl.pdfs);

    // Heuristic guest room detection
    const roomCountMatch = fullText.match(/(\d{2,5})\s*(?:rooms|guest rooms|suites|accommodations|keys)/i);
    const totalRooms = roomCountMatch ? Number(roomCountMatch[1]) : undefined;

    return {
        property: {
            propertyType: inferPropertyType(fullText),
            propertyName: propName,
            includeAccommodation: totalRooms > 0 || /rooms|accommodations|suites|stay/i.test(fullText),
            chainName: /hyatt|marriott|hilton|accor|ihg|four seasons|ritz-carlton/i.exec(fullText)?.[0] || '',
            brand: '', builtYear: '', renovatedYear: '',
            measurementSystem: 'Metric (m)',
            socialLinks: extractSocialLinks(pages),
            overview: truncate(pages[0]?.description || pages[0]?.text || '', 1200),
            floorPlans: crawl.pdfs
                .filter(pdf => /floor|capacity|meeting|event|venue|fact|brochure|layout/i.test(`${pdf.url} ${pdf.title}`))
                .slice(0, 15),
            heroImage: allImages[0] || '',
            images: allImages.map((url, i) => ({
                url, title: i === 0 ? `${propName} Header` : `${propName} Image ${i + 1}`,
                description: '', eventType: 'regular'
            })),
            video: { url: '', title: '', description: '' },
            virtualTour: { url: '', title: '', description: '' },
            address: extractAddress(pages, jsonLd, fullText),
            location: { mapLink: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(propName + ' ' + (extractAddress(pages, jsonLd, fullText).city || ''))}`, coordinates },
            fnb: {
                options: food, cuisineType: '', foodPreference: '', requirements: '',
                menus: crawl.pdfs.filter(pdf => /menu|dining|catering|banquet|wine|drink/i.test(`${pdf.url} ${pdf.title}`)).slice(0, 10),
                foodPhotos: []
            },
            production: {
                audioVisual: av,
                lighting: findMatchingKeywords(fullText, ['lighting', 'led', 'spotlight', 'dmx', 'ambiance']),
                staging: findMatchingKeywords(fullText, ['stage', 'staging', 'platform', 'riser']),
                furniture: findMatchingKeywords(fullText, ['furniture', 'chair', 'table', 'linen', 'tiffany', 'round', 'classroom']),
                decor: findMatchingKeywords(fullText, ['decor', 'floral', 'theme', 'centerpiece']),
                logistics: findMatchingKeywords(fullText, ['parking', 'loading', 'valet', 'access', 'loading bay', 'freight elevator']),
                duration: [],
                safety: findMatchingKeywords(fullText, ['security', 'safety', 'fire', 'first aid', 'emergency']),
                extraRequirements: {}
            },
            venues,
            amenities,
            popularAmenities: amenities.slice(0, 10),
            extraAmenities: '',
            guestRooms: {
                totalRooms,
                checkInTime: /check-in[:\s]*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/i.exec(fullText)?.[1] || '3:00 PM',
                roomTypes: []
            },
            seasonality: { highSeason: [], shoulderSeason: [], lowSeason: [] },
            hostRules: {
                venueDescription: truncate(pages.find(looksLikeVenuePage)?.text || pages[0]?.text || '', 1000),
                checkInOutTimes: 'Check-in: 3:00 PM, Check-out: 12:00 PM',
                beveragePolicy: 'In-house catering and beverages provided.',
                cancellationPolicy: 'Subject to contract terms.',
                healthSafetyGuidelines: '', additionalInfo: ''
            },
            contactInfo: [{
                title: 'Main Contact', name: '',
                designation: '',
                email: emails[0] || '',
                phone: phones[0] || ''
            }]
        },
        venues
    };
};

// ─── OpenAI schema builders ───────────────────────────────────────────────────
const mediaObjectSchema = () => ({
    type: 'object', additionalProperties: false,
    required: ['url', 'title', 'description'],
    properties: { url: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' } }
});

const sourceValueSchema = (allowEmpty = true) => ({
    type: 'string',
    enum: allowEmpty ? ['', ...SOURCE_TYPES] : SOURCE_TYPES
});

const venueFieldSourcesSchema = () => ({
    type: 'object',
    additionalProperties: false,
    required: [
        'title', 'type', 'eventTypes', 'eventSubTypes', 'view', 'style', 'environment',
        'capacity', 'dimensions', 'areaSqm', 'layouts', 'pricing', 'images', 'video', 'virtualTour', 'floorPlans'
    ],
    properties: {
        title: sourceValueSchema(),
        type: sourceValueSchema(),
        eventTypes: sourceValueSchema(),
        eventSubTypes: sourceValueSchema(),
        view: sourceValueSchema(),
        style: sourceValueSchema(),
        environment: sourceValueSchema(),
        capacity: sourceValueSchema(),
        dimensions: sourceValueSchema(),
        areaSqm: sourceValueSchema(),
        layouts: sourceValueSchema(),
        pricing: sourceValueSchema(),
        images: sourceValueSchema(),
        video: sourceValueSchema(),
        virtualTour: sourceValueSchema(),
        floorPlans: sourceValueSchema()
    }
});

const venueSchemaForAi = () => ({
    type: 'object', additionalProperties: false,
    required: [
        'title', 'type', 'eventTypes', 'eventSubTypes', 'view', 'style', 'environment',
        'capacity', 'dimensions', 'areaSqm', 'layouts', 'pricing', 'images', 'video', 'virtualTour', 'floorPlans',
        'sourceType', 'fieldSources', 'confidenceScore'
    ],
    properties: {
        title: { type: 'string' },
        type: { type: 'string' },
        eventTypes: { type: 'array', items: { type: 'string' } },
        eventSubTypes: { type: 'array', items: { type: 'string' } },
        view: { type: 'string' },
        style: { type: 'string' },
        environment: { type: 'string' },
        capacity: { type: ['number', 'null'] },
        dimensions: { type: 'string' },
        areaSqm: { type: ['number', 'null'] },
        layouts: {
            type: 'array',
            items: {
                type: 'object', additionalProperties: false,
                required: ['type', 'capacity'],
                properties: { type: { type: 'string' }, capacity: { type: ['number', 'null'] } }
            }
        },
        pricing: { type: 'object', additionalProperties: false, properties: {} },
        images: { type: 'array', items: { type: 'string' } },
        video: { type: 'string' },
        virtualTour: { type: 'string' },
        floorPlans: { type: 'array', items: { type: 'string' } },
        sourceType: sourceValueSchema(false),
        fieldSources: venueFieldSourcesSchema(),
        confidenceScore: { type: 'number' }
    }
});

const buildAiSchema = () => ({
    type: 'object', additionalProperties: false,
    required: ['property', 'venues'],
    properties: {
        property: {
            type: 'object', additionalProperties: false,
            required: ['propertyType', 'propertyName', 'includeAccommodation', 'chainName', 'brand',
                'builtYear', 'renovatedYear', 'measurementSystem', 'socialLinks', 'overview',
                'floorPlans', 'heroImage', 'images', 'video', 'virtualTour', 'address', 'location',
                'fnb', 'production', 'amenities', 'popularAmenities', 'extraAmenities',
                'guestRooms', 'seasonality', 'hostRules', 'contactInfo'],
            properties: {
                propertyType: { type: 'string' },
                propertyName: { type: 'string' },
                includeAccommodation: { type: 'boolean' },
                chainName: { type: 'string' }, brand: { type: 'string' },
                builtYear: { type: 'string' }, renovatedYear: { type: 'string' },
                measurementSystem: { type: 'string', enum: ['Metric (m)', 'Imperial (ft)'] },
                socialLinks: { type: 'array', items: { type: 'string' } },
                overview: { type: 'string' },
                floorPlans: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['url', 'title'], properties: { url: { type: 'string' }, title: { type: 'string' } } } },
                heroImage: { type: 'string' },
                images: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['url', 'title', 'description', 'eventType'], properties: { url: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' }, eventType: { type: 'string', enum: ['regular', 'wedding'] } } } },
                video: mediaObjectSchema(),
                virtualTour: mediaObjectSchema(),
                address: { type: 'object', additionalProperties: false, required: ['title', 'street', 'city', 'state', 'zipCode', 'country'], properties: { title: { type: 'string' }, street: { type: 'string' }, city: { type: 'string' }, state: { type: 'string' }, zipCode: { type: 'string' }, country: { type: 'string' } } },
                location: { type: 'object', additionalProperties: false, required: ['mapLink', 'coordinates'], properties: { mapLink: { type: 'string' }, coordinates: { type: 'object', additionalProperties: false, required: ['lat', 'lng'], properties: { lat: { type: ['number', 'null'] }, lng: { type: ['number', 'null'] } } } } },
                fnb: { type: 'object', additionalProperties: false, required: ['options', 'cuisineType', 'foodPreference', 'requirements', 'menus', 'foodPhotos'], properties: { options: { type: 'array', items: { type: 'string' } }, cuisineType: { type: 'string' }, foodPreference: { type: 'string' }, requirements: { type: 'string' }, menus: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['url', 'title'], properties: { url: { type: 'string' }, title: { type: 'string' } } } }, foodPhotos: { type: 'array', items: { type: 'string' } } } },
                production: { type: 'object', additionalProperties: false, required: ['audioVisual', 'lighting', 'staging', 'furniture', 'decor', 'logistics', 'duration', 'safety', 'extraRequirements'], properties: { audioVisual: { type: 'array', items: { type: 'string' } }, lighting: { type: 'array', items: { type: 'string' } }, staging: { type: 'array', items: { type: 'string' } }, furniture: { type: 'array', items: { type: 'string' } }, decor: { type: 'array', items: { type: 'string' } }, logistics: { type: 'array', items: { type: 'string' } }, duration: { type: 'array', items: { type: 'string' } }, safety: { type: 'array', items: { type: 'string' } }, extraRequirements: { type: 'object', additionalProperties: false, properties: {} } } },
                amenities: { type: 'array', items: { type: 'string' } },
                popularAmenities: { type: 'array', items: { type: 'string' } },
                extraAmenities: { type: 'string' },
                guestRooms: { type: 'object', additionalProperties: false, required: ['totalRooms', 'checkInTime', 'roomTypes'], properties: { totalRooms: { type: ['number', 'null'] }, checkInTime: { type: 'string' }, roomTypes: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['type', 'count'], properties: { type: { type: 'string' }, count: { type: ['number', 'null'] } } } } } },
                seasonality: { type: 'object', additionalProperties: false, required: ['highSeason', 'shoulderSeason', 'lowSeason'], properties: { highSeason: { type: 'array', items: { type: 'string', enum: MONTHS } }, shoulderSeason: { type: 'array', items: { type: 'string', enum: MONTHS } }, lowSeason: { type: 'array', items: { type: 'string', enum: MONTHS } } } },
                hostRules: { type: 'object', additionalProperties: false, required: ['venueDescription', 'checkInOutTimes', 'beveragePolicy', 'cancellationPolicy', 'healthSafetyGuidelines', 'additionalInfo'], properties: { venueDescription: { type: 'string' }, checkInOutTimes: { type: 'string' }, beveragePolicy: { type: 'string' }, cancellationPolicy: { type: 'string' }, healthSafetyGuidelines: { type: 'string' }, additionalInfo: { type: 'string' } } },
                contactInfo: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['title', 'name', 'designation', 'email', 'phone'], properties: { title: { type: 'string' }, name: { type: 'string' }, designation: { type: 'string' }, email: { type: 'string' }, phone: { type: 'string' } } } }
            }
        },
        venues: { type: 'array', items: venueSchemaForAi() }
    }
});

// ─── AI context builder ───────────────────────────────────────────────────────
const buildAiContext = (crawl, heuristic) => {
    const contextPdfs = crawl.pdfs.slice(0, 40).map(pdf => ({
        url: pdf.url,
        title: pdf.title,
        sourceType: normalizeSourceType(pdf.sourceType) || classifyPdfSource(pdf),
        text: truncate(pdf.text || '', 7000)
    }));

    const prioritized = [...crawl.pages]
        .sort((a, b) => b.score - a.score)
        .slice(0, MAX_AI_PAGES)
        .map(p => ({
            url: p.url, title: p.title, description: p.description,
            h1: p.h1, headings: p.headings.slice(0, 150),
            text: truncate(p.text, 15000),
            images: p.images.slice(0, 20),
            pdfs: p.pdfs.map(pdf => {
                const enriched = contextPdfs.find(item => item.url === pdf.url);
                return enriched || pdf;
            })
        }));

    return {
        startUrl: crawl.startUrl,
        totalPagesCrawled: crawl.pages.length,
        pages: prioritized,
        discoveredPdfs: contextPdfs,
        heuristicVenueCount: heuristic.venues?.length || 0,
        heuristicVenueTitles: (heuristic.venues || []).map(v => v.title),
        heuristicDraft: heuristic
    };
};

// ─── OpenAI extraction ────────────────────────────────────────────────────────
const buildExtractionSystemPrompt = () => [
    'You are an expert hospitality data extraction engine for hotel and venue websites, PDFs, floor plans, capacity charts, brochures, fact sheets, and event pages.',
    'Extract only factual information explicitly present in the provided crawl JSON. Never invent values. Missing values must be "", null, or [].',
    '',
    'CRITICAL RULES:',
    '1. Distinguish Venue records from hotel sections, navigation menus, marketing copy, rooms/suites, offers, dining/restaurants, spa, gallery, contact, location, about, social, blog, reviews, and testimonials.',
    '2. Do NOT create a venue from a non-venue section unless it explicitly has capacity, floorplan, meeting room, ballroom, event hosting, conference setup, banquet setup, or wedding venue evidence.',
    '3. Venue detection priority: Ballroom > Meeting Room > Conference Room > Boardroom > Terrace > Rooftop > Garden > Lawn > Event Hall > Function Room.',
    '4. PDFs have higher priority than website marketing text. capacity_chart is the source of truth for capacities. floorplan is the source of truth for dimensions/floor plan references. Merge website and PDF records by venue name.',
    '5. Extract all explicit layout capacities only for these layouts: Theatre, Classroom, U Shape, Boardroom, Reception, Banquet, Cabaret, Hollow Square, Cocktail. Do not infer a layout from a generic guest count.',
    '6. Use capacity for a factual max/generic capacity only when explicitly stated. Use layouts only when a named layout is explicitly tied to a number.',
    '7. Venue images must belong to that venue. Do not reuse hotel hero images, logos, gallery thumbnails, or the same generic image for every venue.',
    '8. Environment must be Indoor only when explicitly stated indoor/indoors/inside; Outdoor only when explicitly stated outdoor/outdoors/open-air/outside. Otherwise use Unknown.',
    '9. Views may only use approved Venue View option labels from the page, and only when those phrases are explicitly present.',
    '10. Every non-empty venue field must have a fieldSources value: website, pdf, floorplan, capacity_chart, or factsheet. Empty fields should use "" as the field source.',
    '11. Assign confidenceScore 0-100 for each venue. Omit venues below 70.',
    '12. Extract EVERY venue and event space mentioned in the text, links, or PDFs. Do not skip any venues even if there are 50 to 100+ venues.',
    '13. Extract every field in the Property collection schema when explicitly present: property details, address, location, F&B, production, amenities, guest rooms, seasonality, host rules, contacts, and venues.',
    '14. Ignore raw JavaScript/config/analytics text such as utag_data, __ENV, window objects, JSON app state, tracking IDs, and page source code. Do not place this in overview or hostRules.',
    '15. Before responding, validate duplicates, duplicate images, venue type, capacities, floorplans, and source labels.',
].join('\n');

const parseJsonObjectFromText = (text = '') => {
    const cleaned = String(text || '').trim()
        .replace(/^```(?:json)?/i, '')
        .replace(/```$/i, '')
        .trim();

    try {
        return JSON.parse(cleaned);
    } catch {
        const start = cleaned.indexOf('{');
        const end = cleaned.lastIndexOf('}');
        if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
        throw new Error('AI response did not contain valid JSON');
    }
};

const extractWithOpenAI = async (crawl, heuristic, warnings, onProgress = () => { }) => {
    if (!process.env.OPENAI_API_KEY) {
        throw new Error('OPENAI_API_KEY not configured');
    }

    onProgress('Extracting Property Information with OpenAI');
    const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

    const completion = await client.chat.completions.create({
        model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
        messages: [
            { role: 'system', content: buildExtractionSystemPrompt() },
            { role: 'user', content: JSON.stringify(buildAiContext(crawl, heuristic)) }
        ],
        response_format: {
            type: 'json_schema',
            json_schema: { name: 'venue_property_extraction', strict: true, schema: buildAiSchema() }
        },
        max_tokens: 16000
    });

    const content = completion.choices?.[0]?.message?.content;
    if (!content) throw new Error('OpenAI returned empty content');

    return JSON.parse(content);
};

const extractWithGemini = async (crawl, heuristic, warnings, onProgress = () => { }) => {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error('GEMINI_API_KEY not configured');

    onProgress('Extracting Property Information with Gemini');
    const model = process.env.SCANNER_GEMINI_MODEL || process.env.GEMINI_MODEL || 'gemini-1.5-pro-latest';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
    const context = buildAiContext(crawl, heuristic);

    const response = await withTimeout(fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            systemInstruction: {
                parts: [{ text: buildExtractionSystemPrompt() }]
            },
            contents: [{
                role: 'user',
                parts: [{
                    text: [
                        'Return ONLY valid JSON. Do not wrap it in markdown.',
                        'The JSON must match this top-level shape: { "property": object, "venues": array }.',
                        'Use the same field names and nested objects as this JSON schema:',
                        JSON.stringify(buildAiSchema()),
                        'Crawl evidence JSON:',
                        JSON.stringify(context)
                    ].join('\n')
                }]
            }],
            generationConfig: {
                temperature: 0.1,
                topP: 0.8,
                maxOutputTokens: Number(process.env.SCANNER_GEMINI_MAX_TOKENS || 16000),
                responseMimeType: 'application/json'
            }
        })
    }), GEMINI_TIMEOUT_MS, 'Gemini extraction');

    if (!response.ok) {
        let message = `Gemini HTTP ${response.status}`;
        try {
            const errorBody = await response.json();
            message = errorBody.error?.message || message;
        } catch {
            // Keep HTTP status message.
        }
        throw new Error(message);
    }

    const data = await response.json();
    const text = data.candidates?.[0]?.content?.parts?.map(part => part.text || '').join('') || '';
    if (!text) throw new Error('Gemini returned empty content');
    return parseJsonObjectFromText(text);
};

const extractWithAI = async (crawl, heuristic, warnings, onProgress = () => { }) => {
    const providers = SCANNER_AI_PROVIDER === 'openai'
        ? ['openai']
        : SCANNER_AI_PROVIDER === 'gemini'
            ? ['gemini']
            : ['openai', 'gemini'];

    const errors = [];
    for (const provider of providers) {
        try {
            return provider === 'openai'
                ? await extractWithOpenAI(crawl, heuristic, warnings, onProgress)
                : await extractWithGemini(crawl, heuristic, warnings, onProgress);
        } catch (error) {
            errors.push(`${provider}: ${error.message}`);
            warnings.push(`${provider} extraction failed: ${error.message}`);
        }
    }

    if (REQUIRE_AI_EXTRACTION) {
        throw new Error(`AI extraction required but failed (${errors.join(' | ')})`);
    }

    warnings.push(`AI extraction unavailable; using heuristic fallback because SCANNER_REQUIRE_AI=false (${errors.join(' | ')}).`);
    return heuristic;
};

// ─── Normalisers ──────────────────────────────────────────────────────────────
const safeArray = (v) => Array.isArray(v) ? v.filter(Boolean) : [];

const normalizeMediaObject = (v) => ({
    url: compactText(v?.url || ''),
    title: compactText(v?.title || ''),
    description: sanitizeNarrativeText(v?.description || '', 500)
});

const isScriptJunk = (value = '') =>
    /\b(utag_data|__ENV|NEXT_PUBLIC_|window\s*[\[.]|function\s*\(|analytics|tealium|dataLayer|script|webpack|JSON\.parse|document\.|localStorage)\b/i.test(value);

const sanitizeNarrativeText = (value = '', max = 1200) => {
    const cleaned = compactText(value || '');
    if (!cleaned || isScriptJunk(cleaned)) return '';
    return truncate(cleaned, max);
};

const normalizeFloorPlans = (items, crawl) =>
    safeArray(items).map(item => {
        const normalized = typeof item === 'string'
            ? { url: item, title: humanizeFromUrl(item) }
            : { url: compactText(item.url || ''), title: compactText(item.title || humanizeFromUrl(item.url || '')) };
        const sourceType = sourceForUrl(normalized.url, crawl) || normalizeSourceType(item?.sourceType);
        return sourceType ? { ...normalized, sourceType } : normalized;
    }).filter(i => i.url);

const normalizePropertyImages = (items, propName) =>
    uniqByMediaKey(
        safeArray(items).map((item, i) => {
            if (typeof item === 'string') return { url: item, title: i === 0 ? `${propName} hero` : `${propName} image ${i + 1}`, description: '', eventType: 'regular' };
            return {
                url: compactText(item.url || ''),
                title: compactText(item.title || `${propName} image ${i + 1}`),
                description: compactText(item.description || ''),
                eventType: item.eventType === 'wedding' ? 'wedding' : 'regular'
            };
        }).filter(i => i.url),
        item => item.url
    );

const sourceForUrl = (url, crawl) => {
    const pdf = (crawl?.pdfs || []).find(item => item.url === url);
    return normalizeSourceType(pdf?.sourceType) || (pdf ? classifyPdfSource(pdf) : '');
};

const sourceFromEvidence = (venue, crawl) => {
    const title = compactText(venue?.title || '').toLowerCase();
    const matchingPdfs = (crawl?.pdfs || []).filter(pdf => {
        const hay = `${pdf.title || ''} ${pdf.url || ''} ${pdf.text || ''}`.toLowerCase();
        return title && hay.includes(title);
    });
    return bestSource(
        venue?.sourceType,
        venue?.fieldSources?.title,
        ...matchingPdfs.map(pdf => normalizeSourceType(pdf.sourceType) || classifyPdfSource(pdf))
    ) || 'website';
};

const evidenceTextForVenue = (venue, crawl) => {
    const title = compactText(venue?.title || '');
    const lowerTitle = title.toLowerCase();
    const base = [
        title,
        venue?.type,
        safeArray(venue?.eventTypes).join(' '),
        safeArray(venue?.eventSubTypes).join(' ')
    ].join(' ');

    const snippetsAroundTitle = (text = '', radius = 1800) => {
        if (!lowerTitle) return '';
        const lower = text.toLowerCase();
        const snippets = [];
        let index = lower.indexOf(lowerTitle);
        while (index >= 0 && snippets.length < 4) {
            snippets.push(text.slice(Math.max(0, index - radius), Math.min(text.length, index + title.length + radius)));
            index = lower.indexOf(lowerTitle, index + title.length);
        }
        return snippets.join(' ');
    };

    const pageText = (crawl?.pages || [])
        .map(page => snippetsAroundTitle(`${page.url} ${page.title} ${page.h1} ${page.headings.join(' ')} ${page.text}`))
        .filter(Boolean)
        .join(' ');

    const pdfText = (crawl?.pdfs || [])
        .map(pdf => snippetsAroundTitle(`${pdf.title} ${pdf.url} ${pdf.text || ''}`, 2400))
        .filter(Boolean)
        .join(' ');

    return truncate(`${base} ${pageText} ${pdfText}`, 30000);
};

const isNonVenueTitle = (title = '') => {
    const lower = compactText(title).toLowerCase();
    if (!lower) return true;
    if (NON_VENUE_HEADINGS.includes(lower)) return true;
    return /\b(reviews?|testimonials?|rooms?\s*&?\s*suites?|offers?|deals?|dining|restaurants?|spa|gallery|photos?|contact|location|about|blog|social|privacy|terms|faq|amenities|facilities)\b/i.test(lower);
};

const hasVenueQualifyingSignal = (venue, evidence = '') => {
    const hay = `${venue.title || ''} ${venue.type || ''} ${safeArray(venue.eventTypes).join(' ')} ${evidence}`.toLowerCase();
    const hasDocumentEvidence = safeArray(venue.floorPlans).length > 0 &&
        /\b(floor\s*plan|floorplan|capacity chart|capacity table|fact sheet|factsheet|meeting room|ballroom|conference room|banquet)\b/i.test(evidence);
    if (Number(venue.capacity) > 0 || safeArray(venue.layouts).length > 0 || hasDocumentEvidence) return true;
    return /\b(ballroom|meeting room|meeting space|conference room|boardroom|terrace|rooftop|garden|lawn|event hall|function room|banquet setup|banquet hall|conference setup|wedding venue|event hosting|event space|host(?:s|ing)? events?)\b/i.test(hay);
};

const normalizeCapacity = (value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 && parsed <= 100000 ? parsed : undefined;
};

const normalizeVenueLayouts = (layouts) => {
    const seen = new Set();
    return safeArray(layouts)
        .map(layout => ({
            type: normalizeLayoutType(layout?.type),
            capacity: normalizeCapacity(layout?.capacity)
        }))
        .filter(layout => layout.type && layout.capacity)
        .filter(layout => {
            const key = `${layout.type}:${layout.capacity}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
};

const normalizeVenueEnvironment = (environment, evidence) => {
    const raw = compactText(environment);
    if (/^indoor$/i.test(raw) && /\b(indoor|indoors|inside)\b/i.test(evidence)) return 'Indoor';
    if (/^outdoor$/i.test(raw) && /\b(outdoor|outdoors|outside|open-air|open air|al fresco)\b/i.test(evidence)) return 'Outdoor';
    return 'Unknown';
};

const normalizeVenueView = (view, evidence) => {
    const raw = compactText(view);
    const explicitRaw = VIEW_PATTERNS.find(([label]) => label === raw);
    if (explicitRaw && explicitRaw[1].test(evidence)) return raw;
    return extractExplicitView(evidence);
};

const buildVenueFieldSources = (venue, primarySource, crawl) => {
    const existing = venue?.fieldSources || {};
    const floorPlanSource = bestSource(...safeArray(venue?.floorPlans).map(url => sourceForUrl(url, crawl)));
    const layoutSource = bestSource(existing.layouts, existing.capacity, venue?.sourceType, floorPlanSource, primarySource);
    const sourceFor = (field, hasValue, fallback = primarySource) =>
        hasValue ? (bestSource(existing[field], fallback) || fallback) : '';

    return {
        title: sourceFor('title', Boolean(compactText(venue?.title)), primarySource),
        type: sourceFor('type', Boolean(compactText(venue?.type)), primarySource),
        eventTypes: sourceFor('eventTypes', safeArray(venue?.eventTypes).length > 0, primarySource),
        eventSubTypes: sourceFor('eventSubTypes', safeArray(venue?.eventSubTypes).length > 0, primarySource),
        view: sourceFor('view', Boolean(compactText(venue?.view)), primarySource),
        style: sourceFor('style', Boolean(compactText(venue?.style)), primarySource),
        environment: sourceFor('environment', ['Indoor', 'Outdoor'].includes(compactText(venue?.environment)), primarySource),
        capacity: sourceFor('capacity', normalizeCapacity(venue?.capacity), layoutSource),
        dimensions: sourceFor('dimensions', Boolean(compactText(venue?.dimensions)), bestSource(existing.dimensions, venue?.sourceType, primarySource)),
        areaSqm: sourceFor('areaSqm', normalizeCapacity(venue?.areaSqm), bestSource(existing.areaSqm, venue?.sourceType, primarySource)),
        layouts: sourceFor('layouts', safeArray(venue?.layouts).length > 0, layoutSource),
        pricing: sourceFor('pricing', venue?.pricing && Object.keys(venue.pricing).length > 0, primarySource),
        images: sourceFor('images', safeArray(venue?.images).length > 0, primarySource),
        video: sourceFor('video', Boolean(compactText(venue?.video)), primarySource),
        virtualTour: sourceFor('virtualTour', Boolean(compactText(venue?.virtualTour)), primarySource),
        floorPlans: sourceFor('floorPlans', safeArray(venue?.floorPlans).length > 0, floorPlanSource || primarySource)
    };
};

const scoreVenueConfidence = (venue, evidence = '') => {
    let score = 0;
    if (isValidVenueTitle(venue.title)) score += 20;
    if (venue.type) score += 15;
    if (venue.capacity || safeArray(venue.layouts).length > 0) score += 25;
    if (safeArray(venue.floorPlans).length > 0) score += 15;
    if (hasVenueQualifyingSignal(venue, evidence)) score += 15;
    if (safeArray(venue.eventTypes).length > 0) score += 5;
    if (safeArray(venue.images).length > 0) score += 5;
    score += normalizeSourceType(venue.sourceType) === 'website' ? 10 : 15;

    if (isNonVenueTitle(venue.title)) score -= 60;
    if (!hasVenueQualifyingSignal(venue, evidence)) score -= 35;
    if (!venue.type && safeArray(venue.layouts).length === 0 && !venue.capacity) score -= 20;

    return Math.max(0, Math.min(100, Math.round(score)));
};

const normalizeVenue = (venue, crawl) => {
    const evidence = evidenceTextForVenue(venue, crawl);
    const primarySource = sourceFromEvidence(venue, crawl);
    const title = compactText(venue?.title || '');
    const rawType = compactText(venue?.type || '');
    const inferredType = inferVenueType(title) || inferVenueType(rawType) || rawType || inferVenueType(evidence);
    const layouts = normalizeVenueLayouts(venue?.layouts);
    const capacity = normalizeCapacity(venue?.capacity);
    const dimensions = compactText(venue?.dimensions || '');
    const areaSqm = normalizeCapacity(venue?.areaSqm);
    const floorPlans = safeArray(venue?.floorPlans).map(compactText).filter(url => /^https?:\/\//i.test(url));
    const normalized = {
        title,
        type: inferredType,
        eventTypes: safeArray(venue?.eventTypes).map(compactText).filter(Boolean),
        eventSubTypes: safeArray(venue?.eventSubTypes).map(compactText).filter(Boolean),
        view: normalizeVenueView(venue?.view, evidence),
        style: compactText(venue?.style || ''),
        environment: normalizeVenueEnvironment(venue?.environment, evidence),
        capacity,
        dimensions,
        areaSqm,
        layouts,
        pricing: (venue?.pricing && typeof venue.pricing === 'object') ? venue.pricing : {},
        images: uniqByMediaKey(safeArray(venue?.images).map(compactText).filter(url => /^https?:\/\//i.test(url))),
        video: compactText(venue?.video || ''),
        virtualTour: compactText(venue?.virtualTour || ''),
        floorPlans,
        sourceType: primarySource
    };

    normalized.fieldSources = buildVenueFieldSources({ ...venue, ...normalized }, primarySource, crawl);
    normalized.confidenceScore = scoreVenueConfidence(normalized, evidence);
    normalized.validation = {
        hasVenueSignal: hasVenueQualifyingSignal(normalized, evidence),
        sourceValidated: SOURCE_TYPES.includes(normalized.sourceType),
        capacityValidated: !normalized.capacity || normalized.fieldSources.capacity !== '',
        floorplanValidated: normalized.floorPlans.length === 0 || normalized.fieldSources.floorPlans !== ''
    };

    return normalized;
};

const venueDedupeKey = (venue) =>
    compactText(venue?.title || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .replace(/\b(room|hall|space|venue)\b/g, '')
        .trim();

const preferCandidateField = (existing, candidate, field) => {
    if (!candidate[field]) return false;
    if (field === 'environment' && candidate[field] === 'Unknown') return false;
    const existingSource = existing.fieldSources?.[field] || existing.sourceType;
    const candidateSource = candidate.fieldSources?.[field] || candidate.sourceType;
    const existingRank = SOURCE_PRIORITY[existingSource] || 0;
    const candidateRank = SOURCE_PRIORITY[candidateSource] || 0;
    return !existing[field] || existing[field] === 'Unknown' || candidateRank > existingRank;
};

const mergeVenueRecords = (existing, candidate) => {
    const merged = { ...existing };

    ['title', 'type', 'view', 'style', 'environment', 'dimensions', 'video', 'virtualTour'].forEach(field => {
        if (preferCandidateField(merged, candidate, field)) merged[field] = candidate[field];
    });

    if (preferCandidateField(merged, candidate, 'capacity')) merged.capacity = candidate.capacity;
    if (preferCandidateField(merged, candidate, 'areaSqm')) merged.areaSqm = candidate.areaSqm;

    merged.eventTypes = uniq([...safeArray(existing.eventTypes), ...safeArray(candidate.eventTypes)]);
    merged.eventSubTypes = uniq([...safeArray(existing.eventSubTypes), ...safeArray(candidate.eventSubTypes)]);
    merged.images = uniqByMediaKey([...safeArray(existing.images), ...safeArray(candidate.images)]);
    merged.floorPlans = uniq([...safeArray(existing.floorPlans), ...safeArray(candidate.floorPlans)]);
    merged.pricing = Object.keys(candidate.pricing || {}).length ? candidate.pricing : existing.pricing;

    const layoutByType = new Map();
    [...safeArray(existing.layouts), ...safeArray(candidate.layouts)].forEach(layout => {
        const current = layoutByType.get(layout.type);
        if (!current) {
            layoutByType.set(layout.type, layout);
            return;
        }

        const existingRank = SOURCE_PRIORITY[existing.fieldSources?.layouts || existing.sourceType] || 0;
        const candidateRank = SOURCE_PRIORITY[candidate.fieldSources?.layouts || candidate.sourceType] || 0;
        if (candidateRank > existingRank) layoutByType.set(layout.type, layout);
    });
    merged.layouts = [...layoutByType.values()];

    merged.sourceType = bestSource(existing.sourceType, candidate.sourceType) || existing.sourceType || candidate.sourceType;
    merged.fieldSources = {
        ...existing.fieldSources,
        ...Object.fromEntries(Object.keys(candidate.fieldSources || {}).map(field => [
            field,
            bestSource(existing.fieldSources?.[field], candidate.fieldSources?.[field])
        ]))
    };
    merged.confidenceScore = Math.max(Number(existing.confidenceScore) || 0, Number(candidate.confidenceScore) || 0);
    merged.validation = {
        ...existing.validation,
        duplicateMerged: true,
        sourceValidated: existing.validation?.sourceValidated || candidate.validation?.sourceValidated,
        capacityValidated: existing.validation?.capacityValidated || candidate.validation?.capacityValidated,
        floorplanValidated: existing.validation?.floorplanValidated || candidate.validation?.floorplanValidated
    };

    return merged;
};

const validateAndDedupeVenues = (venues, crawl, warnings = []) => {
    const rejected = { nonVenue: 0, weakSignal: 0, lowConfidence: 0 };
    const normalized = safeArray(venues)
        .map(venue => normalizeVenue(venue, crawl))
        .filter(venue => {
            if (!venue.title || isNonVenueTitle(venue.title)) {
                rejected.nonVenue++;
                return false;
            }
            if (!venue.validation.hasVenueSignal) {
                rejected.weakSignal++;
                return false;
            }
            if (venue.confidenceScore < MIN_VENUE_CONFIDENCE) {
                rejected.lowConfidence++;
                return false;
            }
            return true;
        });

    const byTitle = new Map();
    normalized.forEach(venue => {
        const key = venueDedupeKey(venue);
        if (!key) return;
        const existing = byTitle.get(key);
        byTitle.set(key, existing ? mergeVenueRecords(existing, venue) : venue);
    });

    const deduped = [...byTitle.values()];
    const imageCounts = new Map();
    deduped.flatMap(venue => venue.images || []).forEach(url => {
        const key = canonicalMediaKey(url);
        imageCounts.set(key, (imageCounts.get(key) || 0) + 1);
    });
    deduped.forEach(venue => {
        venue.images = safeArray(venue.images).filter(url => imageCounts.get(canonicalMediaKey(url)) === 1);
        if (!venue.images.length) venue.fieldSources.images = '';
    });

    const duplicateCount = normalized.length - deduped.length;
    if (duplicateCount > 0) warnings.push(`Merged ${duplicateCount} duplicate venue record(s).`);
    if (rejected.nonVenue || rejected.weakSignal || rejected.lowConfidence) {
        warnings.push(`Rejected venue candidates: ${rejected.nonVenue} non-venue heading(s), ${rejected.weakSignal} without qualifying venue evidence, ${rejected.lowConfidence} below confidence ${MIN_VENUE_CONFIDENCE}.`);
    }

    return deduped.sort((a, b) => b.confidenceScore - a.confidenceScore);
};

const hasExtractedValue = (value) => {
    if (Array.isArray(value)) return value.length > 0;
    if (value && typeof value === 'object') return Object.values(value).some(hasExtractedValue);
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value === 'boolean') return value === true;
    return Boolean(compactText(value || ''));
};

const buildPropertyFieldSources = (propertyData, crawl) => {
    const pdfSource = bestSource(...safeArray(crawl?.pdfs).map(pdf => normalizeSourceType(pdf.sourceType) || classifyPdfSource(pdf)));
    const floorPlanSource = bestSource(...safeArray(propertyData.floorPlans).map(plan => sourceForUrl(plan.url, crawl))) || pdfSource || 'website';
    const venueSource = bestSource(...safeArray(propertyData.venues).map(venue => venue.sourceType));
    const sourceFor = (field, fallback = 'website') => hasExtractedValue(propertyData[field]) ? fallback : '';

    return {
        propertyType: sourceFor('propertyType'),
        propertyName: sourceFor('propertyName'),
        includeAccommodation: propertyData.includeAccommodation ? 'website' : '',
        chainName: sourceFor('chainName'),
        brand: sourceFor('brand'),
        builtYear: sourceFor('builtYear', pdfSource || 'website'),
        renovatedYear: sourceFor('renovatedYear', pdfSource || 'website'),
        measurementSystem: sourceFor('measurementSystem'),
        socialLinks: sourceFor('socialLinks'),
        overview: sourceFor('overview'),
        floorPlans: sourceFor('floorPlans', floorPlanSource),
        heroImage: sourceFor('heroImage'),
        images: sourceFor('images'),
        video: sourceFor('video'),
        virtualTour: sourceFor('virtualTour'),
        address: sourceFor('address'),
        location: sourceFor('location'),
        fnb: sourceFor('fnb', pdfSource || 'website'),
        production: sourceFor('production', pdfSource || 'website'),
        venues: propertyData.venues?.length ? (venueSource || 'website') : '',
        amenities: sourceFor('amenities', pdfSource || 'website'),
        popularAmenities: sourceFor('popularAmenities', pdfSource || 'website'),
        extraAmenities: sourceFor('extraAmenities', pdfSource || 'website'),
        guestRooms: sourceFor('guestRooms', pdfSource || 'website'),
        seasonality: sourceFor('seasonality', pdfSource || 'website'),
        hostRules: sourceFor('hostRules', pdfSource || 'website'),
        contactInfo: sourceFor('contactInfo')
    };
};

const normalizeMapLink = (value, propertyName, address = {}) => {
    const raw = compactText(value || '');
    if (raw && /^https?:\/\//i.test(raw) && !/[{}]/.test(raw)) {
        try {
            return new URL(raw).toString();
        } catch {
            // Fall back below.
        }
    }

    const query = compactText([
        propertyName,
        address.street,
        address.city,
        address.country
    ].filter(Boolean).join(' '));

    return query ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}` : '';
};

const normalizeExtraction = (extraction, crawl, warnings = []) => {
    const property = extraction.property || {};
    const propName = compactText(property.propertyName || humanizeFromUrl(crawl.startUrl));
    const propImages = normalizePropertyImages(property.images, propName);
    const deterministicVenues = extractCapacityChartVenues(crawl.pdfs);
    const aiVenues = safeArray(extraction.venues || property.venues);
    const venues = validateAndDedupeVenues([...deterministicVenues, ...aiVenues], crawl, warnings);

    const normalizedProperty = {
        propertyType: compactText(property.propertyType || 'Event Venue'),
        propertyName: propName,
        includeAccommodation: Boolean(property.includeAccommodation),
        chainName: compactText(property.chainName || ''),
        brand: compactText(property.brand || ''),
        builtYear: compactText(property.builtYear || ''),
        renovatedYear: compactText(property.renovatedYear || ''),
        measurementSystem: property.measurementSystem === 'Imperial (ft)' ? 'Imperial (ft)' : 'Metric (m)',
        socialLinks: safeArray(property.socialLinks).map(compactText),
        overview: sanitizeNarrativeText(property.overview || '', 1200),
        floorPlans: normalizeFloorPlans(property.floorPlans, crawl),
        heroImage: compactText(property.heroImage || propImages[0]?.url || ''),
        images: propImages,
        video: normalizeMediaObject(property.video),
        virtualTour: normalizeMediaObject(property.virtualTour),
        address: {
            title: compactText(property.address?.title || ''),
            street: compactText(property.address?.street || ''),
            city: compactText(property.address?.city || ''),
            state: compactText(property.address?.state || ''),
            zipCode: compactText(property.address?.zipCode || ''),
            country: compactText(property.address?.country || '')
        },
        location: {
            mapLink: normalizeMapLink(property.location?.mapLink, propName, property.address),
            coordinates: {
                lat: Number(property.location?.coordinates?.lat) || undefined,
                lng: Number(property.location?.coordinates?.lng) || undefined
            }
        },
        fnb: {
            options: safeArray(property.fnb?.options).map(compactText),
            cuisineType: compactText(property.fnb?.cuisineType || ''),
            foodPreference: compactText(property.fnb?.foodPreference || ''),
            requirements: sanitizeNarrativeText(property.fnb?.requirements || '', 800),
            menus: normalizeFloorPlans(property.fnb?.menus, crawl),
            foodPhotos: safeArray(property.fnb?.foodPhotos).map(compactText)
        },
        production: {
            audioVisual: safeArray(property.production?.audioVisual).map(compactText),
            lighting: safeArray(property.production?.lighting).map(compactText),
            staging: safeArray(property.production?.staging).map(compactText),
            furniture: safeArray(property.production?.furniture).map(compactText),
            decor: safeArray(property.production?.decor).map(compactText),
            logistics: safeArray(property.production?.logistics).map(compactText),
            duration: safeArray(property.production?.duration).map(compactText),
            safety: safeArray(property.production?.safety).map(compactText),
            extraRequirements: property.production?.extraRequirements || {}
        },
        venues,
        amenities: safeArray(property.amenities).map(compactText),
        popularAmenities: safeArray(property.popularAmenities).map(compactText),
        extraAmenities: sanitizeNarrativeText(property.extraAmenities || '', 800),
        guestRooms: {
            totalRooms: Number(property.guestRooms?.totalRooms) || undefined,
            checkInTime: compactText(property.guestRooms?.checkInTime || ''),
            roomTypes: safeArray(property.guestRooms?.roomTypes)
                .map(r => ({ type: compactText(r?.type || ''), count: Number(r?.count) || undefined }))
                .filter(r => r.type || r.count)
        },
        seasonality: {
            highSeason: safeArray(property.seasonality?.highSeason),
            shoulderSeason: safeArray(property.seasonality?.shoulderSeason),
            lowSeason: safeArray(property.seasonality?.lowSeason)
        },
        hostRules: {
            venueDescription: sanitizeNarrativeText(property.hostRules?.venueDescription || '', 1000),
            checkInOutTimes: sanitizeNarrativeText(property.hostRules?.checkInOutTimes || '', 400),
            beveragePolicy: sanitizeNarrativeText(property.hostRules?.beveragePolicy || '', 600),
            cancellationPolicy: sanitizeNarrativeText(property.hostRules?.cancellationPolicy || '', 600),
            healthSafetyGuidelines: sanitizeNarrativeText(property.hostRules?.healthSafetyGuidelines || '', 600),
            additionalInfo: sanitizeNarrativeText(property.hostRules?.additionalInfo || '', 800)
        },
        contactInfo: safeArray(property.contactInfo)
            .map(c => ({
                title: compactText(c?.title || ''),
                name: compactText(c?.name || ''),
                designation: compactText(c?.designation || ''),
                email: compactText(c?.email || ''),
                phone: compactText(c?.phone || '')
            }))
            .filter(c => c.email || c.phone || c.name)
    };

    const propertyFieldSources = buildPropertyFieldSources(normalizedProperty, crawl);
    normalizedProperty.sourceType = propertyFieldSources.propertyName || 'website';
    normalizedProperty.fieldSources = propertyFieldSources;

    return { property: normalizedProperty };
};

// ─── Main export ──────────────────────────────────────────────────────────────
const scanWebsiteAndCreateProperty = async ({ url, partnerId, onProgress = () => { } }) => {
    const startUrl = normalizeWebsiteUrl(url);
    const deadline = Date.now() + SCAN_JOB_TIMEOUT_MS;

    // 1. Crawl
    const crawl = await crawlWebsite(startUrl, onProgress, deadline);
    assertWithinDeadline(deadline);

    onProgress('Discovering Venue Pages');
    const warnings = [...crawl.warnings];
    if (crawl.pages.length === 0 && crawl.pdfs.length === 0)
        warnings.push('No readable pages found. Property created with domain info only.');

    // 2. Heuristic extraction (always runs)
    const heuristic = buildHeuristicExtraction(crawl);

    // 3. AI refinement
    let extracted;
    try {
        const aiTimeout = Math.max(OPENAI_TIMEOUT_MS, GEMINI_TIMEOUT_MS);
        const remainingMs = Math.max(1000, Math.min(aiTimeout, deadline - Date.now()));
        extracted = await withTimeout(extractWithAI(crawl, heuristic, warnings, onProgress), remainingMs, 'AI extraction');
    } catch (error) {
        if (REQUIRE_AI_EXTRACTION) throw error;
        warnings.push(`AI extraction timed out/failed (using heuristic): ${error.message}`);
        extracted = heuristic;
    }

    onProgress('Extracting Venue Information');
    assertWithinDeadline(deadline);

    // 4. Normalise
    const normalized = normalizeExtraction(extracted, crawl, warnings);

    const propertyData = {
        ...normalized.property,
        partner: partnerId
    };

    if (!propertyData.venues?.length)
        warnings.push('No dedicated venue pages detected — property created without embedded venue spaces.');

    // 5. Save
    onProgress('Saving Property');
    assertWithinDeadline(deadline);
    const property = await Property.create(propertyData);
    onProgress('Saving Venues');
    const savedProperty = await Property.findById(property._id).lean();
    onProgress('Scan Complete');

    return {
        propertyId: savedProperty._id,
        propertyName: savedProperty.propertyName,
        venueCount: savedProperty.venues?.length || 0,
        venueIds: (savedProperty.venues || []).map(v => v._id),
        venues: (savedProperty.venues || []).map(v => ({
            _id: v._id,
            title: v.title,
            type: v.type,
            confidenceScore: v.confidenceScore,
            sourceType: v.sourceType,
            capacity: Math.max(
                Number(v.capacity) || 0,
                safeArray(v.layouts).reduce((max, l) => Math.max(max, Number(l.capacity) || 0), 0)
            )
        })),
        property: savedProperty,
        crawl: {
            startUrl,
            pagesScanned: crawl.pages.length,
            pdfsDiscovered: crawl.pdfs.length,
            imagesDiscovered: uniq(crawl.pages.flatMap(p => (p.images || []).map(i => i.url))).length,
            maxPages: MAX_PAGES,
            maxDepth: MAX_DEPTH
        },
        warnings
    };
};

module.exports = { scanWebsiteAndCreateProperty };
