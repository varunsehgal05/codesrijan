export const CERTIFICATE_FILE_MAX_BYTES = 10 * 1024 * 1024;

const CERTIFICATE_MIME_TYPES = new Set([
    'application/pdf',
    'image/png',
    'image/jpeg',
    'image/webp'
]);

function matchesPng(buffer) {
    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (buffer.length < 45 || !buffer.subarray(0, 8).equals(signature)) return false;
    let offset = 8;
    let hasHeader = false;
    let hasImageData = false;
    while (offset + 12 <= buffer.length) {
        const length = buffer.readUInt32BE(offset);
        const type = buffer.toString('ascii', offset + 4, offset + 8);
        const end = offset + 12 + length;
        if (end > buffer.length) return false;
        if (!hasHeader) {
            if (type !== 'IHDR' || length !== 13) return false;
            hasHeader = true;
        }
        if (type === 'IDAT') hasImageData = true;
        if (type === 'IEND') return length === 0 && hasImageData && end === buffer.length;
        offset = end;
    }
    return false;
}

function matchesJpeg(buffer) {
    if (buffer.length < 12 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer.at(-2) !== 0xff || buffer.at(-1) !== 0xd9) return false;
    let offset = 2;
    let hasFrame = false;
    while (offset < buffer.length - 2) {
        if (buffer[offset] !== 0xff) return false;
        while (buffer[offset] === 0xff) offset += 1;
        const marker = buffer[offset++];
        if (marker === 0xda) return hasFrame; // Entropy-coded data follows; the EOI marker was checked above.
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
        if (offset + 2 > buffer.length) return false;
        const segmentLength = buffer.readUInt16BE(offset);
        if (segmentLength < 2 || offset + segmentLength > buffer.length) return false;
        const isFrame = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf);
        if (isFrame) {
            if (segmentLength < 8 || buffer.readUInt16BE(offset + 3) === 0 || buffer.readUInt16BE(offset + 5) === 0) return false;
            hasFrame = true;
        }
        offset += segmentLength;
    }
    return false;
}

function matchesWebp(buffer) {
    if (buffer.length < 20 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WEBP' || buffer.readUInt32LE(4) + 8 !== buffer.length) return false;
    let offset = 12;
    let hasImageChunk = false;
    while (offset + 8 <= buffer.length) {
        const type = buffer.toString('ascii', offset, offset + 4);
        const length = buffer.readUInt32LE(offset + 4);
        const end = offset + 8 + length + (length % 2);
        if (end > buffer.length) return false;
        if (['VP8 ', 'VP8L', 'VP8X'].includes(type) && length > 0) hasImageChunk = true;
        offset = end;
    }
    return hasImageChunk && offset === buffer.length;
}

function matchesFileType(mimeType, buffer) {
    if (mimeType === 'application/pdf') {
        return buffer.length >= 16 && buffer.subarray(0, 5).toString('ascii') === '%PDF-' && /%%EOF\s*$/.test(buffer.toString('latin1'));
    }
    if (mimeType === 'image/png') return matchesPng(buffer);
    if (mimeType === 'image/jpeg') return matchesJpeg(buffer);
    if (mimeType === 'image/webp') return matchesWebp(buffer);
    return false;
}

export function validateCertificateFileData(value) {
    if (typeof value !== 'string') return { valid: false, status: 400, message: 'Certificate file data must be a Base64 data URI.' };
    if (!value) return { valid: false, status: 400, message: 'Certificate file data is required.' };
    const maxEncodedLength = 64 + Math.ceil(CERTIFICATE_FILE_MAX_BYTES / 3) * 4;
    if (value.length > maxEncodedLength) return { valid: false, status: 413, message: 'Certificate file exceeds the 10 MB limit.' };

    const match = /^data:(application\/pdf|image\/png|image\/jpeg|image\/webp);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(value);
    if (!match || match[2].length % 4 !== 0) return { valid: false, status: 400, message: 'Certificate must be a valid PDF, PNG, JPEG, or WebP Base64 data URI.' };
    const mimeType = match[1].toLowerCase();
    if (!CERTIFICATE_MIME_TYPES.has(mimeType)) return { valid: false, status: 400, message: 'Certificate file type is not supported.' };

    const buffer = Buffer.from(match[2], 'base64');
    if (!buffer.length || buffer.length > CERTIFICATE_FILE_MAX_BYTES) {
        return { valid: false, status: buffer.length > CERTIFICATE_FILE_MAX_BYTES ? 413 : 400, message: 'Certificate file is empty or exceeds the 10 MB limit.' };
    }
    if (buffer.toString('base64') !== match[2]) return { valid: false, status: 400, message: 'Certificate Base64 data is malformed.' };
    if (!matchesFileType(mimeType, buffer)) return { valid: false, status: 400, message: 'Certificate content does not match its declared file type.' };

    return { valid: true, buffer, mimeType };
}
