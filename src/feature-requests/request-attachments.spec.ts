import {
  cleanFilename,
  requestFileKey,
  requestFileType,
} from './request-attachments';

describe('request attachments (2026-12-13)', () => {
  it('takes pictures and documents by extension, any case', () => {
    expect(requestFileType('Receipt.JPG')).toEqual({
      mime: 'image/jpeg',
      ext: '.jpg',
    });
    expect(requestFileType('spec.docx')?.mime).toContain('wordprocessingml');
    expect(requestFileType('a.pdf')?.mime).toBe('application/pdf');
    expect(requestFileType('old.xls')?.mime).toBe('application/vnd.ms-excel');
    expect(requestFileType('bundle.zip')?.mime).toBe('application/zip');
  });

  it('refuses what is not on the list', () => {
    expect(requestFileType('setup.exe')).toBeNull();
    expect(requestFileType('script.js')).toBeNull();
    expect(requestFileType('noextension')).toBeNull();
  });

  it('keys a file under the customer, keeping its extension', () => {
    expect(requestFileKey(7, '.pdf')).toMatch(
      /^requests\/7\/[0-9a-f-]{36}\.pdf$/,
    );
  });

  it('turns a UTF-8 name multer read as latin1 back, and drops any path', () => {
    const asLatin1 = Buffer.from('reçu.pdf', 'utf8').toString('latin1');
    expect(cleanFilename(asLatin1)).toBe('reçu.pdf');
    expect(cleanFilename('plain.png')).toBe('plain.png');
    expect(cleanFilename('C:\\Users\\x\\photo.png')).toBe('photo.png');
    expect(cleanFilename('a'.repeat(300))).toHaveLength(255);
  });
});
