'use strict';

const cheerio = require('cheerio');
const OpenAI = require('openai');

const FETCH_TIMEOUT_MS = Number(process.env.AI_PROPERTY_SCAN_FETCH_TIMEOUT_MS || 30000);
const AI_TIMEOUT_MS = Number(process.env.AI_PROPERTY_SCAN_AI_TIMEOUT_MS || 90000);
const MAX_PAGE_TEXT = Number(process.env.AI_PROPERTY_SCAN_MAX_TEXT || 80000);
const MAX_IMAGES = Number(process.env.AI_PROPERTY_SCAN_MAX_IMAGES || 150);
const MAX_LINKS = Number(process.env.AI_PROPERTY_SCAN_MAX_LINKS || 250);
const MAX_VENUE_DETAIL_PAGES = Number(process.env.AI_PROPERTY_SCAN_MAX_VENUE_DETAIL_PAGES || 80);
const MAX_VENUE_IMAGES_PER_VENUE = Number(process.env.AI_PROPERTY_SCAN_MAX_VENUE_IMAGES_PER_VENUE || 24);
const VENUE_DETAIL_FETCH_CONCURRENCY = Number(process.env.AI_PROPERTY_SCAN_VENUE_FETCH_CONCURRENCY || 4);

const compactText = (value) => String(value || '').replace(/\s+/g, ' ').trim();
const compactPageText = (page) => compactText([page?.title, page?.description, page?.pageText, page?.rawText].filter(Boolean).join(' '));

const unique = (items) => {
    const seen = new Set();
    return items.filter((item) => {
        const key = typeof item === 'string' ? item : JSON.stringify(item);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
};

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

const asArray = (value) => Array.isArray(value) ? value : [];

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

const parseSrcset = (srcset = '') =>
    String(srcset || '')
        .split(',')
        .map((part) => compactText(part).split(/\s+/)[0])
        .filter(Boolean);

const canonicalMediaKey = (url = '') => {
    try {
        const parsed = new URL(url);
        [
            'imwidth', 'imheight', 'width', 'height', 'w', 'h', 'q', 'quality',
            'fit', 'crop', 'auto', 'format', 'fm', 'dpr', 'v'
        ].forEach((param) => parsed.searchParams.delete(param));
        parsed.hash = '';
        return parsed.toString().toLowerCase();
    } catch {
        return compactText(url).toLowerCase();
    }
};

const uniqueByMediaUrl = (items, getUrl = (item) => item) => {
    const seen = new Set();
    return asArray(items).filter((item) => {
        const key = canonicalMediaKey(getUrl(item));
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
};

const urlCompareKey = (value = '') => {
    try {
        const parsed = new URL(value);
        parsed.hash = '';
        parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
        return parsed.toString().toLowerCase();
    } catch {
        return compactText(value).toLowerCase();
    }
};

const humanizeUrl = (value = '') => {
    try {
        const parsed = new URL(value);
        const last = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || parsed.hostname);
        return compactText(last.replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ')
            .replace(/\b\w/g, (char) => char.toUpperCase()));
    } catch {
        return '';
    }
};

const matchKey = (value = '') =>
    compactText(value)
        .toLowerCase()
        .replace(/&/g, ' and ')
        .replace(/[^a-z0-9]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

const matchTokens = (value = '') =>
    matchKey(value)
        .split(/\s+/)
        .filter((token) => token.length > 2 || /^\d+$/.test(token))
        .filter((token) => !['the', 'and', 'room', 'hall', 'venue', 'space', 'event', 'events', 'at'].includes(token));

const MONTH_RANGE_REGEX = /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}\s*-\s*(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}\b/gi;

const isVenueWiseUrl = (value = '') => {
    try {
        return /(^|\.)venuewise\.com$/i.test(new URL(value).hostname);
    } catch {
        return false;
    }
};

const VENUE_VIEW_OPTIONS = [
    'Beach View',
    'Burj Khalifa View',
    'Canal View',
    'City View',
    'Creek View',
    'Desert View',
    'Garden View',
    'Golf Course View',
    'Harbor View',
    'Historical Site View',
    'Lagoon View',
    'Lake View',
    'Landmark View',
    'Meadow/Field',
    'No View',
    'Ocean View',
    'Partial Sea View',
    'Polo View',
    'Pool View',
    'Sea View',
    'Skyline View',
    'Street View',
    'Sunrise View',
    'Sunset View',
    'Track View',
    'Urban View'
];

const VENUE_STYLE_OPTIONS = [
    'Arabic',
    'Art Deco',
    'Asian and Zen',
    'Bohemian (Boho)',
    'Casual',
    'Classic',
    'Classic and Traditional',
    'Contemporary',
    'Desert Oasis',
    'Eclectic',
    'Elegant',
    'Futuristic',
    'Garden',
    'Glamorous',
    'Gothic',
    'High-Tech',
    'Industrial',
    'Luxury',
    'Mediterranean',
    'Minimalistic',
    'Modern',
    'Modern and Minimalist',
    'Romantic',
    'Rustic and Farmhouse',
    'Scandinavian',
    'Sophisticated',
    'Traditional',
    'Tropical',
    'Western',
    'Worldly'
];

const FACILITY_OPTIONS = [
    '24 Hour Security',
    'Accessible Parking',
    'Air Conditioning',
    'Airport Shuttle',
    'All Inclusive',
    'ATM/Cash Machine On Site',
    'Barber and Beauty Salon',
    'Beach Access',
    'Billiards',
    'Bowling',
    'Business Center',
    'Car Rental',
    'CCTV in Common Areas',
    'CCTV Outside Property',
    "Children's Playground",
    'Concierge',
    'Conference Phone',
    'Currency Exchange',
    'Designated Smoking Area',
    'DJ Booth',
    'Electric Vehicle Charging Station',
    'Extended Stay',
    'Facilities for Physically Challenged Guests',
    'Family Rooms',
    'Fishing',
    'Fitness Center',
    'Flipchart',
    'Games Room',
    'Garden',
    'Golf Course',
    'Horse Riding',
    'Hot tub or Jacuzzi',
    'Indoor Pool',
    'Internet Access',
    'Key Access',
    'Lectern',
    'LED Wall',
    'Lighting Equipment',
    'Live Sport Events',
    'Livestream Capabilities',
    'Meeting Spaces',
    'Night Club or DJ',
    'Non-Smoking Rooms',
    'Non-Smoking throughout',
    'Onsite Gift Shop',
    'On site Parking',
    'Outdoor Pool',
    'Piano',
    'Portable Heaters',
    'Portable Walls',
    'Private beach area',
    'Public Parking',
    'Safety Deposit Box',
    'Skiing facilities',
    'Snack Bar or Mini Bar',
    'Snorkeling',
    'Soundproof Rooms',
    'Spa and Wellness Center',
    'Staging Area',
    'Steam Room',
    'Sun Terrace',
    'Table Linens',
    'Table Tennis',
    'Taxi Access',
    'Tennis Court',
    'Terrace',
    'Toilet with Grab Rails',
    'Tour Desk',
    'Valet Parking',
    'Video Conferencing',
    'VIP Services',
    'Wake-up Service',
    'Water Park',
    'Water Sports Facilities',
    'Wheelchair Accessibility',
    'Whiteboard',
    'Yoga Classes'
];

const VIEW_ALIASES = {
    beach: 'Beach View',
    'beach view': 'Beach View',
    'burj khalifa': 'Burj Khalifa View',
    'burj khalifa view': 'Burj Khalifa View',
    canal: 'Canal View',
    'canal view': 'Canal View',
    city: 'City View',
    'city view': 'City View',
    creek: 'Creek View',
    'creek view': 'Creek View',
    desert: 'Desert View',
    'desert view': 'Desert View',
    garden: 'Garden View',
    'garden view': 'Garden View',
    golf: 'Golf Course View',
    'golf course': 'Golf Course View',
    'golf course view': 'Golf Course View',
    harbor: 'Harbor View',
    harbour: 'Harbor View',
    'harbor view': 'Harbor View',
    'harbour view': 'Harbor View',
    historical: 'Historical Site View',
    'historical site': 'Historical Site View',
    'historical site view': 'Historical Site View',
    lagoon: 'Lagoon View',
    'lagoon view': 'Lagoon View',
    lake: 'Lake View',
    'lake view': 'Lake View',
    landmark: 'Landmark View',
    'landmark view': 'Landmark View',
    meadow: 'Meadow/Field',
    field: 'Meadow/Field',
    'meadow field': 'Meadow/Field',
    'meadow/field': 'Meadow/Field',
    none: 'No View',
    'no view': 'No View',
    ocean: 'Ocean View',
    'ocean view': 'Ocean View',
    'partial sea': 'Partial Sea View',
    'partial sea view': 'Partial Sea View',
    polo: 'Polo View',
    'polo view': 'Polo View',
    pool: 'Pool View',
    'pool view': 'Pool View',
    sea: 'Sea View',
    'sea view': 'Sea View',
    skyline: 'Skyline View',
    'skyline view': 'Skyline View',
    street: 'Street View',
    'street view': 'Street View',
    sunrise: 'Sunrise View',
    'sunrise view': 'Sunrise View',
    sunset: 'Sunset View',
    'sunset view': 'Sunset View',
    track: 'Track View',
    'track view': 'Track View',
    urban: 'Urban View',
    'urban view': 'Urban View'
};

const STYLE_ALIASES = {
    artdeco: 'Art Deco',
    'art deco': 'Art Deco',
    asian: 'Asian and Zen',
    zen: 'Asian and Zen',
    'asian and zen': 'Asian and Zen',
    bohemian: 'Bohemian (Boho)',
    boho: 'Bohemian (Boho)',
    'bohemian boho': 'Bohemian (Boho)',
    classic: 'Classic',
    traditional: 'Traditional',
    'classic and traditional': 'Classic and Traditional',
    contemporary: 'Contemporary',
    'desert oasis': 'Desert Oasis',
    'high tech': 'High-Tech',
    'high-tech': 'High-Tech',
    minimalist: 'Minimalistic',
    minimalistic: 'Minimalistic',
    modern: 'Modern',
    'modern minimalist': 'Modern and Minimalist',
    'modern and minimalist': 'Modern and Minimalist',
    rustic: 'Rustic and Farmhouse',
    farmhouse: 'Rustic and Farmhouse',
    'rustic farmhouse': 'Rustic and Farmhouse',
    'rustic and farmhouse': 'Rustic and Farmhouse'
};

const canonicalOption = (value, options, aliases = {}) => {
    const raw = compactText(value);
    if (!raw) return '';
    const key = matchKey(raw);
    const byExact = options.find(option => matchKey(option) === key);
    return byExact || aliases[key] || '';
};

const splitOptionValues = (value) => {
    if (Array.isArray(value)) return value.flatMap(splitOptionValues);
    const raw = compactText(value);
    if (!raw) return [];
    return raw.split(/[,;|]/).map(compactText).filter(Boolean);
};

const normalizeOptionList = (value, options, aliases = {}) =>
    unique(splitOptionValues(value)
        .map(item => canonicalOption(item, options, aliases))
        .filter(Boolean));

const normalizeVenueViewList = (value) => normalizeOptionList(value, VENUE_VIEW_OPTIONS, VIEW_ALIASES);
const normalizeVenueStyleList = (value) => normalizeOptionList(value, VENUE_STYLE_OPTIONS, STYLE_ALIASES);

const normalizeFacilitiesList = (value) => normalizeOptionList(value, FACILITY_OPTIONS);

const validHttpUrl = (value) => {
    try {
        const parsed = new URL(value);
        if (!['http:', 'https:'].includes(parsed.protocol)) return null;
        if (parsed.protocol === 'http:' && /(^|\.)venuewise\.com$/i.test(parsed.hostname)) {
            parsed.protocol = 'https:';
            if (parsed.hostname.toLowerCase() === 'venuewise.com') parsed.hostname = 'www.venuewise.com';
        }
        parsed.hash = '';
        return parsed.toString();
    } catch {
        return null;
    }
};

const absoluteUrl = (value, baseUrl) => {
    if (!value || String(value).startsWith('data:')) return '';
    try {
        const parsed = new URL(value, baseUrl);
        if (!['http:', 'https:'].includes(parsed.protocol)) return '';
        parsed.hash = '';
        return parsed.toString();
    } catch {
        return '';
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

const mapWithConcurrency = async (items, limit, iterator) => {
    const results = new Array(items.length);
    let nextIndex = 0;
    const workerCount = Math.max(1, Math.min(Number(limit) || 1, items.length || 1));

    await Promise.all(Array.from({ length: workerCount }, async () => {
        while (nextIndex < items.length) {
            const currentIndex = nextIndex;
            nextIndex += 1;
            results[currentIndex] = await iterator(items[currentIndex], currentIndex);
        }
    }));

    return results;
};

const fetchHtml = async (url) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
        const response = await fetch(url, {
            signal: controller.signal,
            headers: {
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'User-Agent': 'VenuePartnerAIPropertyScanner/1.0'
            }
        });

        if (!response.ok) {
            throw new Error(`URL returned HTTP ${response.status}`);
        }

        const contentType = response.headers.get('content-type') || '';
        if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
            throw new Error('URL did not return an HTML page');
        }

        return await response.text();
    } finally {
        clearTimeout(timer);
    }
};

const collectJsonLd = ($) => {
    const items = [];
    $('script[type="application/ld+json"]').each((_, element) => {
        const text = $(element).contents().text();
        if (!text) return;

        try {
            items.push(JSON.parse(text));
        } catch {
            try {
                const parsed = parseJson(text);
                if (parsed) items.push(parsed);
            } catch { }
        }
    });
    return items.slice(0, 12);
};

const collectEmbeddedImageUrls = (html, baseUrl) => {
    const normalized = decodeEscapedHtml(html || '');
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
        while ((match = pattern.exec(normalized)) !== null) {
            const value = index === 0 ? match[0] : match[1];
            const absolute = absoluteUrl(cleanUrlCandidate(value), baseUrl);
            if (absolute && !isLowValueImage(absolute)) candidates.push(absolute);
        }
    });

    return uniqueByMediaUrl(candidates);
};

const collectImages = ($, baseUrl, html = '') => {
    const images = [];
    const imageContext = (element) => {
        const parts = [];
        let node = $(element);
        for (let depth = 0; depth < 5; depth += 1) {
            node = node.parent();
            if (!node.length) break;
            parts.push(node.attr('id') || '');
            parts.push(node.attr('class') || '');
            const text = compactText(node.text()).slice(0, 180);
            if (text) parts.push(text);
        }
        return compactText(parts.join(' '));
    };

    const pushImage = (url, alt = '', context = '') => {
        const absolute = absoluteUrl(cleanUrlCandidate(url), baseUrl);
        if (!absolute || isLowValueImage(absolute)) return;
        images.push({ url: absolute, alt: compactText(alt), context: compactText(context) });
    };

    $('meta[property="og:image"], meta[name="twitter:image"], meta[itemprop="image"], link[rel="preload"][as="image"], link[rel="image_src"]').each((_, element) => {
        pushImage($(element).attr('content') || $(element).attr('href'), 'Primary image');
    });

    $('img').each((_, element) => {
        [
            'src',
            'data-src',
            'data-lazy-src',
            'data-original',
            'data-image',
            'data-bg',
            'data-background',
            'poster'
        ].forEach((attr) => {
            pushImage($(element).attr(attr), $(element).attr('alt') || $(element).attr('title') || '', imageContext(element));
        });
        parseSrcset($(element).attr('srcset')).forEach((src) => {
            pushImage(src, $(element).attr('alt') || $(element).attr('title') || '', imageContext(element));
        });
        parseSrcset($(element).attr('data-srcset')).forEach((src) => {
            pushImage(src, $(element).attr('alt') || $(element).attr('title') || '', imageContext(element));
        });
    });

    $('source').each((_, element) => {
        parseSrcset($(element).attr('srcset')).forEach((src) => pushImage(src, '', imageContext(element)));
        parseSrcset($(element).attr('data-srcset')).forEach((src) => pushImage(src, '', imageContext(element)));
    });

    $('[style*="background"], [data-bg], [data-background]').each((_, element) => {
        pushImage($(element).attr('data-bg') || $(element).attr('data-background'), '', imageContext(element));
        const style = $(element).attr('style') || '';
        const matches = style.matchAll(/url\(["']?([^"')]+)["']?\)/gi);
        for (const match of matches) pushImage(match[1], '', imageContext(element));
    });

    collectEmbeddedImageUrls(html, baseUrl).forEach((url) => pushImage(url, '', 'Embedded gallery image'));

    return uniqueByMediaUrl(images, (image) => image.url).slice(0, MAX_IMAGES);
};

const collectEmbeddedLinks = (html, baseUrl) => {
    const normalized = decodeEscapedHtml(html || '');
    const links = [];
    const absoluteMatches = normalized.match(/https?:\/\/[^\s"'<>\\)]+/gi) || [];
    const relativePattern = /["'`](\/[^"'`<> ]*(?:venue|venues|meeting|meetings|event|events|wedding|weddings|ballroom|conference|special-events|gallery|photo)[^"'`<> ]*)["'`]/gi;
    let match;

    absoluteMatches.forEach((href) => {
        const url = absoluteUrl(cleanUrlCandidate(href), baseUrl);
        if (url) links.push({ text: humanizeUrl(url), url, source: 'embedded' });
    });

    while ((match = relativePattern.exec(normalized)) !== null) {
        const url = absoluteUrl(cleanUrlCandidate(match[1]), baseUrl);
        if (url) links.push({ text: humanizeUrl(url), url, source: 'embedded' });
    }

    return links;
};

const collectLinks = ($, baseUrl, html = '') => {
    const links = [];
    $('a[href]').each((_, element) => {
        const href = absoluteUrl($(element).attr('href'), baseUrl);
        if (!href) return;

        const label = compactText($(element).text() || $(element).attr('aria-label') || $(element).attr('title'));
        if (!label && !/(pdf|floor|virtual|tour|video|menu|brochure|map|contact|venue|meeting|event|gallery|photo)/i.test(href)) return;

        links.push({ text: label, url: href, source: 'anchor' });
    });

    $('iframe[src], video, source[src]').each((_, element) => {
        const url = $(element).attr('src') || $(element).attr('data-src');
        const href = absoluteUrl(url, baseUrl);
        if (href) {
            links.push({ text: humanizeUrl(href) || 'Video content', url: href, source: 'media' });
        }
    });

    collectEmbeddedLinks(html, baseUrl).forEach((link) => links.push(link));

    const seen = new Set();
    return links.filter((link) => {
        const key = `${urlCompareKey(link.url)}:${matchKey(link.text)}:${link.source || ''}`;
        if (!link.url || seen.has(key)) return false;
        seen.add(key);
        return true;
    }).slice(0, MAX_LINKS);
};

const extractReadablePage = (html, url) => {
    const $ = cheerio.load(html);

    const title = compactText($('title').first().text());
    const description = compactText(
        $('meta[name="description"]').attr('content') ||
        $('meta[property="og:description"]').attr('content') ||
        ''
    );

    const jsonLd = collectJsonLd($);
    const images = collectImages($, url, html);
    const links = collectLinks($, url, html);

    $('script, style, noscript, svg, iframe, canvas').remove();
    const rawText = compactText($('body').text()).slice(0, MAX_PAGE_TEXT);

    const headings = [];
    $('h1,h2,h3').each((_, element) => {
        const text = compactText($(element).text());
        if (text) headings.push(text);
    });

    const contentBlocks = [];
    $('h1,h2,h3,h4,p,li,dt,dd,td,th,address').each((_, element) => {
        const text = compactText($(element).text());
        if (text && text.length > 1) contentBlocks.push(text);
    });

    const pageText = unique(contentBlocks)
        .join('\n')
        .slice(0, MAX_PAGE_TEXT);

    return {
        url,
        title,
        description,
        headings: unique(headings).slice(0, 200),
        pageText,
        rawText,
        images,
        links,
        jsonLd
    };
};

const sameHost = (left, right) => {
    try {
        return new URL(left).hostname.replace(/^www\./i, '').toLowerCase() ===
            new URL(right).hostname.replace(/^www\./i, '').toLowerCase();
    } catch {
        return false;
    }
};

const pathSegments = (value) => {
    try {
        return decodeURIComponent(new URL(value).pathname)
            .split('/')
            .map((segment) => compactText(segment).toLowerCase())
            .filter(Boolean);
    } catch {
        return [];
    }
};

const startsWithSegments = (segments, prefix) =>
    prefix.length > 0 && prefix.every((segment, index) => segments[index] === segment);

const GENERIC_VENUE_PATH_SEGMENTS = new Set([
    'about',
    'amenities',
    'contact',
    'dining',
    'events',
    'facilities',
    'floor-plans',
    'gallery',
    'hotel-info',
    'location',
    'meetings',
    'overview',
    'photos',
    'photo-gallery',
    'restaurants',
    'rooms',
    'spa',
    'special-events',
    'venues',
    'weddings'
]);

const isVenueDetailLink = (link, sourceUrl) => {
    const url = compactText(link?.url || link);
    if (!url || !sameHost(url, sourceUrl)) return false;

    const sourceSegments = pathSegments(sourceUrl);
    const candidateSegments = pathSegments(url);
    const lastSegment = candidateSegments[candidateSegments.length - 1] || '';
    if (!candidateSegments.length || urlCompareKey(url) === urlCompareKey(sourceUrl)) return false;
    if (GENERIC_VENUE_PATH_SEGMENTS.has(lastSegment)) return false;

    const underProperty = startsWithSegments(candidateSegments, sourceSegments) && candidateSegments.length > sourceSegments.length;
    if (underProperty) return true;

    const hay = `${url} ${link?.text || ''}`.toLowerCase();
    return /\b(venue|venues|meeting|meetings|event-space|event-spaces|ballroom|boardroom|conference|banquet|function-room|wedding)\b/i.test(hay);
};

const venueDetailLinkScore = (link, sourceUrl) => {
    const url = compactText(link?.url || link);
    const sourceSegments = pathSegments(sourceUrl);
    const candidateSegments = pathSegments(url);
    const underProperty = startsWithSegments(candidateSegments, sourceSegments) && candidateSegments.length > sourceSegments.length;
    const label = matchKey(link?.text || '');
    let score = underProperty ? 100 : 0;

    if (/\/venue(s)?\//i.test(url)) score += 30;
    if (/\b(ballroom|arena|majlis|room|hall|terrace|garden|lawn|boardroom|conference)\b/i.test(`${url} ${label}`)) score += 20;
    if (label && !['view details', 'learn more', 'explore', 'book now'].includes(label)) score += 10;
    score += Math.min(candidateSegments.length, 8);
    return score;
};

const discoverVenueDetailLinks = (page, sourceUrl) => {
    const byUrl = new Map();
    const candidateLinks = asArray(page.links).filter((link) => isVenueDetailLink(link, sourceUrl));
    const anchorLinks = candidateLinks.filter((link) => link.source === 'anchor');
    const linksToUse = anchorLinks.length ? anchorLinks : candidateLinks;

    linksToUse
        .forEach((link) => {
            const key = urlCompareKey(link.url);
            const existing = byUrl.get(key);
            const text = compactText([existing?.text, link.text, humanizeUrl(link.url)].filter(Boolean).join(' '));
            byUrl.set(key, { text, url: link.url });
        });

    return Array.from(byUrl.values())
        .sort((a, b) => venueDetailLinkScore(b, sourceUrl) - venueDetailLinkScore(a, sourceUrl))
        .slice(0, MAX_VENUE_DETAIL_PAGES);
};

const fetchVenueDetailPages = async (page, sourceUrl) => {
    const links = discoverVenueDetailLinks(page, sourceUrl);
    const warnings = [];

    const results = await mapWithConcurrency(links, VENUE_DETAIL_FETCH_CONCURRENCY, async (link, index) => {
        try {
            const html = await fetchHtml(link.url);
            const detailPage = extractReadablePage(html, link.url);
            detailPage.sourceLinkText = link.text;
            detailPage.isVenueDetailPage = true;
            detailPage.discoveredOrder = index + 1;
            return detailPage;
        } catch (error) {
            warnings.push(`Could not scan venue page ${link.url}: ${error.message}`);
            return null;
        }
    });

    return { links, pages: results.filter(Boolean), warnings };
};

const pageForAiExtraction = (page, venueDetailPages) => ({
    ...page,
    venueDetailPages: asArray(venueDetailPages).map((detailPage) => ({
        url: detailPage.url,
        title: detailPage.title,
        description: detailPage.description,
        sourceLinkText: detailPage.sourceLinkText,
        headings: asArray(detailPage.headings).slice(0, 80),
        pageText: compactText(detailPage.pageText || detailPage.rawText || '').slice(0, 20000),
        images: isVenueWiseUrl(detailPage.url)
            ? venueSpecificImages(detailPage).map((url) => ({ url }))
            : asArray(detailPage.images).slice(0, 60),
        links: asArray(detailPage.links).slice(0, 80),
        jsonLd: asArray(detailPage.jsonLd).slice(0, 6)
    }))
});

const extractionPrompt = (page) => `
You are an AI property data extraction assistant for the Venue Partner dashboard.

Extract event venue/property details from the provided webpage content. Use only facts present in the webpage content, JSON-LD, links, and image URLs. Do not invent contact names, phone numbers, prices, or policies.

Return only valid JSON with this exact top-level shape:
{
  "property": {
    "propertyType": "hotel | resort | villa | banquet | restaurant",
    "propertyName": "",
    "includeAccommodation": false,
    "chainName": "",
    "brand": "",
    "builtYear": "",
    "renovatedYear": "",
    "measurementSystem": "Metric (m)",
    "socialLinks": [],
    "overview": "",
    "heroImage": "",
    "images": [{"url":"","title":"","description":"","eventType":"regular"}],
    "floorPlans": [{"url":"","title":"","sourceType":"website"}],
    "video": {"url":"","title":"","description":""},
    "virtualTour": {"url":"","title":"","description":""},
    "address": {"title":"","street":"","city":"","state":"","zipCode":"","country":""},
    "location": {"mapLink":"","coordinates":{}},
    "fnb": {"options":[],"cuisineType":"","foodPreference":"","requirements":"","menus":[],"foodPhotos":[]},
    "production": {"audioVisual":[],"lighting":[],"staging":[],"furniture":[],"decor":[],"logistics":[],"duration":[],"safety":[],"extraRequirements":{}},
    "venues": [{"title":"","type":"","eventTypes":[],"eventSubTypes":[],"view":[],"style":[],"environment":"Unknown","capacity":0,"dimensions":"","areaSqm":0,"layouts":[{"type":"","capacity":0}],"pricing":{},"images":[],"video":"","virtualTour":"","floorPlans":[],"sourceType":"AI scan","fieldSources":{},"confidenceScore":0,"validation":{}}],
    "amenities": [],
    "popularAmenities": [],
    "extraAmenities": "",
    "guestRooms": {"totalRooms":0,"checkInTime":"","roomTypes":[]},
    "seasonality": {"highSeason":[],"shoulderSeason":[],"lowSeason":[]},
    "hostRules": {"venueDescription":"","checkInOutTimes":"","beveragePolicy":"","cancellationPolicy":"","healthSafetyGuidelines":"","additionalInfo":""},
    "contactInfo": []
  },
  "confidence": 0,
  "missing": []
}

Rules:
- propertyType must be one of: hotel, resort, villa, banquet, restaurant. Use restaurant for Restaurants / Cafe pages.
- Do not use VenueWise footer/social media links as the property's own socialLinks.
- Use Metric (m) unless the page explicitly uses feet.
- For venues, extract EVERY named venue/space and its layouts/capacities present in the text or links. Do not skip any venues, even if there are 50 to 100+ venues. Extract all of them.
- If venueDetailPages are supplied, treat each as an individual venue page and the source of truth for that venue's title, images, eventTypes, view, and style.
- Venue title must contain only the venue name. Do not append Venue Type, property name, city, or category text to the title.
- Venue images must come only from the matching venue detail page image list. Do not reuse main property images, logos, avatars, review photos, footer images, related venue images, or the same generic image for every venue.
- For VenueWise detail pages, eventTypes must come only from that detail page's Event Type links/values. Do not add event types from the main listing page or unrelated venues.
- Venue view must be an array using only these values when explicitly present: ${VENUE_VIEW_OPTIONS.join(', ')}.
- Venue style must be an array using only these values when explicitly present: ${VENUE_STYLE_OPTIONS.join(', ')}.
- Extract "Most popular facilities" into popularAmenities and "Facilities" into amenities using the exact facility labels present on the page.
- For the VenueWise page format, "Standing or Reception", "Theater or Auditorium", "Banquet rounds", "Boardroom", "U-Shape", "Cabaret", "Classroom", "Cocktail Round" are venue layouts.
- Convert "meters" venue sizes into areaSqm when it is clearly an area/venue size.
- Put venue-wide features such as projectors, parking, sound systems, lighting, furniture, security, catering and beverage into the relevant arrays.
- For images, only use URLs from the supplied image list. Use at most 12 property images.
- Empty fields must be empty strings, empty arrays, false, or 0. Do not use null.

WEBPAGE:
${JSON.stringify(page)}
`;

const extractWithOpenAI = async (page) => {
    if (!process.env.OPENAI_API_KEY) {
        throw new Error('OPENAI_API_KEY is not configured');
    }

    const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const response = await withTimeout(client.chat.completions.create({
        model: process.env.AI_PROPERTY_SCAN_OPENAI_MODEL || process.env.OPENAI_MODEL || 'gpt-4o-mini',
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
            { role: 'system', content: 'You extract venue property data and return JSON only.' },
            { role: 'user', content: extractionPrompt(page) }
        ]
    }), AI_TIMEOUT_MS, 'OpenAI extraction');

    const content = response.choices?.[0]?.message?.content;
    if (!content) throw new Error('OpenAI returned empty content');
    return parseJson(content);
};

const extractWithGemini = async (page) => {
    if (!process.env.GEMINI_API_KEY) {
        throw new Error('GEMINI_API_KEY is not configured');
    }

    const model = process.env.AI_PROPERTY_SCAN_GEMINI_MODEL || process.env.GEMINI_MODEL || 'gemini-1.5-flash-latest';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${process.env.GEMINI_API_KEY}`;
    const response = await withTimeout(fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: extractionPrompt(page) }] }],
            generationConfig: {
                temperature: 0,
                responseMimeType: 'application/json',
                maxOutputTokens: Number(process.env.AI_PROPERTY_SCAN_GEMINI_MAX_TOKENS || 16000)
            }
        })
    }), AI_TIMEOUT_MS, 'Gemini extraction');

    if (!response.ok) {
        let message = `Gemini HTTP ${response.status}`;
        try {
            const body = await response.json();
            message = body.error?.message || message;
        } catch { }
        throw new Error(message);
    }

    const data = await response.json();
    const content = data.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('\n') || '';
    if (!content) throw new Error('Gemini returned empty content');
    return parseJson(content);
};

const extractWithAi = async (page) => {
    const provider = String(process.env.AI_PROPERTY_SCAN_PROVIDER || process.env.SCANNER_AI_PROVIDER || 'auto').toLowerCase();
    const providers = provider === 'openai'
        ? ['openai']
        : provider === 'gemini'
            ? ['gemini']
            : ['openai', 'gemini'];

    const errors = [];
    for (const current of providers) {
        try {
            return current === 'openai'
                ? await extractWithOpenAI(page)
                : await extractWithGemini(page);
        } catch (error) {
            errors.push(`${current}: ${error.message}`);
        }
    }

    throw new Error(`AI extraction failed (${errors.join(' | ')})`);
};

const normalizePropertyType = (value) => {
    const raw = compactText(value).toLowerCase();
    if (raw.includes('restaurant') || raw.includes('cafe')) return 'restaurant';
    if (raw.includes('resort')) return 'resort';
    if (raw.includes('villa')) return 'villa';
    if (raw.includes('banquet')) return 'banquet';
    return 'hotel';
};

const inferPropertyTypeFromText = (text, fallback = '') => {
    const match = compactText(text).match(/\bProperty Type\s+(.+?)\s+(?:Rate|Built|Renovated|Max Capacity|Largest Venue|Number of Venues|Explore)\b/i);
    const raw = compactText(match?.[1] || fallback);
    return normalizePropertyType(raw);
};

const numberOrZero = (value) => {
    const parsed = Number(String(value || '').replace(/[^\d.]/g, ''));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

const normalizeMedia = (value) => {
    if (!value) return { url: '', title: '', description: '' };
    if (typeof value === 'string') return { url: value, title: '', description: '' };
    return {
        url: compactText(value.url || value.file || ''),
        title: compactText(value.title || ''),
        description: compactText(value.description || '')
    };
};

const isVenueWiseSocialLink = (value) => {
    const url = compactText(value).toLowerCase();
    return url.includes('venue-wise') ||
        url.includes('venue.wise') ||
        url.includes('@topvenues') ||
        url.includes('topvenues') ||
        url.includes('61558359572603');
};

const isLowValueImage = (value) => {
    const url = compactText(value).toLowerCase();
    const path = url.split(/[?#]/)[0];
    const hasImageExtension = /\.(jpg|jpeg|png|webp|avif)($|[?#/])/i.test(url);
    const hasImageHint = /(image|img|photo|gallery|media|uploads?|cloudinary|scene7|dam|contentful)/i.test(url);

    return !url ||
        (!hasImageExtension && !hasImageHint) ||
        /(?:%7b|%7d|\{|\}|\$)/i.test(url) ||
        path.endsWith('.svg') ||
        path.endsWith('.gif') ||
        path.endsWith('.ico') ||
        path.endsWith('.js') ||
        path.endsWith('.css') ||
        path.endsWith('.json') ||
        path.endsWith('.xml') ||
        /\/image\/(?:jpeg|jpg|png|webp|avif)$/i.test(path) ||
        url.includes('/assets/svgs/') ||
        url.includes('/icons/') ||
        url.includes('/assets/images/layout/') ||
        url.includes('/assets/images/avatar/') ||
        url.includes('/template/images/profile') ||
        url.includes('/sample/venue') ||
        url.includes('photos-frame') ||
        url.includes('summary_large_image') ||
        url.includes('email-protection') ||
        url.includes('avatar') ||
        url.includes('/profile') ||
        url.includes('profile-photo') ||
        url.includes('tracking-pixel') ||
        url.includes('favicon') ||
        url.includes('logo') ||
        url.includes('placeholder');
};

const isFoodImageCandidate = (image) => {
    const text = compactText([
        image?.url,
        image?.title,
        image?.alt,
        image?.description,
        image?.context
    ].filter(Boolean).join(' ')).toLowerCase();

    if (!text) return false;
    if (/\b(foods?|food[\s-]*photo|food[\s-]*gallery|fnb|f\s*&\s*b|beverage|cuisine|menu|dining|restaurant|catering|buffet|breakfast|lunch|dinner|chef|dish|platter|meal|dessert|cocktail|mocktail|coffee|tea)\b/i.test(text)) {
        return true;
    }
    return /\bfoods-carousel|food-carousel|restaurant-carousel|menu-carousel\b/i.test(text);
};

const canonicalLayoutType = (value) => {
    const raw = compactText(value);
    const lower = raw.toLowerCase().replace(/[-_/]+/g, ' ').replace(/\s+/g, ' ').trim();
    const aliases = {
        theatre: 'Theatre',
        theater: 'Theatre',
        'theatre or auditorium': 'Theatre',
        'theater or auditorium': 'Theatre',
        auditorium: 'Theatre',
        classroom: 'Classroom',
        'u shape': 'U Shape',
        ushape: 'U Shape',
        boardroom: 'Boardroom',
        reception: 'Reception',
        'standing or reception': 'Reception',
        standing: 'Reception',
        banquet: 'Banquet',
        'banquet rounds': 'Banquet',
        cabaret: 'Cabaret',
        'hollow square': 'Hollow Square',
        cocktail: 'Cocktail',
        'cocktail round': 'Cocktail',
        seating: 'Seating',
        'seating capacity': 'Seating',
        'royal conference': 'Royal Conference'
    };
    return aliases[lower] || raw;
};

const canonicalVenueType = (value, title = '') => {
    const raw = compactText(value);
    const combined = `${raw} ${title}`.toLowerCase();

    if (combined.includes('private dining')) return 'Private Dining';
    if (combined.includes('garden and lawn')) return 'Garden';
    if (combined.includes('restaurant') || combined.includes('cafe') || combined.includes('dining')) return 'Restaurant';
    if (combined.includes('ballroom')) return 'Ballroom';
    if (combined.includes('boardroom')) return 'Boardroom';
    if (combined.includes('meeting room')) return 'Meeting Room';
    if (combined.includes('conference')) return 'Conference Room';
    if (combined.includes('terrace')) return 'Terrace';
    if (combined.includes('rooftop')) return 'Rooftop';
    if (combined.includes('garden')) return 'Garden';
    if (combined.includes('lawn')) return 'Lawn';
    if (combined.includes('function')) return 'Function Room';
    if (combined.includes('hall')) return 'Event Hall';

    return raw;
};

const stripVenueTypeFromTitle = (title = '', type = '') => {
    let cleaned = compactText(title);
    const rawType = compactText(type);
    if (!cleaned) return '';

    const typeCandidates = unique([
        rawType,
        'Garden and Lawn',
        'Private Dining',
        'Meeting Room',
        'Conference Room',
        'Boardroom',
        'Ballroom',
        'Terrace',
        'Rooftop',
        'Garden',
        'Lawn',
        'Event Hall',
        'Function Room',
        'Restaurant'
    ])
        .filter(Boolean)
        .sort((a, b) => b.length - a.length);

    for (const candidate of typeCandidates) {
        const escaped = candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const isSingleWord = !/\s/.test(candidate);

        if (isSingleWord) {
            cleaned = cleaned
                .replace(new RegExp(`\\s+[-–—|:]+\\s*${escaped}$`, 'i'), '')
                .replace(new RegExp(`^${escaped}\\s+[-–—|:]+\\s*`, 'i'), '');
            continue;
        }

        cleaned = cleaned
            .replace(new RegExp(`\\s+${escaped}$`, 'i'), '')
            .replace(new RegExp(`^${escaped}\\s+`, 'i'), '');
    }

    return compactText(cleaned) || compactText(title);
};

const canonicalVenueTitle = (value, type = '') => {
    const title = stripVenueTypeFromTitle(value, type);
    const venueType = compactText(type);
    if (!title) return '';

    const lowerTitle = title.toLowerCase();
    const lowerType = venueType.toLowerCase();

    if (lowerType && lowerTitle === `${lowerType} ${lowerType}`) return venueType;
    if (lowerType === 'private dining' && lowerTitle.includes('private dining')) return 'Private Dining';

    for (const prefix of ['Restaurant', 'Terrace']) {
        const lowerPrefix = prefix.toLowerCase();
        if (lowerTitle === `${lowerPrefix} ${lowerPrefix}`) return prefix;
        if (lowerTitle.startsWith(`${lowerPrefix} `)) return compactText(title.slice(prefix.length));
    }

    return title;
};

const extractSectionRanges = (text, startLabel, endLabels = []) => {
    const lower = text.toLowerCase();
    const start = lower.indexOf(startLabel.toLowerCase());
    if (start < 0) return [];

    let end = text.length;
    for (const label of endLabels) {
        const idx = lower.indexOf(label.toLowerCase(), start + startLabel.length);
        if (idx >= 0 && idx < end) end = idx;
    }

    return unique((text.slice(start + startLabel.length, end).match(MONTH_RANGE_REGEX) || []).map(compactText));
};

const extractVenueWiseSeasonality = (text) => {
    if (!/\bseasonality\b/i.test(text)) return null;

    const highSeason = extractSectionRanges(text, 'High Season', ['Shoulder Season', 'Low Season', 'Others also viewed', 'Facilities', 'Overview']);
    const shoulderSeason = extractSectionRanges(text, 'Shoulder Season', ['Low Season', 'Others also viewed', 'Facilities', 'Overview']);
    const lowSeason = extractSectionRanges(text, 'Low Season', ['Others also viewed', 'Facilities', 'Overview', 'Event Type']);

    if (!highSeason.length && !shoulderSeason.length && !lowSeason.length) return null;
    return { highSeason, shoulderSeason, lowSeason };
};

const extractVenueWiseFnb = (text, current = {}) => {
    const lower = text.toLowerCase();
    const sections = [];
    let searchFrom = 0;

    while (true) {
        const start = lower.indexOf('food & beverage', searchFrom);
        if (start < 0) break;

        let end = text.length;
        for (const label of ['location', 'getting here', 'facilities', 'overview', 'seasonality']) {
            const idx = lower.indexOf(label, start + 15);
            if (idx >= 0 && idx < end) end = idx;
        }

        const section = compactText(text.slice(start + 'food & beverage'.length, end));
        const score = [
            'In-house Catering or Restaurants/Cafes',
            'In-House Beverage Service',
            'Special Menus',
            'Venue Provides Alcohol',
            'Cuisine type',
            'Food type'
        ].reduce((total, label) => total + (section.toLowerCase().includes(label.toLowerCase()) ? 1 : 0), 0);

        sections.push({ section, score });
        searchFrom = start + 15;
    }

    const section = sections.sort((a, b) => b.score - a.score)[0]?.section || '';
    if (!section) return current;

    const options = new Set(asArray(current.options).map(compactText).filter(Boolean));
    [
        'In-house Catering or Restaurants/Cafes',
        'In-House Beverage Service',
        'Special Menus',
        'Venue Provides Alcohol'
    ].forEach((label) => {
        if (section.toLowerCase().includes(label.toLowerCase())) options.add(label);
    });

    const cuisineType = compactText(current.cuisineType || section.match(/\bCuisine type\s+(.+?)(?:\bFood type\b|\bIn-House\b|\bIn-house\b|\bVenue Provides\b|\bShow All\b|$)/i)?.[1] || '');
    const foodPreference = compactText(current.foodPreference || section.match(/\bFood type\s+(.+?)(?:\bIn-House\b|\bIn-house\b|\bVenue Provides\b|\bShow All\b|$)/i)?.[1] || '');

    return {
        ...current,
        options: Array.from(options),
        cuisineType,
        foodPreference
    };
};

const extractGuestRooms = (text, current = {}) => {
    const fallbackRooms = numberOrZero(text.match(/\bTotal Guest Rooms\s+(\d{1,5})\b/i)?.[1]);
    return {
        ...current,
        totalRooms: numberOrZero(current.totalRooms) || fallbackRooms,
        checkInTime: compactText(current.checkInTime || ''),
        roomTypes: asArray(current.roomTypes)
    };
};

const firstFacilityOptionInText = (text = '') => {
    const normalized = matchKey(text);
    return FACILITY_OPTIONS
        .map(option => ({ option, index: normalized.indexOf(matchKey(option)) }))
        .filter(item => item.index >= 0)
        .sort((a, b) => a.index - b.index)[0] || null;
};

const facilitySectionsFromText = (text = '') => {
    const compact = compactText(text);
    if (!compact) return [];

    const labels = [];
    const labelRegex = /\b(Most popular facilities|Popular facilities|Facilities)\b/gi;
    let match;
    while ((match = labelRegex.exec(compact)) !== null) {
        labels.push({
            label: match[1],
            index: match.index,
            afterIndex: match.index + match[0].length
        });
    }

    const stopRegex = /\b(?:Overview|Event Type|Venue Type|Venue View|Venue Style|Seasonality|Others also viewed|Venue Location|Guest Rooms|Room features and guest services|Food\s*&\s*Beverage|Production|Contact|Capacities)\b/i;

    return labels
        .map((label, index) => {
            const nextLabelIndex = labels[index + 1]?.index || compact.length;
            const rest = compact.slice(label.afterIndex, nextLabelIndex);
            const firstOption = firstFacilityOptionInText(rest.slice(0, 160));
            if (!firstOption) return null;

            const stop = stopRegex.exec(rest);
            const end = stop ? stop.index : rest.length;
            return {
                label: label.label,
                section: rest.slice(0, end)
            };
        })
        .filter(Boolean);
};

const facilitiesFromSection = (section = '') => {
    if (!section) return [];
    return FACILITY_OPTIONS
        .map(option => {
            const key = matchKey(option);
            const index = matchKey(section).indexOf(key);
            return { option, index };
        })
        .filter(item => item.index >= 0)
        .sort((a, b) => a.index - b.index)
        .map(item => item.option);
};

const extractFacilitiesFromText = (text = '') => {
    const sections = facilitySectionsFromText(text);
    const popularSection = sections.find(item => /popular/i.test(item.label))?.section || '';
    const facilitiesSection = sections.find(item => /^Facilities$/i.test(item.label))?.section || '';
    const popularAmenities = facilitiesFromSection(popularSection).slice(0, 8);
    const amenities = facilitiesFromSection(facilitiesSection)
        .filter(item => !popularAmenities.includes(item));

    return { popularAmenities, amenities };
};

const defaultMapLink = (propertyName, address = {}) => {
    const query = compactText([
        propertyName,
        address.street,
        address.city,
        address.country
    ].filter(Boolean).join(' '));
    return query ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}` : '';
};

const sanitizeContacts = (contacts) => asArray(contacts)
    .map((contact) => ({
        title: compactText(contact?.title || ''),
        name: compactText(contact?.name || ''),
        designation: compactText(contact?.designation || ''),
        email: compactText(contact?.email || ''),
        phone: compactText(contact?.phone || '')
    }))
    .filter((contact) => {
        if (!contact.name && !contact.designation && !contact.email && !contact.phone) return false;
        if (!contact.name && !contact.email && /61558359572603|^615583595726$/.test(contact.phone.replace(/[^\d]/g, ''))) return false;
        return true;
    });

const venuePageMatchScore = (venue, detailPage, sourceUrl) => {
    const title = compactText(venue?.title || '');
    if (!title || !detailPage?.url) return 0;

    const titleKey = matchKey(title);
    const tokens = matchTokens(title);
    if (!tokens.length) return 0;

    const pageIdentity = matchKey([
        detailPage.sourceLinkText,
        detailPage.title,
        asArray(detailPage.headings).slice(0, 8).join(' '),
        humanizeUrl(detailPage.url),
        detailPage.url
    ].filter(Boolean).join(' '));
    const pageText = matchKey([
        detailPage.description,
        compactText(detailPage.pageText || '').slice(0, 4000),
        compactText(detailPage.rawText || '').slice(0, 4000)
    ].filter(Boolean).join(' '));
    const haystack = `${pageIdentity} ${pageText}`;
    const overlap = tokens.filter((token) => haystack.includes(token)).length / tokens.length;

    let score = 0;
    if (pageIdentity.includes(titleKey)) score += 90;
    if (matchKey(detailPage.sourceLinkText || '').includes(titleKey)) score += 70;
    if (matchKey(humanizeUrl(detailPage.url)).includes(titleKey)) score += 70;
    score += Math.round(overlap * 70);
    if (isVenueDetailLink(detailPage.url, sourceUrl)) score += 25;
    if (asArray(detailPage.images).length) score += 10;
    if (/\b(at|in)\b/i.test(detailPage.headings?.[0] || '') && pageIdentity.includes(titleKey)) score += 20;

    return score;
};

const findVenueDetailPage = (venue, detailPages, sourceUrl, usedPages) => {
    const candidates = asArray(detailPages)
        .filter((page) => !usedPages.has(urlCompareKey(page.url)))
        .map((page) => ({
            page,
            score: venuePageMatchScore(venue, page, sourceUrl)
        }))
        .filter((candidate) => candidate.score >= 65)
        .sort((a, b) => b.score - a.score);

    return candidates[0]?.page || null;
};

const mediaFileName = (url = '') => {
    try {
        return new URL(url).pathname.split('/').filter(Boolean).pop()?.toLowerCase() || '';
    } catch {
        return '';
    }
};

const venueSpecificImages = (detailPage) => {
    const imageItems = asArray(detailPage?.images);
    const urls = uniqueByMediaUrl(imageItems
        .map((image) => typeof image === 'string' ? image : image?.url)
        .map((url) => validHttpUrl(url))
        .filter((url) => url && !isLowValueImage(url)));

    if (isVenueWiseUrl(detailPage?.url)) {
        const venueGalleryUrls = urls.filter((url) => /\/upload\/venue\/gallery\//i.test(url));
        const fullGalleryUrls = venueGalleryUrls.filter((url) => !/\/thumbnails?\//i.test(url));
        return uniqueByMediaUrl(fullGalleryUrls.length ? fullGalleryUrls : venueGalleryUrls);
    }

    const fullImages = urls.filter((url) => !/\/thumbnails?\//i.test(url));
    const fullFileNames = new Set(fullImages.map(mediaFileName).filter(Boolean));
    const thumbnails = urls.filter((url) => /\/thumbnails?\//i.test(url) && !fullFileNames.has(mediaFileName(url)));

    return uniqueByMediaUrl([...fullImages, ...thumbnails])
        .slice(0, MAX_VENUE_IMAGES_PER_VENUE);
};

const valuesFromDetailLinks = (detailPage, pathPart, options = null, aliases = {}) => {
    const matchedLinks = asArray(detailPage?.links)
        .filter((link) => String(link?.url || '').toLowerCase().includes(pathPart));
    const linksToRead = matchedLinks.some((link) => link.source === 'anchor' && compactText(link.text || ''))
        ? matchedLinks.filter((link) => link.source === 'anchor')
        : matchedLinks;
    const values = linksToRead
        .map((link) => compactText(link?.text || ''))
        .filter((text) => text && !/^show\b/i.test(text) && !/^\d+$/.test(text));

    if (!options) return unique(values);
    return unique(values
        .map((value) => canonicalOption(value, options, aliases))
        .filter(Boolean));
};

const valuesFromJsonLdAdditionalProperty = (detailPage, name) => {
    const values = [];
    const visit = (item) => {
        if (!item) return;
        if (Array.isArray(item)) {
            item.forEach(visit);
            return;
        }
        if (typeof item !== 'object') return;
        if (matchKey(item.name) === matchKey(name) && item.value) values.push(compactText(item.value));
        Object.values(item).forEach(visit);
    };
    asArray(detailPage?.jsonLd).forEach(visit);
    return unique(values);
};

const venueTitleFromDetailPage = (detailPage, type = '') => {
    const heading = asArray(detailPage?.headings)
        .map(compactText)
        .find(Boolean);
    if (heading) {
        const beforeAt = compactText(heading.replace(/\s+at\s+.+$/i, ''));
        if (beforeAt && !/^capacities$/i.test(beforeAt)) return canonicalVenueTitle(beforeAt, type);
    }

    const titleHead = compactText(String(detailPage?.title || '').split('|')[0]);
    if (titleHead && !/event room bookings?|event venue|venuewise/i.test(titleHead)) {
        return canonicalVenueTitle(titleHead, type);
    }

    const linkText = compactText(detailPage?.sourceLinkText || '')
        .replace(/\b(view details|learn more|book now|explore|venue size:.+)$/i, '')
        .trim();
    if (linkText) return canonicalVenueTitle(linkText, type);

    return canonicalVenueTitle(humanizeUrl(detailPage?.url || ''), type);
};

const venueDetailsFromDetailPage = (detailPage) => {
    const eventTypesFromLinks = valuesFromDetailLinks(detailPage, '/event-types/');
    const eventTypes = eventTypesFromLinks.length
        ? eventTypesFromLinks
        : valuesFromJsonLdAdditionalProperty(detailPage, 'Event Type');
    const rawType = valuesFromDetailLinks(detailPage, '/venue-types/')[0] || valuesFromJsonLdAdditionalProperty(detailPage, 'Venue Type')[0] || '';
    const type = canonicalVenueType(rawType);
    const view = valuesFromDetailLinks(detailPage, '/view-types/', VENUE_VIEW_OPTIONS, VIEW_ALIASES);
    const style = valuesFromDetailLinks(detailPage, '/style-types/', VENUE_STYLE_OPTIONS, STYLE_ALIASES);

    return {
        title: venueTitleFromDetailPage(detailPage, type || rawType),
        type,
        eventTypes,
        view,
        style,
        images: venueSpecificImages(detailPage)
    };
};

const removeImagesSharedAcrossVenues = (venues) => {
    const counts = new Map();
    venues.flatMap((venue) => asArray(venue.images)).forEach((url) => {
        const key = canonicalMediaKey(url);
        counts.set(key, (counts.get(key) || 0) + 1);
    });

    return venues.map((venue) => ({
        ...venue,
        images: asArray(venue.images).filter((url) => counts.get(canonicalMediaKey(url)) === 1)
    }));
};

const enrichVenuesWithVenueDetailImages = (venues, page, sourceUrl) => {
    const detailPages = asArray(page?.venueDetailPages);
    if (!detailPages.length) return venues;

    const usedPages = new Set();
    const enriched = venues.map((venue) => {
        const matchedPage = findVenueDetailPage(venue, detailPages, sourceUrl, usedPages);
        if (!matchedPage) return venue;

        const detailValues = venueDetailsFromDetailPage(matchedPage);

        usedPages.add(urlCompareKey(matchedPage.url));
        return {
            ...venue,
            title: detailValues.title || venue.title,
            type: detailValues.type || venue.type,
            eventTypes: detailValues.eventTypes.length ? detailValues.eventTypes : [],
            view: detailValues.view.length ? detailValues.view : normalizeVenueViewList(venue.view),
            style: detailValues.style.length ? detailValues.style : normalizeVenueStyleList(venue.style),
            images: detailValues.images,
            sourceType: venue.sourceType || 'AI scan',
            fieldSources: {
                ...venue.fieldSources,
                title: detailValues.title ? 'website' : venue.fieldSources?.title,
                type: detailValues.type ? 'website' : venue.fieldSources?.type,
                eventTypes: detailValues.eventTypes.length ? 'website' : venue.fieldSources?.eventTypes,
                view: detailValues.view.length ? 'website' : venue.fieldSources?.view,
                style: detailValues.style.length ? 'website' : venue.fieldSources?.style,
                images: 'website'
            },
            validation: {
                ...venue.validation,
                venueDetailSourceUrl: matchedPage.url,
                imageSourceUrl: matchedPage.url
            }
        };
    });

    return enriched;
};

const normalizeProperty = (raw, sourceUrl, page = {}) => {
    const property = raw?.property || raw || {};
    const pageText = compactPageText(page);

    const imageCandidates = [
        ...asArray(property.images),
        ...asArray(page.images)
    ];
    const seenImageUrls = new Set();
    const normalizedImages = imageCandidates
        .map((image) => typeof image === 'string'
            ? { url: image, title: '', alt: '', description: '', context: '', eventType: 'regular' }
            : {
                url: compactText(image?.url || image?.file || ''),
                title: compactText(image?.title || image?.alt || ''),
                alt: compactText(image?.alt || image?.title || ''),
                description: compactText(image?.description || ''),
                context: compactText(image?.context || ''),
                eventType: image?.eventType === 'wedding' ? 'wedding' : 'regular'
            })
        .filter((image) => {
            const normalizedUrl = validHttpUrl(image.url);
            if (!normalizedUrl || isLowValueImage(normalizedUrl)) return false;
            image.url = normalizedUrl;
            if (seenImageUrls.has(image.url)) return false;
            seenImageUrls.add(image.url);
            return true;
        });
    const images = normalizedImages
        .map((image) => ({
            url: image.url,
            title: image.title,
            description: image.description,
            eventType: image.eventType
        }))
        .slice(0, 12);

    const normalizedVenues = asArray(property.venues).map((venue) => {
        const type = canonicalVenueType(venue?.type, venue?.title);
        const title = canonicalVenueTitle(venue?.title, type);
        return {
            title,
            type,
            eventTypes: asArray(venue?.eventTypes).map(compactText).filter(Boolean),
            eventSubTypes: asArray(venue?.eventSubTypes).map(compactText).filter(Boolean),
            view: normalizeVenueViewList(venue?.view),
            style: normalizeVenueStyleList(venue?.style),
            environment: compactText(venue?.environment || 'Unknown') || 'Unknown',
            capacity: numberOrZero(venue?.capacity),
            dimensions: compactText(venue?.dimensions || ''),
            areaSqm: numberOrZero(venue?.areaSqm),
            layouts: asArray(venue?.layouts)
                .map((layout) => ({
                    type: canonicalLayoutType(layout?.type || ''),
                    capacity: numberOrZero(layout?.capacity)
                }))
                .filter((layout) => layout.type || layout.capacity),
            pricing: venue?.pricing && typeof venue.pricing === 'object' ? venue.pricing : {},
            images: asArray(venue?.images).map((image) => typeof image === 'string' ? image : image?.url).filter((url) => url && !isLowValueImage(url)),
            video: typeof venue?.video === 'string' ? venue.video : compactText(venue?.video?.url || ''),
            virtualTour: typeof venue?.virtualTour === 'string' ? venue.virtualTour : compactText(venue?.virtualTour?.url || ''),
            floorPlans: asArray(venue?.floorPlans).map((plan) => typeof plan === 'string' ? plan : plan?.url).filter(Boolean),
            sourceType: compactText(venue?.sourceType || 'AI scan'),
            fieldSources: venue?.fieldSources && typeof venue.fieldSources === 'object' ? venue.fieldSources : {},
            confidenceScore: numberOrZero(venue?.confidenceScore),
            validation: venue?.validation && typeof venue.validation === 'object' ? venue.validation : {}
        };
    }).filter((venue) => venue.title || venue.type || venue.capacity);
    const venues = enrichVenuesWithVenueDetailImages(normalizedVenues, page, sourceUrl);

    const address = {
        title: compactText(property.address?.title || property.propertyName || ''),
        street: compactText(property.address?.street || ''),
        city: compactText(property.address?.city || ''),
        state: compactText(property.address?.state || ''),
        zipCode: compactText(property.address?.zipCode || ''),
        country: compactText(property.address?.country || '')
    };

    const fnb = extractVenueWiseFnb(pageText, {
        options: asArray(property.fnb?.options).map(compactText).filter(Boolean),
        cuisineType: compactText(property.fnb?.cuisineType || ''),
        foodPreference: compactText(property.fnb?.foodPreference || ''),
        requirements: compactText(property.fnb?.requirements || ''),
        menus: asArray(property.fnb?.menus),
        foodPhotos: asArray(property.fnb?.foodPhotos).map(compactText).filter(Boolean)
    });
    const propertyType = inferPropertyTypeFromText(pageText, property.propertyType);
    const explicitFoodPhotos = unique(asArray(fnb.foodPhotos)
        .map((url) => validHttpUrl(url))
        .filter((url) => url && !isLowValueImage(url)));
    const contextualFoodPhotos = unique(normalizedImages
        .filter(isFoodImageCandidate)
        .map((image) => image.url)
        .filter(Boolean));
    const hasFoodContext = propertyType === 'restaurant' ||
        fnb.options.length ||
        fnb.cuisineType ||
        fnb.foodPreference ||
        /\b(food\s*&\s*beverage|restaurant|cuisine|menu|dining)\b/i.test(pageText);
    const fnbWithPhotos = {
        ...fnb,
        foodPhotos: explicitFoodPhotos.length
            ? explicitFoodPhotos.slice(0, 8)
            : (contextualFoodPhotos.length
                ? contextualFoodPhotos.slice(0, 8)
                : (propertyType === 'restaurant' && hasFoodContext ? images.slice(0, 8).map((image) => image.url) : []))
    };

    const guestRooms = extractGuestRooms(pageText, property.guestRooms || {});
    const aiSeasonality = {
        highSeason: asArray(property.seasonality?.highSeason).map(compactText).filter(Boolean),
        shoulderSeason: asArray(property.seasonality?.shoulderSeason).map(compactText).filter(Boolean),
        lowSeason: asArray(property.seasonality?.lowSeason).map(compactText).filter(Boolean)
    };
    const venueWiseSeasonality = extractVenueWiseSeasonality(pageText);
    const seasonality = {
        highSeason: aiSeasonality.highSeason.length ? aiSeasonality.highSeason : (venueWiseSeasonality?.highSeason || []),
        shoulderSeason: aiSeasonality.shoulderSeason.length ? aiSeasonality.shoulderSeason : (venueWiseSeasonality?.shoulderSeason || []),
        lowSeason: aiSeasonality.lowSeason.length ? aiSeasonality.lowSeason : (venueWiseSeasonality?.lowSeason || [])
    };
    const pageFacilities = extractFacilitiesFromText(pageText);
    const popularAmenities = unique([
        ...normalizeFacilitiesList(property.popularAmenities),
        ...pageFacilities.popularAmenities
    ]).slice(0, 8);
    const amenities = unique([
        ...normalizeFacilitiesList(property.amenities),
        ...pageFacilities.amenities
    ]).filter(item => !popularAmenities.includes(item));

    const rawMapLink = compactText(property.location?.mapLink || '');
    const mapLink = rawMapLink && rawMapLink !== sourceUrl && /maps|google|goo\.gl/i.test(rawMapLink)
        ? rawMapLink
        : defaultMapLink(property.propertyName, address);

    return {
        propertyType,
        propertyName: compactText(property.propertyName || ''),
        includeAccommodation: Boolean(property.includeAccommodation || guestRooms.totalRooms),
        chainName: compactText(property.chainName || ''),
        brand: compactText(property.brand || ''),
        builtYear: compactText(property.builtYear || ''),
        renovatedYear: compactText(property.renovatedYear || ''),
        measurementSystem: property.measurementSystem === 'Imperial (ft)' ? 'Imperial (ft)' : 'Metric (m)',
        socialLinks: asArray(property.socialLinks).map(compactText).filter((link) => link && !isVenueWiseSocialLink(link)),
        overview: compactText(property.overview || ''),
        heroImage: isLowValueImage(property.heroImage) ? (images[0]?.url || '') : compactText(property.heroImage || images[0]?.url || ''),
        images,
        floorPlans: asArray(property.floorPlans).map((plan) => ({
            url: compactText(plan?.url || plan),
            title: compactText(plan?.title || ''),
            sourceType: compactText(plan?.sourceType || 'website')
        })).filter((plan) => plan.url),
        video: normalizeMedia(property.video),
        virtualTour: normalizeMedia(property.virtualTour),
        address,
        location: {
            mapLink,
            coordinates: property.location?.coordinates || {}
        },
        fnb: fnbWithPhotos,
        production: {
            audioVisual: asArray(property.production?.audioVisual).map(compactText).filter(Boolean),
            lighting: asArray(property.production?.lighting).map(compactText).filter(Boolean),
            staging: asArray(property.production?.staging).map(compactText).filter(Boolean),
            furniture: asArray(property.production?.furniture).map(compactText).filter(Boolean),
            decor: asArray(property.production?.decor).map(compactText).filter(Boolean),
            logistics: asArray(property.production?.logistics).map(compactText).filter(Boolean),
            duration: asArray(property.production?.duration).map(compactText).filter(Boolean),
            safety: asArray(property.production?.safety).map(compactText).filter(Boolean),
            extraRequirements: property.production?.extraRequirements || {}
        },
        venues,
        amenities,
        popularAmenities,
        extraAmenities: compactText(property.extraAmenities || ''),
        guestRooms,
        seasonality,
        hostRules: {
            venueDescription: compactText(property.hostRules?.venueDescription || ''),
            checkInOutTimes: compactText(property.hostRules?.checkInOutTimes || ''),
            beveragePolicy: compactText(property.hostRules?.beveragePolicy || ''),
            cancellationPolicy: compactText(property.hostRules?.cancellationPolicy || ''),
            healthSafetyGuidelines: compactText(property.hostRules?.healthSafetyGuidelines || ''),
            additionalInfo: compactText(property.hostRules?.additionalInfo || '')
        },
        contactInfo: sanitizeContacts(property.contactInfo)
    };
};

const scanPropertyDraftWithAi = async ({ url }) => {
    const normalizedUrl = validHttpUrl(url);
    if (!normalizedUrl) {
        throw new Error('A valid http/https URL is required');
    }

    const html = await fetchHtml(normalizedUrl);
    const page = extractReadablePage(html, normalizedUrl);

    if (!page.pageText && !page.title && !page.description) {
        throw new Error('No readable property content found on this URL');
    }

    const venueDetailScan = await fetchVenueDetailPages(page, normalizedUrl);
    const enrichedPage = {
        ...page,
        venueDetailLinks: venueDetailScan.links,
        venueDetailPages: venueDetailScan.pages
    };

    const extraction = await extractWithAi(pageForAiExtraction(page, venueDetailScan.pages));
    const property = normalizeProperty(extraction, normalizedUrl, enrichedPage);

    if (!property.propertyName) {
        property.propertyName = page.title || new URL(normalizedUrl).hostname.replace(/^www\./, '');
    }

    return {
        property,
        scanMeta: {
            sourceUrl: normalizedUrl,
            title: page.title,
            imageCount: page.images.length,
            linkCount: page.links.length,
            venueDetailLinkCount: venueDetailScan.links.length,
            venueDetailPageCount: venueDetailScan.pages.length,
            venueDetailImageCount: uniqueByMediaUrl(venueDetailScan.pages.flatMap((detailPage) =>
                isVenueWiseUrl(detailPage.url)
                    ? venueSpecificImages(detailPage)
                    : asArray(detailPage.images).map((image) => image.url)
            )).length,
            confidence: numberOrZero(extraction.confidence),
            missing: asArray(extraction.missing).map(compactText).filter(Boolean),
            warnings: venueDetailScan.warnings
        }
    };
};

module.exports = { scanPropertyDraftWithAi };
