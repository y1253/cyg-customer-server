"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.REQUEST_UPLOAD_OPTIONS = exports.REFUSED_FILE_TEXT = exports.REQUEST_FILE_TYPES = exports.MAX_FILES_PER_LINK = exports.MAX_REQUEST_FILE_BYTES = void 0;
exports.requestFileType = requestFileType;
exports.requestFileKey = requestFileKey;
exports.cleanFilename = cleanFilename;
const crypto_1 = require("crypto");
const fs_1 = require("fs");
const path_1 = require("path");
const common_1 = require("@nestjs/common");
const multer_1 = require("multer");
exports.MAX_REQUEST_FILE_BYTES = 25 * 1024 * 1024;
exports.MAX_FILES_PER_LINK = 10;
exports.REQUEST_FILE_TYPES = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.heic': 'image/heic',
    '.pdf': 'application/pdf',
    '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xls': 'application/vnd.ms-excel',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.csv': 'text/csv',
    '.txt': 'text/plain',
    '.ppt': 'application/vnd.ms-powerpoint',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.zip': 'application/zip',
};
function requestFileType(filename) {
    const ext = (0, path_1.extname)(filename).toLowerCase();
    const mime = exports.REQUEST_FILE_TYPES[ext];
    return mime ? { mime, ext } : null;
}
function requestFileKey(customerId, ext) {
    return `requests/${customerId}/${(0, crypto_1.randomUUID)()}${ext}`;
}
function cleanFilename(name) {
    const utf8 = Buffer.from(name, 'latin1').toString('utf8');
    const decoded = !utf8.includes('�') && Buffer.from(utf8, 'utf8').toString('latin1') === name
        ? utf8
        : name;
    const base = decoded.split(/[\\/]/).pop()?.trim() || 'file';
    return base.length > 255 ? base.slice(0, 255) : base;
}
const REFUSED_FILE_TEXT = (name) => `"${name}" can't be added. Attach a picture (JPG, PNG, WEBP, GIF, HEIC), a PDF, a Word, Excel, PowerPoint, CSV or text file, or a ZIP.`;
exports.REFUSED_FILE_TEXT = REFUSED_FILE_TEXT;
const STAGING_DIR = (0, path_1.join)(process.env.UPLOADS_DIR?.trim() || (0, path_1.join)(process.cwd(), 'uploads'), 'bookkeeping-staging');
exports.REQUEST_UPLOAD_OPTIONS = {
    storage: (0, multer_1.diskStorage)({
        destination: (_req, _file, cb) => {
            (0, fs_1.mkdirSync)(STAGING_DIR, { recursive: true });
            cb(null, STAGING_DIR);
        },
        filename: (_req, file, cb) => cb(null, `${(0, crypto_1.randomUUID)()}${requestFileType(file.originalname)?.ext ?? ''}`),
    }),
    limits: { fileSize: exports.MAX_REQUEST_FILE_BYTES, files: exports.MAX_FILES_PER_LINK },
    fileFilter: (_req, file, cb) => {
        if (requestFileType(file.originalname))
            return cb(null, true);
        cb(new common_1.BadRequestException((0, exports.REFUSED_FILE_TEXT)(file.originalname)), false);
    },
};
//# sourceMappingURL=request-attachments.js.map