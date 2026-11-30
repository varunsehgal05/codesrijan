import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';

const ENVELOPE_MAGIC = Buffer.from('CSBKUP02', 'utf8'); // 8 bytes
const ENVELOPE_VERSION = 2;
const CHUNK_SIZE = 64 * 1024; // 64 KiB bounded streaming chunks
const MAX_CHUNK_SEQ = 0xFFFFFFFF;
const MAX_HEADER_BYTES = 4096;
const MAX_KEY_ID_BYTES = 256;
const MAX_BACKUP_ID_BYTES = 256;
const MAX_SPKI_BYTES = 512;

export function generateBackupKeyPair() {
    return crypto.generateKeyPairSync('x25519', {
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });
}

export function computeKeyId(publicKeyPem) {
    return 'key-' + crypto.createHash('sha256').update(String(publicKeyPem).trim()).digest('hex').slice(0, 12);
}

export function sha256File(filePath) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = fs.createReadStream(filePath);
        stream.on('data', (d) => hash.update(d));
        stream.on('error', reject);
        stream.on('end', () => resolve(hash.digest('hex')));
    });
}

function encodeLpString(str, maxBytes = 256, label = 'field') {
    const buf = Buffer.from(String(str), 'utf8');
    if (buf.length === 0 || buf.length > maxBytes) {
        throw new Error(`Invalid envelope ${label} length (${buf.length} bytes, max ${maxBytes}).`);
    }
    const len = Buffer.alloc(2);
    len.writeUInt16BE(buf.length, 0);
    return Buffer.concat([len, buf]);
}

function decodeLpString(buf, offset, maxBytes = 256, label = 'field') {
    if (offset + 2 > buf.length) throw new Error('Truncated envelope string length.');
    const len = buf.readUInt16BE(offset);
    offset += 2;
    if (len === 0 || len > maxBytes) {
        throw new Error(`Invalid envelope ${label} length (${len} bytes, max ${maxBytes}).`);
    }
    if (offset + len > buf.length) throw new Error('Truncated envelope string payload.');
    return { value: buf.subarray(offset, offset + len).toString('utf8'), nextOffset: offset + len };
}

function deriveAesKey(sharedSecret, hkdfSalt, keyId, backupId) {
    const info = Buffer.from(`CODESRIJAN-BACKUP-V2:${keyId}:${backupId}`, 'utf8');
    return Buffer.from(crypto.hkdfSync('sha256', sharedSecret, hkdfSalt, info, 32));
}

function buildChunkNonce(noncePrefix, seq) {
    const nonce = Buffer.alloc(12);
    noncePrefix.copy(nonce, 0, 0, 4);
    nonce.writeBigUInt64BE(BigInt(seq), 4);
    return nonce;
}

function buildChunkAad(headerBytes, seq, isFinal) {
    const trailer = Buffer.alloc(5);
    trailer.writeUInt32BE(seq, 0);
    trailer.writeUInt8(isFinal ? 1 : 0, 4);
    return Buffer.concat([headerBytes, trailer]);
}

/**
 * Streams BSON-framed records through gzip and chunked X25519 + HKDF-SHA256 + AES-256-GCM encryption
 * directly to `outputPath` with bounded O(1) memory.
 */
export async function streamEncryptRecordsToFile({
    outputPath,
    publicKeyPem,
    keyId,
    backupId,
    writeRecordsFn
}) {
    if (!publicKeyPem || typeof publicKeyPem !== 'string') {
        throw new Error('A valid X25519 public key is required.');
    }
    const resolvedKeyId = keyId || computeKeyId(publicKeyPem);
    const recipientPublicKey = crypto.createPublicKey(publicKeyPem);
    const ephemeral = crypto.generateKeyPairSync('x25519');
    const sharedSecret = crypto.diffieHellman({
        privateKey: ephemeral.privateKey,
        publicKey: recipientPublicKey
    });

    const hkdfSalt = crypto.randomBytes(32);
    const noncePrefix = crypto.randomBytes(4);
    const aesKey = deriveAesKey(sharedSecret, hkdfSalt, resolvedKeyId, backupId);
    const ephemeralSpki = ephemeral.publicKey.export({ type: 'spki', format: 'der' });

    const spkiLenBuf = Buffer.alloc(2);
    spkiLenBuf.writeUInt16BE(ephemeralSpki.length, 0);

    const headerBytes = Buffer.concat([
        ENVELOPE_MAGIC,
        Buffer.from([ENVELOPE_VERSION]),
        hkdfSalt,
        noncePrefix,
        encodeLpString(resolvedKeyId, MAX_KEY_ID_BYTES, 'keyId'),
        encodeLpString(backupId, MAX_BACKUP_ID_BYTES, 'backupId'),
        spkiLenBuf,
        ephemeralSpki
    ]);
    if (headerBytes.length > MAX_HEADER_BYTES) {
        throw new Error(`Envelope header exceeds ${MAX_HEADER_BYTES} bytes.`);
    }

    const fd = fs.openSync(outputPath, 'w', 0o600);
    let seq = 0;
    let totalPlaintextBytes = 0;

    const writeChunk = (plainChunk, isFinal) => {
        if (seq > MAX_CHUNK_SEQ || !Number.isSafeInteger(seq) || seq < 0) {
            throw new Error(`Chunk sequence overflow: ${seq} exceeds 32-bit maximum.`);
        }
        const nonce = buildChunkNonce(noncePrefix, seq);
        const aad = buildChunkAad(headerBytes, seq, isFinal);
        const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, nonce);
        cipher.setAAD(aad);
        const ct = Buffer.concat([cipher.update(plainChunk), cipher.final()]);
        const tag = cipher.getAuthTag();

        const meta = Buffer.alloc(9);
        meta.writeUInt32BE(seq, 0);
        meta.writeUInt8(isFinal ? 1 : 0, 4);
        meta.writeUInt32BE(ct.length, 5);

        fs.writeSync(fd, Buffer.concat([meta, tag, ct]));
        const writtenSeq = seq;
        seq += 1;
        return writtenSeq;
    };

    try {
        fs.writeSync(fd, headerBytes);

        const gzip = zlib.createGzip({ level: 6 });
        let pending = Buffer.alloc(0);
        let finalChunkIndex = 0;

        gzip.on('data', (compressed) => {
            pending = Buffer.concat([pending, compressed]);
            while (pending.length > CHUNK_SIZE) {
                const slice = pending.subarray(0, CHUNK_SIZE);
                pending = pending.subarray(CHUNK_SIZE);
                writeChunk(slice, false);
            }
        });

        const gzipDone = new Promise((resolve, reject) => {
            gzip.on('error', reject);
            gzip.on('end', () => {
                finalChunkIndex = writeChunk(pending, true);
                resolve();
            });
        });

        const writeFrame = async (typeByte, payloadBuf) => {
            const frameHead = Buffer.alloc(5);
            frameHead.writeUInt8(typeByte, 0);
            frameHead.writeUInt32BE(payloadBuf.length, 1);
            totalPlaintextBytes += 5 + payloadBuf.length;
            if (!gzip.write(frameHead)) {
                await new Promise((r) => gzip.once('drain', r));
            }
            if (!gzip.write(payloadBuf)) {
                await new Promise((r) => gzip.once('drain', r));
            }
        };

        await writeRecordsFn(writeFrame);
        gzip.end();
        await gzipDone;

        return {
            keyId: resolvedKeyId,
            hkdfSaltHex: hkdfSalt.toString('hex'),
            finalChunkIndex,
            totalPlaintextBytes
        };
    } finally {
        fs.closeSync(fd);
    }
}

/**
 * Verifies every AEAD chunk in an encrypted v2 archive using `privateKeyRing` (`{ [keyId]: privateKeyPem }`),
 * streams authenticated chunks through gunzip, and invokes `onRecord(typeByte, payloadBuffer)` for each framed record.
 */
export async function streamDecryptRecordsFromFile({
    archivePath,
    privateKeyPem,
    privateKeyRing = {},
    onRecord
}) {
    const fd = fs.openSync(archivePath, 'r');
    try {
        const stat = fs.fstatSync(fd);
        if (stat.size < 64) throw new Error('Invalid or truncated encrypted backup archive.');

        const prefixBuf = Buffer.alloc(Math.min(stat.size, MAX_HEADER_BYTES));
        fs.readSync(fd, prefixBuf, 0, prefixBuf.length, 0);

        if (!prefixBuf.subarray(0, 8).equals(ENVELOPE_MAGIC)) {
            throw new Error('Unrecognized backup archive header.');
        }
        const version = prefixBuf.readUInt8(8);
        if (version !== ENVELOPE_VERSION) {
            throw new Error(`Unsupported backup archive version: ${version}`);
        }

        let offset = 9;
        const hkdfSalt = prefixBuf.subarray(offset, offset + 32);
        offset += 32;
        const noncePrefix = prefixBuf.subarray(offset, offset + 4);
        offset += 4;

        const keyIdRes = decodeLpString(prefixBuf, offset, MAX_KEY_ID_BYTES, 'keyId');
        const keyId = keyIdRes.value;
        offset = keyIdRes.nextOffset;

        const backupIdRes = decodeLpString(prefixBuf, offset, MAX_BACKUP_ID_BYTES, 'backupId');
        const backupId = backupIdRes.value;
        offset = backupIdRes.nextOffset;

        if (offset + 2 > prefixBuf.length) throw new Error('Truncated ephemeral key length.');
        const spkiLen = prefixBuf.readUInt16BE(offset);
        offset += 2;
        if (spkiLen === 0 || spkiLen > MAX_SPKI_BYTES) {
            throw new Error(`Invalid ephemeral public key length (${spkiLen} bytes).`);
        }
        if (offset + spkiLen > prefixBuf.length) throw new Error('Truncated ephemeral public key.');
        const ephemeralSpki = prefixBuf.subarray(offset, offset + spkiLen);
        offset += spkiLen;

        const headerBytes = Buffer.from(prefixBuf.subarray(0, offset));

        // Resolve private key from keyRing or single privateKeyPem
        const resolvedPrivPem = privateKeyRing[keyId] || privateKeyPem;
        if (!resolvedPrivPem) {
            throw new Error(`No private recovery key available for keyId "${keyId}".`);
        }

        const recipientPrivateKey = crypto.createPrivateKey(resolvedPrivPem);
        const ephemeralPublicKey = crypto.createPublicKey({ key: ephemeralSpki, format: 'der', type: 'spki' });
        const sharedSecret = crypto.diffieHellman({
            privateKey: recipientPrivateKey,
            publicKey: ephemeralPublicKey
        });
        const aesKey = deriveAesKey(sharedSecret, hkdfSalt, keyId, backupId);

        const gunzip = zlib.createGunzip();
        let frameBuffer = Buffer.alloc(0);
        const MAX_RECORD_BYTES = 16 * 1024 * 1024 + 4096;

        let recordChain = Promise.resolve();
        const processFrames = () => {
            while (frameBuffer.length >= 5) {
                const recType = frameBuffer.readUInt8(0);
                const recLen = frameBuffer.readUInt32BE(1);
                if (recLen > MAX_RECORD_BYTES) {
                    throw new Error(`Invalid framed record length (${recLen} bytes exceeds 16 MiB limit).`);
                }
                if (frameBuffer.length < 5 + recLen) break;
                const payload = Buffer.from(frameBuffer.subarray(5, 5 + recLen));
                frameBuffer = frameBuffer.subarray(5 + recLen);
                recordChain = recordChain.then(() => onRecord(recType, payload));
            }
        };

        gunzip.on('data', (chunk) => {
            frameBuffer = Buffer.concat([frameBuffer, chunk]);
            processFrames();
        });

        const gunzipDone = new Promise((resolve, reject) => {
            gunzip.on('error', reject);
            gunzip.on('end', () => {
                if (frameBuffer.length !== 0) {
                    return reject(new Error('Truncated framed BSON record at end of stream.'));
                }
                recordChain.then(resolve, reject);
            });
        });

        // Stream & authenticate every chunk before writing to gunzip
        let fileOffset = offset;
        let expectedSeq = 0;
        let sawFinalChunk = false;

        while (fileOffset < stat.size) {
            if (fileOffset + 25 > stat.size) {
                throw new Error('Truncated encrypted chunk header.');
            }
            const metaAndTag = Buffer.alloc(25);
            fs.readSync(fd, metaAndTag, 0, 25, fileOffset);
            fileOffset += 25;

            if (expectedSeq > MAX_CHUNK_SEQ) {
                throw new Error(`Chunk sequence overflow: expected ${expectedSeq} exceeds 32-bit maximum.`);
            }
            const seq = metaAndTag.readUInt32BE(0);
            const rawFinal = metaAndTag.readUInt8(4);
            if (rawFinal !== 0 && rawFinal !== 1) {
                throw new Error(`Invalid chunk finality flag: 0x${rawFinal.toString(16).padStart(2, '0')}.`);
            }
            const isFinal = rawFinal === 1;
            const ctLen = metaAndTag.readUInt32BE(5);
            const tag = metaAndTag.subarray(9, 25);

            if (seq !== expectedSeq) {
                throw new Error(`Chunk sequence error: expected ${expectedSeq}, got ${seq}.`);
            }
            if (ctLen > CHUNK_SIZE || fileOffset + ctLen > stat.size) {
                throw new Error('Truncated or oversized encrypted chunk payload.');
            }

            const ct = Buffer.alloc(ctLen);
            if (ctLen > 0) {
                fs.readSync(fd, ct, 0, ctLen, fileOffset);
                fileOffset += ctLen;
            }

            const nonce = buildChunkNonce(noncePrefix, seq);
            const aad = buildChunkAad(headerBytes, seq, isFinal);
            const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, nonce);
            decipher.setAAD(aad);
            decipher.setAuthTag(tag);
            const plainChunk = Buffer.concat([decipher.update(ct), decipher.final()]);

            if (!gunzip.write(plainChunk)) {
                await new Promise((r) => gunzip.once('drain', r));
            }

            expectedSeq += 1;
            if (isFinal) {
                sawFinalChunk = true;
                if (fileOffset !== stat.size) {
                    throw new Error('Unexpected trailing bytes after final authenticated chunk.');
                }
                break;
            }
        }

        if (!sawFinalChunk) {
            throw new Error('Truncated backup archive: missing authenticated final chunk.');
        }

        gunzip.end();
        await gunzipDone;

        return { keyId, backupId, finalChunkIndex: expectedSeq - 1 };
    } finally {
        fs.closeSync(fd);
    }
}
