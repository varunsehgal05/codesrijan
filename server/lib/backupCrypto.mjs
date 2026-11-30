import crypto from 'node:crypto';

const ENVELOPE_MAGIC = Buffer.from('CSBKUP01', 'utf8'); // 8 bytes
const AAD = Buffer.from('CODESRIJAN-BACKUP-V1', 'utf8');
const HKDF_INFO = Buffer.from('codesrijan-x25519-aes-256-gcm', 'utf8');

/**
 * Generates an X25519 public/private key pair for asymmetric backup encryption.
 */
export function generateBackupKeyPair() {
    return crypto.generateKeyPairSync('x25519', {
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });
}

/**
 * Encrypts a plaintext buffer using an X25519 public key + HKDF-SHA256 + AES-256-GCM.
 */
export function encryptBackupBuffer(plaintextBuffer, publicKeyPem) {
    if (!publicKeyPem || typeof publicKeyPem !== 'string') {
        throw new Error('A valid X25519 public key is required for recovery backup encryption.');
    }
    const recipientPublicKey = crypto.createPublicKey(publicKeyPem);
    const ephemeral = crypto.generateKeyPairSync('x25519');
    const sharedSecret = crypto.diffieHellman({
        privateKey: ephemeral.privateKey,
        publicKey: recipientPublicKey
    });
    const aesKey = Buffer.from(
        crypto.hkdfSync('sha256', sharedSecret, Buffer.alloc(0), HKDF_INFO, 32)
    );
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
    cipher.setAAD(AAD);
    const ciphertext = Buffer.concat([cipher.update(plaintextBuffer), cipher.final()]);
    const authTag = cipher.getAuthTag();
    const ephemeralSpki = ephemeral.publicKey.export({ type: 'spki', format: 'der' });
    const headerLen = Buffer.alloc(2);
    headerLen.writeUInt16BE(ephemeralSpki.length, 0);

    return Buffer.concat([ENVELOPE_MAGIC, headerLen, ephemeralSpki, iv, authTag, ciphertext]);
}

/**
 * Decrypts an encrypted backup buffer using the matching X25519 private key.
 */
export function decryptBackupBuffer(encryptedBuffer, privateKeyPem) {
    if (!privateKeyPem || typeof privateKeyPem !== 'string') {
        throw new Error('A valid X25519 private identity key is required for decryption.');
    }
    if (!Buffer.isBuffer(encryptedBuffer) || encryptedBuffer.length < 40) {
        throw new Error('Invalid or truncated encrypted backup archive.');
    }
    if (!encryptedBuffer.subarray(0, 8).equals(ENVELOPE_MAGIC)) {
        throw new Error('Unrecognized backup archive header.');
    }
    const spkiLen = encryptedBuffer.readUInt16BE(8);
    let offset = 10;
    const ephemeralSpki = encryptedBuffer.subarray(offset, offset + spkiLen);
    offset += spkiLen;
    const iv = encryptedBuffer.subarray(offset, offset + 12);
    offset += 12;
    const authTag = encryptedBuffer.subarray(offset, offset + 16);
    offset += 16;
    const ciphertext = encryptedBuffer.subarray(offset);

    const recipientPrivateKey = crypto.createPrivateKey(privateKeyPem);
    const ephemeralPublicKey = crypto.createPublicKey({ key: ephemeralSpki, format: 'der', type: 'spki' });
    const sharedSecret = crypto.diffieHellman({
        privateKey: recipientPrivateKey,
        publicKey: ephemeralPublicKey
    });
    const aesKey = Buffer.from(
        crypto.hkdfSync('sha256', sharedSecret, Buffer.alloc(0), HKDF_INFO, 32)
    );

    const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function sha256Hex(buffer) {
    return crypto.createHash('sha256').update(buffer).digest('hex');
}
