import { randomUUID } from 'crypto';
import { mkdirSync } from 'fs';
import { extname, join } from 'path';
import { BadRequestException } from '@nestjs/common';
import { diskStorage } from 'multer';
import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';

/**
 * 2026-12-13: files a customer attaches to a request they write on Building together
 * (documents, pictures …). Stored in R2, shown to staff, never read by the AI — so the list is
 * what a person can OPEN, not what our reader understands.
 */
export const MAX_REQUEST_FILE_BYTES = 25 * 1024 * 1024;
/** Per person per request (their link), and per upload. */
export const MAX_FILES_PER_LINK = 10;

/** Extension → the type it is stored and served as. Judged by the extension, not the browser's. */
export const REQUEST_FILE_TYPES: Readonly<Record<string, string>> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.heic': 'image/heic',
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx':
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.csv': 'text/csv',
  '.txt': 'text/plain',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx':
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.zip': 'application/zip',
};

/** What a file is, by its extension; null = refused. */
export function requestFileType(
  filename: string,
): { mime: string; ext: string } | null {
  const ext = extname(filename).toLowerCase();
  const mime = REQUEST_FILE_TYPES[ext];
  return mime ? { mime, ext } : null;
}

/** The R2 key of a new file. */
export function requestFileKey(customerId: number, ext: string): string {
  return `requests/${customerId}/${randomUUID()}${ext}`;
}

/**
 * A file name safe to show and to put in a header (no path, ≤ 255 characters). Multer hands
 * over a UTF-8 name read as latin1 ("reÃ§u.pdf"); it is turned back when that is what it was.
 */
export function cleanFilename(name: string): string {
  const utf8 = Buffer.from(name, 'latin1').toString('utf8');
  const decoded =
    !utf8.includes('�') && Buffer.from(utf8, 'utf8').toString('latin1') === name
      ? utf8
      : name;
  const base = decoded.split(/[\\/]/).pop()?.trim() || 'file';
  return base.length > 255 ? base.slice(0, 255) : base;
}

export const REFUSED_FILE_TEXT = (name: string): string =>
  `"${name}" can't be added. Attach a picture (JPG, PNG, WEBP, GIF, HEIC), a PDF, a Word, Excel, PowerPoint, CSV or text file, or a ZIP.`;

/** Shares the bookkeeping staging dir, so its hourly sweep covers anything left behind. */
const STAGING_DIR = join(
  process.env.UPLOADS_DIR?.trim() || join(process.cwd(), 'uploads'),
  'bookkeeping-staging',
);

/** Staged on DISK; the service streams each to R2 and deletes the staged copy in a `finally`. */
export const REQUEST_UPLOAD_OPTIONS: MulterOptions = {
  storage: diskStorage({
    destination: (_req, _file, cb) => {
      mkdirSync(STAGING_DIR, { recursive: true });
      cb(null, STAGING_DIR);
    },
    filename: (_req, file, cb) =>
      cb(
        null,
        `${randomUUID()}${requestFileType(file.originalname)?.ext ?? ''}`,
      ),
  }),
  limits: { fileSize: MAX_REQUEST_FILE_BYTES, files: MAX_FILES_PER_LINK },
  fileFilter: (_req, file, cb) => {
    if (requestFileType(file.originalname)) return cb(null, true);
    cb(new BadRequestException(REFUSED_FILE_TEXT(file.originalname)), false);
  },
};
