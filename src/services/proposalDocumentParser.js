const path = require('path');

const MAX_TEXT_PER_FILE = Number(process.env.PROPOSAL_MAX_TEXT_PER_FILE || 45000);
const MAX_COMBINED_TEXT = Number(process.env.PROPOSAL_MAX_COMBINED_TEXT || 120000);

const safeRequire = (name) => {
    try {
        return require(name);
    } catch {
        return null;
    }
};

const compactText = (value) => String(value || '').replace(/\r/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

const stripHtml = (html) => compactText(String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>'));

const extensionOf = (file = {}) => path.extname(file.originalname || '').toLowerCase();

const parsePdf = async (file) => {
    const pdfParse = safeRequire('pdf-parse');
    if (!pdfParse?.PDFParse) {
        throw new Error('PDF parser is not available');
    }

    const parser = new pdfParse.PDFParse({ data: file.buffer });
    try {
        const result = await parser.getText({ pageJoiner: '\n\n' });
        return compactText(result.text || '');
    } finally {
        await parser.destroy().catch(() => {});
    }
};

const parseDocx = async (file) => {
    const mammoth = safeRequire('mammoth');
    if (!mammoth) {
        throw new Error('DOCX parser is not available');
    }

    const result = await mammoth.extractRawText({ buffer: file.buffer });
    return compactText(result.value || '');
};

const parseSpreadsheet = async (file) => {
    const xlsx = safeRequire('xlsx');
    if (!xlsx) {
        throw new Error('Spreadsheet parser is not available');
    }

    const workbook = xlsx.read(file.buffer, { type: 'buffer', cellDates: true });
    const sheets = workbook.SheetNames.map((sheetName) => {
        const sheet = workbook.Sheets[sheetName];
        const csv = xlsx.utils.sheet_to_csv(sheet, { blankrows: false });
        return `Sheet: ${sheetName}\n${csv}`;
    });

    return compactText(sheets.join('\n\n'));
};

const parseTextLike = (file) => {
    const raw = file.buffer.toString('utf8');
    const ext = extensionOf(file);
    if (['.html', '.htm'].includes(ext) || /html/i.test(file.mimetype || '')) {
        return stripHtml(raw);
    }
    return compactText(raw);
};

const parseFileText = async (file) => {
    const ext = extensionOf(file);
    const mime = String(file.mimetype || '').toLowerCase();

    if (ext === '.pdf' || mime.includes('pdf')) return parsePdf(file);
    if (ext === '.docx' || mime.includes('wordprocessingml')) return parseDocx(file);
    if (['.xlsx', '.xls'].includes(ext) || mime.includes('spreadsheet') || mime.includes('excel')) return parseSpreadsheet(file);
    if (['.csv', '.txt', '.md', '.json', '.html', '.htm'].includes(ext) || mime.startsWith('text/') || mime.includes('json')) return parseTextLike(file);

    throw new Error(`Unsupported file type ${ext || mime || 'unknown'}`);
};

const parseUploadedFile = async (file, role = 'details') => {
    const meta = {
        role,
        originalName: file.originalname,
        mimeType: file.mimetype,
        size: file.size,
        parsedChars: 0,
        status: 'parsed',
        message: ''
    };

    try {
        const text = (await parseFileText(file)).slice(0, MAX_TEXT_PER_FILE);
        meta.parsedChars = text.length;
        meta.status = text ? 'parsed' : 'skipped';
        meta.message = text ? 'Parsed successfully' : 'No readable text found';
        return { meta, text };
    } catch (error) {
        meta.status = 'failed';
        meta.message = error.message;
        return { meta, text: '' };
    }
};

const parseUploadedFiles = async (files = [], role = 'details') => {
    const parsed = [];
    for (const file of files) {
        parsed.push(await parseUploadedFile(file, role));
    }
    return parsed;
};

const combineParsedText = (parsedFiles = []) => compactText(parsedFiles
    .filter(item => item.text)
    .map(item => `FILE: ${item.meta.originalName}\n${item.text}`)
    .join('\n\n---\n\n'))
    .slice(0, MAX_COMBINED_TEXT);

module.exports = {
    combineParsedText,
    compactText,
    parseUploadedFile,
    parseUploadedFiles
};
