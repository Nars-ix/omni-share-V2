/**
 * Couche de sécurité Omni-Share Offline :
 * - Chiffrement bout-en-bout AES-256-GCM avec échange de clés ECDH (P-256)
 * - Protection anti-brute-force sur le PIN (rate limiting par IP)
 * - Jetons de transfert à usage unique (bloque /receive-content non autorisé)
 * - Jetons de session de classe signés (empêche un élève de lancer tp/collect ou lock)
 * - Protection anti-Zip-Slip lors de l'extraction d'archives .zip
 * - Hachage scrypt du code administrateur professeur
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const approvedPeers = new Set();
const pinAttempts = new Map(); // ip -> { count, lockedUntil }
const pendingTransfers = new Map(); // token -> { ip, filename, isSnippet, expiresAt }
const peerSessionKeys = new Map(); // token -> { key: Buffer, peerIp, role, createdAt }

let localPin = null;
let classSessionToken = null; // Jeton actif pour la session de classe (côté prof ou côté élève)
let classSessionKey = null;   // Clé AES-256 de la classe (32 bytes)

const MAX_PIN_ATTEMPTS = 5;
const LOCKOUT_MS = 60 * 1000;
const TRANSFER_TTL_MS = 90 * 1000;

// ==================== PIN & ANTI-BRUTE-FORCE ====================

function getPin() {
    if (!localPin) {
        localPin = String(crypto.randomInt(1000, 10000));
    }
    return localPin;
}

function clearPin() {
    localPin = null;
}

function checkPinWithRateLimit(ip, candidatePin) {
    const key = String(ip || 'unknown');
    const now = Date.now();
    const record = pinAttempts.get(key) || { count: 0, lockedUntil: 0 };

    if (record.lockedUntil > now) {
        const waitSec = Math.ceil((record.lockedUntil - now) / 1000);
        return { ok: false, locked: true, waitSec };
    }

    const expected = Buffer.from(String(getPin()), 'utf8');
    const given = Buffer.from(String(candidatePin || ''), 'utf8');
    const valid = expected.length === given.length && crypto.timingSafeEqual(expected, given);

    if (valid) {
        pinAttempts.delete(key);
        return { ok: true, locked: false };
    }

    record.count += 1;
    if (record.count >= MAX_PIN_ATTEMPTS) {
        record.lockedUntil = now + LOCKOUT_MS;
        record.count = 0;
    }
    pinAttempts.set(key, record);
    return { ok: false, locked: record.lockedUntil > now, waitSec: Math.ceil(LOCKOUT_MS / 1000) };
}

// ==================== CHIFFREMENT AES-256-GCM + ECDH ====================

function createEcdhKeyPair() {
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.generateKeys();
    return {
        ecdh,
        publicKeyBase64: ecdh.getPublicKey('base64')
    };
}

function deriveAesKeyFromEcdh(ecdh, remotePublicKeyBase64, salt = 'omni-share-v2-e2e') {
    const secret = ecdh.computeSecret(Buffer.from(remotePublicKeyBase64, 'base64'));
    return crypto.hkdfSync('sha256', secret, Buffer.from(salt, 'utf8'), Buffer.from('aes-256-gcm', 'utf8'), 32);
}

function encryptPayload(plaintext, keyBuffer) {
    const key = Buffer.isBuffer(keyBuffer) ? keyBuffer : Buffer.from(keyBuffer);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const input = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(String(plaintext), 'utf8');
    const encrypted = Buffer.concat([cipher.update(input), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
        alg: 'AES-256-GCM',
        iv: iv.toString('base64'),
        tag: tag.toString('base64'),
        ciphertext: encrypted.toString('base64')
    };
}

function decryptPayload(envelope, keyBuffer, asBuffer = false) {
    if (!envelope || !envelope.iv || !envelope.tag || !envelope.ciphertext) {
        throw new Error('Enveloppe chiffrée invalide.');
    }
    const key = Buffer.isBuffer(keyBuffer) ? keyBuffer : Buffer.from(keyBuffer);
    const iv = Buffer.from(envelope.iv, 'base64');
    const tag = Buffer.from(envelope.tag, 'base64');
    const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return asBuffer ? plain : plain.toString('utf8');
}

// ==================== JETONS DE SESSION & TRANSFERT ====================

function registerPeerSession(peerIp, aesKeyBuffer, role = 'peer') {
    const token = crypto.randomBytes(24).toString('hex');
    peerSessionKeys.set(token, {
        key: Buffer.from(aesKeyBuffer),
        peerIp,
        role,
        createdAt: Date.now()
    });
    return token;
}

function getPeerSession(token) {
    if (!token) return null;
    return peerSessionKeys.get(token) || null;
}

function createTransferToken(ip, filename, isSnippet, aesKeyBuffer = null) {
    pruneExpiredTransfers();
    const token = crypto.randomBytes(24).toString('hex');
    pendingTransfers.set(token, {
        ip,
        filename,
        isSnippet: Boolean(isSnippet),
        key: aesKeyBuffer ? Buffer.from(aesKeyBuffer) : null,
        expiresAt: Date.now() + TRANSFER_TTL_MS
    });
    return token;
}

function consumeTransferToken(token, ip) {
    pruneExpiredTransfers();
    if (!token || !pendingTransfers.has(token)) return null;
    const entry = pendingTransfers.get(token);
    if (entry.ip && ip && entry.ip !== ip) return null;
    pendingTransfers.delete(token); // Usage unique strict
    return entry;
}

function pruneExpiredTransfers() {
    const now = Date.now();
    for (const [k, v] of pendingTransfers.entries()) {
        if (v.expiresAt <= now) pendingTransfers.delete(k);
    }
}

// ==================== SESSION CLASSE AUTHENTIFIÉE ====================

function createClassSession() {
    classSessionToken = crypto.randomBytes(24).toString('hex');
    classSessionKey = crypto.randomBytes(32);
    return {
        token: classSessionToken,
        keyBase64: classSessionKey.toString('base64')
    };
}

function setClassSession(token, keyBase64) {
    classSessionToken = token || null;
    classSessionKey = keyBase64 ? Buffer.from(keyBase64, 'base64') : null;
}

function getClassSession() {
    if (!classSessionToken || !classSessionKey) return null;
    return {
        token: classSessionToken,
        key: classSessionKey,
        keyBase64: classSessionKey.toString('base64')
    };
}

function verifyClassToken(candidateToken) {
    if (!classSessionToken || !candidateToken) return false;
    const a = Buffer.from(String(classSessionToken), 'utf8');
    const b = Buffer.from(String(candidateToken), 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function clearClassSession() {
    classSessionToken = null;
    classSessionKey = null;
}

// ==================== ANTI-ZIP-SLIP ====================

function safeExtractZip(admZipInstance, targetDir) {
    const resolvedRoot = path.resolve(targetDir);
    if (!fs.existsSync(resolvedRoot)) {
        fs.mkdirSync(resolvedRoot, { recursive: true });
    }

    const entries = admZipInstance.getEntries();
    for (const entry of entries) {
        const entryName = entry.entryName.replace(/\\/g, '/');
        const destPath = path.resolve(resolvedRoot, entryName);
        if (destPath !== resolvedRoot && !destPath.startsWith(resolvedRoot + path.sep)) {
            throw new Error(`Archive rejetée (tentative Zip Slip détectée) : ${entry.entryName}`);
        }
    }

    for (const entry of entries) {
        const entryName = entry.entryName.replace(/\\/g, '/');
        const destPath = path.resolve(resolvedRoot, entryName);
        if (entry.isDirectory) {
            fs.mkdirSync(destPath, { recursive: true });
        } else {
            fs.mkdirSync(path.dirname(destPath), { recursive: true });
            fs.writeFileSync(destPath, entry.getData());
        }
    }
}

// ==================== HACHAGE CODE ADMIN (SCRYPT) ====================

function hashSecret(plain) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(String(plain), salt, 32).toString('hex');
    return `${salt}:${hash}`;
}

function verifySecret(plain, storedHash) {
    if (!storedHash || !storedHash.includes(':')) return false;
    const [salt, keyHex] = storedHash.split(':');
    const derived = crypto.scryptSync(String(plain || ''), salt, 32);
    const expected = Buffer.from(keyHex, 'hex');
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

// ==================== PAIRS APPROUVÉS ====================

function isPeerApproved(ip) { return approvedPeers.has(ip); }
function approvePeer(ip) { approvedPeers.add(ip); }
function revokePeer(ip) { approvedPeers.delete(ip); }
function resetSessions() {
    approvedPeers.clear();
    pendingTransfers.clear();
    peerSessionKeys.clear();
    pinAttempts.clear();
    clearClassSession();
    clearPin();
}
function getApprovedPeers() { return Array.from(approvedPeers); }

module.exports = {
    getPin,
    clearPin,
    checkPinWithRateLimit,
    createEcdhKeyPair,
    deriveAesKeyFromEcdh,
    encryptPayload,
    decryptPayload,
    registerPeerSession,
    getPeerSession,
    createTransferToken,
    consumeTransferToken,
    createClassSession,
    setClassSession,
    getClassSession,
    verifyClassToken,
    clearClassSession,
    safeExtractZip,
    hashSecret,
    verifySecret,
    isPeerApproved,
    approvePeer,
    revokePeer,
    resetSessions,
    getApprovedPeers
};
