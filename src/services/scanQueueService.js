const EventEmitter = require('events');
const JOB_TIMEOUT_MS = Number(process.env.SCANNER_JOB_TIMEOUT_MS || 900000);

const seconds = (ms) => Math.round(ms / 1000);

const withTimeout = (promise, ms, label) =>
    new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${label} timed out after ${seconds(ms)}s`)), ms);
        Promise.resolve(promise)
            .then(resolve)
            .catch(reject)
            .finally(() => clearTimeout(timer));
    });

class ScanQueue extends EventEmitter {
    constructor() {
        super();
        this.setMaxListeners(100);
        this.jobs = new Map();
        this.queue = [];
        this.activeCount = 0;
        this.MAX_CONCURRENT = 2;
    }

    /**
     * Add a new scan job to the queue.
     * @returns {string} jobId
     */
    addJob(url, partnerId) {
        const jobId = `job_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
        const job = {
            jobId,
            url,
            partnerId,
            status: 'queued',          // queued | processing | completed | failed
            progress: [],              // array of progress message strings
            result: null,
            error: null,
            createdAt: Date.now(),
            events: new EventEmitter()
        };
        job.events.setMaxListeners(50);

        this.jobs.set(jobId, job);
        this.queue.push(jobId);
        this._process();
        return jobId;
    }

    getJob(jobId) {
        return this.jobs.get(jobId) || null;
    }

    /** Internal: drain queue up to MAX_CONCURRENT */
    _process() {
        if (this.queue.length === 0 || this.activeCount >= this.MAX_CONCURRENT) return;

        const jobId = this.queue.shift();
        const job = this.jobs.get(jobId);
        if (!job) { this._process(); return; }

        this.activeCount++;
        job.status = 'processing';
        job.events.emit('status', 'processing');
        this._run(job).finally(() => {
            this.activeCount--;
            this._process();
        });
    }

    async _run(job) {
        try {
            // Lazy-require to avoid circular deps at startup
            const { scanWebsiteAndCreateProperty } = require('./websiteScannerService');

            const result = await withTimeout(scanWebsiteAndCreateProperty({
                url: job.url,
                partnerId: job.partnerId,
                onProgress: (msg) => {
                    job.progress.push(msg);
                    job.events.emit('progress', msg);
                }
            }), JOB_TIMEOUT_MS + 5000, 'Scan job');

            job.status = 'completed';
            job.result = result;
            job.events.emit('completed', result);
        } catch (err) {
            console.error('[ScanQueue] Job failed:', err.message);
            job.status = 'failed';
            job.error = err.message || 'Unknown error';
            job.events.emit('failed', job.error);
        }
    }
}

// Singleton
const scanQueue = new ScanQueue();
module.exports = scanQueue;
