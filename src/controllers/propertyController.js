const Property = require('../models/Property');
const { scanWebsiteAndCreateProperty } = require('../services/websiteScannerService');
const { scanPropertyDraftWithAi } = require('../services/aiPropertyDraftScanService');
const scanQueue = require('../services/scanQueueService');

// Helper to clean malformed string data if it looks like JS object output
const cleanVenuesData = (data) => {
    if (typeof data !== 'string') return data;

    try {
        // Try standard parse first
        return JSON.parse(data);
    } catch (e) {
        try {
            // If it looks like the weird JS format "[ \n' + ... ]"
            if (data.includes("' +") || data.includes("\\n")) {
                let cleaned = data
                    .replace(/\\n/g, '') // Remove literal \n
                    .replace(/' \+ \n?\s*'/g, '') // Remove ' + ' or ' + \n '
                    .replace(/' \+/g, '') // Remove trailing ' +
                    .replace(/\+ '/g, '') // Remove leading + '
                    .replace(/'/g, '"') // Replace single quotes with double
                    .trim();

                // If it starts and ends with double quotes but is not a valid JSON yet
                if (cleaned.startsWith('"') && cleaned.endsWith('"')) {
                    cleaned = cleaned.substring(1, cleaned.length - 1);
                }

                // Try to parse the cleaned version
                return JSON.parse(cleaned);
            }
        } catch (err) {
            console.error('Cleaning failed:', err.message);
        }
    }
    return data;
};

const positiveNumberOrUndefined = (value) => {
    if (value === '' || value === null || value === undefined) return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

const normalizeStringList = (value) => {
    const values = Array.isArray(value)
        ? value
        : String(value || '').split(/[,;|]/);

    const seen = new Set();
    return values
        .map(item => String(item || '').trim())
        .filter(item => {
            const key = item.toLowerCase();
            if (!key || seen.has(key)) return false;
            seen.add(key);
            return true;
        });
};

const isPrivateImageHost = (hostname) => {
    const host = String(hostname || '').toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.local')) return true;
    if (host === '::1' || host === '[::1]') return true;
    if (/^127\./.test(host) || /^10\./.test(host) || /^169\.254\./.test(host) || /^192\.168\./.test(host)) return true;
    const private172 = host.match(/^172\.(\d{1,2})\./);
    return Boolean(private172 && Number(private172[1]) >= 16 && Number(private172[1]) <= 31);
};

const proxyImage = async (req, res) => {
    try {
        const rawUrl = String(req.query.url || '').trim();
        const parsed = new URL(rawUrl);

        if (!['http:', 'https:'].includes(parsed.protocol) || isPrivateImageHost(parsed.hostname)) {
            return res.status(400).json({ success: false, message: 'Invalid image URL' });
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 20000);

        const response = await fetch(parsed.toString(), {
            signal: controller.signal,
            headers: {
                Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36'
            }
        }).finally(() => clearTimeout(timer));

        if (!response.ok) {
            return res.status(response.status).json({ success: false, message: 'Could not load image' });
        }

        const contentType = response.headers.get('content-type') || '';
        if (!contentType.toLowerCase().startsWith('image/')) {
            return res.status(415).json({ success: false, message: 'URL is not an image' });
        }

        const buffer = Buffer.from(await response.arrayBuffer());
        res.set({
            'Content-Type': contentType,
            'Cache-Control': 'public, max-age=86400',
            'Content-Length': buffer.length
        });
        return res.send(buffer);
    } catch (error) {
        return res.status(400).json({ success: false, message: 'Could not proxy image' });
    }
};

exports.proxyImage = proxyImage;

const normalizeVenueData = (venue) => {
    let v = cleanVenuesData(venue);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v;

    v = { ...v };
    v.title = String(v.title || '').trim();
    v.type = String(v.type || '').trim();
    v.view = normalizeStringList(v.view);
    v.style = normalizeStringList(v.style);
    v.environment = String(v.environment || 'Unknown').trim() || 'Unknown';
    v.dimensions = String(v.dimensions || '').trim();
    v.sourceType = String(v.sourceType || '').trim();
    v.fieldSources = v.fieldSources && typeof v.fieldSources === 'object' ? v.fieldSources : {};
    v.validation = v.validation && typeof v.validation === 'object' ? v.validation : {};

    v.layouts = Array.isArray(v.layouts)
        ? v.layouts
            .map(layout => ({
                ...layout,
                type: String(layout?.type || '').trim(),
                capacity: positiveNumberOrUndefined(layout?.capacity)
            }))
            .filter(layout => layout.type && layout.capacity)
        : [];

    const maxLayoutCapacity = v.layouts.reduce((max, layout) => Math.max(max, Number(layout.capacity) || 0), 0);
    const capacity = positiveNumberOrUndefined(v.capacity) || (maxLayoutCapacity || undefined);
    const areaSqm = positiveNumberOrUndefined(v.areaSqm);
    const confidenceScore = positiveNumberOrUndefined(v.confidenceScore);

    if (capacity) v.capacity = capacity; else delete v.capacity;
    if (areaSqm) v.areaSqm = areaSqm; else delete v.areaSqm;
    if (confidenceScore) v.confidenceScore = confidenceScore; else delete v.confidenceScore;

    return v;
};

const normalizeVenuesData = (venues) => {
    const cleaned = cleanVenuesData(venues);
    return Array.isArray(cleaned) ? cleaned.map(normalizeVenueData).filter(Boolean) : cleaned;
};

// @desc    Add new property
// @route   POST /api/properties
// @access  Private (Assume Venue Partner is logged in)
exports.addProperty = async (req, res) => {
    try {
        const propertyData = JSON.parse(req.body.data);
        console.log('VENUES DATA TYPE:', typeof propertyData.venues);
        console.log('VENUES DATA:', propertyData.venues);

        // Handle images from S3 upload and AI-scanned external URLs
        if (req.files) {
            if (req.files.heroImage) {
                propertyData.heroImage = req.files.heroImage[0].location;
            } else if (propertyData.heroImageUrl || propertyData.heroImagePreview) {
                propertyData.heroImage = propertyData.heroImageUrl || propertyData.heroImagePreview;
            }

            const existingRegularImages = propertyData.regularImagesMetadata?.filter(m => m.url).map(m => ({
                url: m.url,
                title: m.title || '',
                description: m.description || '',
                eventType: 'regular'
            })) || [];

            const newRegularMetadata = propertyData.regularImagesMetadata?.filter(m => !m.url) || [];
            const newRegularImages = (req.files.regularImages || []).map((file, index) => {
                const metadata = newRegularMetadata[index] || {};
                return {
                    url: file.location,
                    title: metadata.title || '',
                    description: metadata.description || '',
                    eventType: 'regular'
                };
            });

            const existingWeddingImages = propertyData.weddingImagesMetadata?.filter(m => m.url).map(m => ({
                url: m.url,
                title: m.title || '',
                description: m.description || '',
                eventType: 'wedding'
            })) || [];

            const newWeddingMetadata = propertyData.weddingImagesMetadata?.filter(m => !m.url) || [];
            const newWeddingImages = (req.files.weddingImages || []).map((file, index) => {
                const metadata = newWeddingMetadata[index] || {};
                return {
                    url: file.location,
                    title: metadata.title || '',
                    description: metadata.description || '',
                    eventType: 'wedding'
                };
            });

            propertyData.images = [
                ...existingRegularImages,
                ...newRegularImages,
                ...existingWeddingImages,
                ...newWeddingImages
            ];

            // Handle other file types similarly (menus, foodPhotos, etc.)
            const existingMenus = propertyData.menusMetadata?.filter(m => m.url).map(m => ({
                url: m.url,
                title: m.title || '',
                sourceType: m.sourceType || ''
            })) || [];

            const newMenuMetadata = propertyData.menusMetadata?.filter(m => !m.url) || [];
            const newMenus = (req.files.menus || []).map((file, index) => {
                const metadata = newMenuMetadata[index] || {};
                return {
                    url: file.location,
                    title: metadata.title || '',
                    sourceType: metadata.sourceType || ''
                };
            });

            const existingFoodPhotos = propertyData.foodPhotosMetadata?.filter(m => typeof m === 'string') || [];
            const newFoodPhotos = (req.files.foodPhotos || []).map(file => file.location);

            propertyData.fnb = {
                options: propertyData.fnbOptions || [],
                cuisineType: propertyData.cuisineType || '',
                foodPreference: propertyData.foodPreference || '',
                requirements: propertyData.fnbRequirements || '',
                menus: [...existingMenus, ...newMenus],
                foodPhotos: [...existingFoodPhotos, ...newFoodPhotos]
            };

            if (req.files.video) {
                const metadata = propertyData.videoMetadata || {};
                propertyData.video = {
                    url: req.files.video[0].location,
                    title: metadata.title || '',
                    description: metadata.description || ''
                };
            } else if (propertyData.videoUrl) {
                propertyData.video = {
                    url: propertyData.videoUrl,
                    title: propertyData.videoTitle || '',
                    description: propertyData.videoDescription || ''
                };
            }

            if (req.files.virtualTour) {
                const metadata = propertyData.virtualTourMetadata || {};
                propertyData.virtualTour = {
                    url: req.files.virtualTour[0].location,
                    title: metadata.title || '',
                    description: metadata.description || ''
                };
            } else if (propertyData.virtualTourUrl) {
                // If they provided a link instead of a file
                propertyData.virtualTour = {
                    url: propertyData.virtualTourUrl,
                    title: propertyData.virtualTourTitle || '',
                    description: propertyData.virtualTourDescription || ''
                };
            }

            // Handle floor plans
            const existingFloorPlans = propertyData.floorPlansMetadata?.filter(m => m.url).map(m => ({
                url: m.url,
                title: m.title || '',
                sourceType: m.sourceType || ''
            })) || [];

            const newFloorPlanMetadata = propertyData.floorPlansMetadata?.filter(m => !m.url) || [];
            const newFloorPlans = (req.files.floorPlans || []).map((file, index) => {
                const metadata = newFloorPlanMetadata[index] || {};
                return {
                    url: file.location,
                    title: metadata.title || '',
                    sourceType: metadata.sourceType || ''
                };
            });

            propertyData.floorPlans = [...existingFloorPlans, ...newFloorPlans];

            // Handle venue files
            if (propertyData.venues) {
                propertyData.venues = cleanVenuesData(propertyData.venues);

                if (Array.isArray(propertyData.venues)) {
                    let imageIdx = 0;
                    let floorPlanIdx = 0;

                    propertyData.venues = propertyData.venues.map((venue, idx) => {
                        let v = normalizeVenueData(venue);

                        if (v && typeof v === 'object') {
                            v = { ...v };

                            if (v.images && Array.isArray(v.images)) {
                                v.images = v.images.map(img => {
                                    if (img && img.isNew && req.files.venueImages && req.files.venueImages[imageIdx]) {
                                        return req.files.venueImages[imageIdx++].location;
                                    }
                                    return typeof img === 'string' ? img : (img?.url || null);
                                }).filter(url => url);
                            }

                            if (v.floorPlans && Array.isArray(v.floorPlans)) {
                                v.floorPlans = v.floorPlans.map(plan => {
                                    if (plan && plan.isNew && req.files.venueFloorPlans && req.files.venueFloorPlans[floorPlanIdx]) {
                                        return req.files.venueFloorPlans[floorPlanIdx++].location;
                                    }
                                    return typeof plan === 'string' ? plan : (plan?.url || null);
                                }).filter(url => url);
                            }
                        }

                        return normalizeVenueData(v);
                    });
                }
            }
        }

        if (propertyData.venues) {
            propertyData.venues = normalizeVenuesData(propertyData.venues);
        }

        // Cleanup metadata from data object
        delete propertyData.regularImagesMetadata;
        delete propertyData.weddingImagesMetadata;
        delete propertyData.floorPlansMetadata;
        delete propertyData.menusMetadata;
        delete propertyData.foodPhotosMetadata;
        delete propertyData.videoMetadata;
        delete propertyData.virtualTourMetadata;
        delete propertyData.heroImageUrl;
        delete propertyData.heroImagePreview;

        // Map flattened address fields to schema structure
        if (propertyData.addressTitle || propertyData.streetAddress || propertyData.city) {
            propertyData.address = {
                title: propertyData.addressTitle,
                street: propertyData.streetAddress,
                city: propertyData.city,
                state: propertyData.state,
                zipCode: propertyData.zipCode,
                country: propertyData.country
            };
        }

        if (propertyData.mapLink) {
            propertyData.location = {
                mapLink: propertyData.mapLink
            };
        }

        // Add partner ID from auth middleware
        propertyData.partner = req.user._id;

        const property = await Property.create(propertyData);

        res.status(201).json({
            success: true,
            data: property
        });
    } catch (error) {
        console.error(error);
        res.status(400).json({
            success: false,
            message: error.message
        });
    }
};

// @desc    Update property
// @route   PUT /api/properties/:id
// @access  Private
exports.updateProperty = async (req, res) => {
    try {
        const propertyData = JSON.parse(req.body.data);
        const propertyId = req.params.id;

        // Handle images from S3 upload
        if (req.files) {
            if (req.files.heroImage) {
                propertyData.heroImage = req.files.heroImage[0].location;
            } else if (propertyData.heroImageUrl || propertyData.heroImagePreview) {
                propertyData.heroImage = propertyData.heroImageUrl || propertyData.heroImagePreview;
            }

            // Handle regular images
            const existingRegularImages = propertyData.regularImagesMetadata?.filter(m => m.url).map(m => ({
                url: m.url,
                title: m.title,
                description: m.description,
                eventType: 'regular'
            })) || [];

            const newRegularImages = (req.files.regularImages || []).map((file, index) => {
                // New files correspond to metadata entries WITHOUT a url
                const newMetadataEntries = propertyData.regularImagesMetadata?.filter(m => !m.url) || [];
                const metadata = newMetadataEntries[index] || {};
                return {
                    url: file.location,
                    title: metadata.title || '',
                    description: metadata.description || '',
                    eventType: 'regular'
                };
            });

            // Handle wedding images
            const existingWeddingImages = propertyData.weddingImagesMetadata?.filter(m => m.url).map(m => ({
                url: m.url,
                title: m.title,
                description: m.description,
                eventType: 'wedding'
            })) || [];

            const newWeddingImages = (req.files.weddingImages || []).map((file, index) => {
                const newMetadataEntries = propertyData.weddingImagesMetadata?.filter(m => !m.url) || [];
                const metadata = newMetadataEntries[index] || {};
                return {
                    url: file.location,
                    title: metadata.title || '',
                    description: metadata.description || '',
                    eventType: 'wedding'
                };
            });

            propertyData.images = [
                ...existingRegularImages,
                ...newRegularImages,
                ...existingWeddingImages,
                ...newWeddingImages
            ];

            // Handle menus
            const existingMenus = propertyData.menusMetadata?.filter(m => m.url).map(m => ({
                url: m.url,
                title: m.title
            })) || [];

            const newMenus = (req.files.menus || []).map((file, index) => {
                const newMetadataEntries = propertyData.menusMetadata?.filter(m => !m.url) || [];
                const metadata = newMetadataEntries[index] || {};
                return {
                    url: file.location,
                    title: metadata.title || ''
                };
            });

            // Handle food photos
            const existingFoodPhotos = propertyData.foodPhotosMetadata?.filter(m => typeof m === 'string') || [];
            const newFoodPhotos = (req.files.foodPhotos || []).map(file => file.location);

            propertyData.fnb = {
                options: propertyData.fnbOptions || [],
                cuisineType: propertyData.cuisineType || '',
                foodPreference: propertyData.foodPreference || '',
                requirements: propertyData.fnbRequirements || '',
                menus: [...existingMenus, ...newMenus],
                foodPhotos: [...existingFoodPhotos, ...newFoodPhotos]
            };

            // Handle floor plans
            const existingFloorPlans = propertyData.floorPlansMetadata?.filter(m => m.url).map(m => ({
                url: m.url,
                title: m.title,
                sourceType: m.sourceType || ''
            })) || [];

            const newFloorPlans = (req.files.floorPlans || []).map((file, index) => {
                const newMetadataEntries = propertyData.floorPlansMetadata?.filter(m => !m.url) || [];
                const metadata = newMetadataEntries[index] || {};
                return {
                    url: file.location,
                    title: metadata.title || '',
                    sourceType: metadata.sourceType || ''
                };
            });

            propertyData.floorPlans = [...existingFloorPlans, ...newFloorPlans];

            if (req.files.video) {
                const metadata = propertyData.videoMetadata || {};
                propertyData.video = {
                    url: req.files.video[0].location,
                    title: metadata.title || '',
                    description: metadata.description || ''
                };
            } else if (propertyData.videoUrl) {
                propertyData.video = {
                    url: propertyData.videoUrl,
                    title: propertyData.videoTitle || '',
                    description: propertyData.videoDescription || ''
                };
            }

            if (req.files.virtualTour) {
                const metadata = propertyData.virtualTourMetadata || {};
                propertyData.virtualTour = {
                    url: req.files.virtualTour[0].location,
                    title: metadata.title || '',
                    description: metadata.description || ''
                };
            } else if (propertyData.virtualTourUrl) {
                propertyData.virtualTour = {
                    url: propertyData.virtualTourUrl,
                    title: propertyData.virtualTourTitle || '',
                    description: propertyData.virtualTourDescription || ''
                };
            }

            // Handle venue files
            if (propertyData.venues) {
                propertyData.venues = cleanVenuesData(propertyData.venues);

                if (Array.isArray(propertyData.venues)) {
                    let imageIdx = 0;
                    let floorPlanIdx = 0;

                    propertyData.venues = propertyData.venues.map((venue, idx) => {
                        let v = normalizeVenueData(venue);

                        if (v && typeof v === 'object') {
                            v = { ...v };

                            if (v.images && Array.isArray(v.images)) {
                                v.images = v.images.map(img => {
                                    if (img && img.isNew && req.files.venueImages && req.files.venueImages[imageIdx]) {
                                        return req.files.venueImages[imageIdx++].location;
                                    }
                                    return typeof img === 'string' ? img : (img?.url || null);
                                }).filter(url => url);
                            }

                            if (v.floorPlans && Array.isArray(v.floorPlans)) {
                                v.floorPlans = v.floorPlans.map(plan => {
                                    if (plan && plan.isNew && req.files.venueFloorPlans && req.files.venueFloorPlans[floorPlanIdx]) {
                                        return req.files.venueFloorPlans[floorPlanIdx++].location;
                                    }
                                    return typeof plan === 'string' ? plan : (plan?.url || null);
                                }).filter(url => url);
                            }
                        }

                        return normalizeVenueData(v);
                    });
                }
            }
        }

        if (propertyData.venues) {
            propertyData.venues = normalizeVenuesData(propertyData.venues);
        }

        // Cleanup metadata
        delete propertyData.regularImagesMetadata;
        delete propertyData.weddingImagesMetadata;
        delete propertyData.floorPlansMetadata;
        delete propertyData.menusMetadata;
        delete propertyData.videoMetadata;
        delete propertyData.virtualTourMetadata;
        delete propertyData.heroImageUrl;
        delete propertyData.heroImagePreview;

        // Remove flattened F&B fields after mapping
        delete propertyData.fnbOptions;
        delete propertyData.cuisineType;
        delete propertyData.foodPreference;
        delete propertyData.fnbRequirements;

        // Map flattened address fields to schema structure
        if (propertyData.addressTitle || propertyData.streetAddress || propertyData.city) {
            propertyData.address = {
                title: propertyData.addressTitle,
                street: propertyData.streetAddress,
                city: propertyData.city,
                state: propertyData.state,
                zipCode: propertyData.zipCode,
                country: propertyData.country
            };
        }

        if (propertyData.mapLink) {
            propertyData.location = {
                mapLink: propertyData.mapLink
            };
        }

        const property = await Property.findByIdAndUpdate(propertyId, propertyData, {
            new: true,
            runValidators: true
        });

        if (!property) {
            return res.status(404).json({
                success: false,
                message: 'Property not found'
            });
        }

        res.status(200).json({
            success: true,
            data: property
        });
    } catch (error) {
        console.error(error);
        res.status(400).json({
            success: false,
            message: error.message
        });
    }
};

// @desc    Get all properties (filtered by partner if authenticated)
// @route   GET /api/properties
// @access  Public
exports.getProperties = async (req, res) => {
    try {
        let query = {};

        // Optional auth check to filter properties for logged-in partner
        if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
            const jwt = require('jsonwebtoken');
            const VenuePartner = require('../models/VenuePartner');
            try {
                const token = req.headers.authorization.split(' ')[1];
                const decoded = jwt.verify(token, process.env.JWT_SECRET);
                const user = await VenuePartner.findById(decoded.id);
                // Filter by partner ID
                if (user && user.role !== 'admin') {
                    query.partner = user._id;
                }
            } catch (authError) {
                console.error("Auth error in getProperties:", authError.message);
            }
        }

        const properties = await Property.find(query).populate('partner', 'name email');
        res.status(200).json({
            success: true,
            data: properties
        });
    } catch (error) {
        res.status(400).json({
            success: false,
            message: error.message
        });
    }
};

// @desc    Get single property by ID
// @route   GET /api/properties/:id
// @access  Public
exports.getPropertyById = async (req, res) => {
    try {
        const property = await Property.findById(req.params.id);
        if (!property) {
            return res.status(404).json({
                success: false,
                message: 'Property not found'
            });
        }
        res.status(200).json({
            success: true,
            data: property
        });
    } catch (error) {
        res.status(400).json({
            success: false,
            message: error.message
        });
    }
};

// @desc    Extract property draft from a URL with AI only; does not save to DB
// @route   POST /api/properties/ai-scan
// @access  Private
exports.scanPropertyDraft = async (req, res) => {
    try {
        const { url } = req.body;
        if (!url) {
            return res.status(400).json({ success: false, message: 'Website URL is required' });
        }

        const result = await scanPropertyDraftWithAi({ url });
        res.status(200).json({
            success: true,
            data: result.property,
            scanMeta: result.scanMeta
        });
    } catch (error) {
        console.error('[scanPropertyDraft]', error.message);
        res.status(500).json({
            success: false,
            message: error.message || 'AI scan failed'
        });
    }
};

// @desc    Submit website scan job (async via queue)
// @route   POST /api/properties/scan
// @access  Private
exports.scanProperty = async (req, res) => {
    try {
        const { url } = req.body;
        if (!url) return res.status(400).json({ success: false, message: 'Website URL is required' });

        const jobId = scanQueue.addJob(url, req.user._id);
        res.status(200).json({ success: true, jobId, message: 'Scan job queued' });
    } catch (error) {
        console.error('[scanProperty]', error.message);
        res.status(500).json({ success: false, message: error.message });
    }
};

// @desc    Stream scan progress via SSE
// @route   GET /api/properties/scan-progress/:jobId
// @access  Public (jobId acts as the token)
exports.getScanProgress = (req, res) => {
    const job = scanQueue.getJob(req.params.jobId);
    if (!job) return res.status(404).json({ success: false, message: 'Job not found' });

    res.setHeader('Content-Type',  'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection',    'keep-alive');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.flushHeaders();

    const send = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`);

    // Send current snapshot immediately
    send({ status: job.status, progress: job.progress, result: job.result, error: job.error });

    if (job.status === 'completed' || job.status === 'failed') { res.end(); return; }

    const onProgress  = (msg)    => send({ status: 'processing', progress: job.progress, latest: msg });
    const onCompleted = (result) => { send({ status: 'completed', result }); res.end(); cleanup(); };
    const onFailed    = (error)  => { send({ status: 'failed',    error  }); res.end(); cleanup(); };

    job.events.on('progress',  onProgress);
    job.events.on('completed', onCompleted);
    job.events.on('failed',    onFailed);

    const cleanup = () => {
        job.events.off('progress',  onProgress);
        job.events.off('completed', onCompleted);
        job.events.off('failed',    onFailed);
    };
    req.on('close', cleanup);
};
