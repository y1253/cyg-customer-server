import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';
export declare const MAX_REQUEST_FILE_BYTES: number;
export declare const MAX_FILES_PER_LINK = 10;
export declare const REQUEST_FILE_TYPES: Readonly<Record<string, string>>;
export declare function requestFileType(filename: string): {
    mime: string;
    ext: string;
} | null;
export declare function requestFileKey(customerId: number, ext: string): string;
export declare function cleanFilename(name: string): string;
export declare const REFUSED_FILE_TEXT: (name: string) => string;
export declare const REQUEST_UPLOAD_OPTIONS: MulterOptions;
