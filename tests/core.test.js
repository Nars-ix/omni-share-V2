const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

const hotspot = require('../src/core/hotspotManager');
const discovery = require('../src/core/discovery');
const security = require('../src/core/security');

test('generateCredentials creates valid SSID and 8-char WPA2 passphrase', () => {
    const creds = hotspot.generateCredentials('Omni-Class');
    assert.match(creds.ssid, /^Omni-Class-[0-9A-F]{4}$/);
    assert.equal(creds.passphrase.length, 8);
});

test('computeBroadcast calculates accurate subnet broadcast addresses', () => {
    assert.equal(hotspot.computeBroadcast('192.168.137.1', '255.255.255.0'), '192.168.137.255');
    assert.equal(hotspot.computeBroadcast('10.42.0.1', '255.255.255.0'), '10.42.0.255');
    assert.equal(hotspot.computeBroadcast('169.254.12.34', '255.255.0.0'), '169.254.255.255');
});

test('getWifiQrPayload formats standard WPA Wi-Fi QR string', () => {
    const payload = hotspot.getWifiQrPayload('Omni-Class-AB12', 'PASS1234');
    assert.equal(payload, 'WIFI:T:WPA;S:Omni-Class-AB12;P:PASS1234;;');
});

test('detectCapabilities returns structured cross-platform descriptor', async () => {
    const caps = await hotspot.detectCapabilities();
    assert.ok(caps.platform);
    assert.ok(caps.platformLabel);
    assert.ok(typeof caps.canAutoCreateHotspot === 'boolean');
    assert.ok(Array.isArray(caps.interfaces));
});

test('discovery getBroadcastTargets includes global and subnet broadcasts', () => {
    const targets = discovery.getBroadcastTargets();
    assert.ok(targets.includes('255.255.255.255'));
});

test('ECDH + AES-256-GCM encrypts, decrypts, and rejects tampered ciphertext', () => {
    const alice = security.createEcdhKeyPair();
    const bob = security.createEcdhKeyPair();

    const keyA = security.deriveAesKeyFromEcdh(alice.ecdh, bob.publicKeyBase64, 'test-salt');
    const keyB = security.deriveAesKeyFromEcdh(bob.ecdh, alice.publicKeyBase64, 'test-salt');

    const secretText = 'Code confidentiel du TP #42 — Narcisse';
    const env = security.encryptPayload(secretText, keyA);
    assert.equal(env.alg, 'AES-256-GCM');
    assert.notEqual(env.ciphertext, Buffer.from(secretText).toString('base64'));
    assert.equal(security.decryptPayload(env, keyB, false), secretText);

    // Altération détectée par GCM AuthTag
    const tampered = { ...env, ciphertext: Buffer.from('corrupted').toString('base64') };
    assert.throws(() => security.decryptPayload(tampered, keyB, false));
});

test('single-use transfer token enforces IP match and single consumption', () => {
    const token = security.createTransferToken('192.168.137.10', 'tp.zip', false, Buffer.alloc(32, 7));
    assert.equal(security.consumeTransferToken(token, '192.168.137.99'), null);
    const valid = security.consumeTransferToken(token, '192.168.137.10');
    assert.ok(valid);
    assert.equal(valid.filename, 'tp.zip');
    // Deuxième utilisation bloquée
    assert.equal(security.consumeTransferToken(token, '192.168.137.10'), null);
});

test('PIN rate limiter locks out after 5 wrong attempts', () => {
    security.resetSessions();
    const pin = security.getPin();
    assert.match(pin, /^\d{4}$/);
    const wrongPin = pin === '0000' ? '9999' : '0000';
    for (let i = 0; i < 4; i++) {
        const res = security.checkPinWithRateLimit('10.0.0.5', wrongPin);
        assert.equal(res.ok, false);
        assert.equal(res.locked, false);
    }
    const fifth = security.checkPinWithRateLimit('10.0.0.5', wrongPin);
    assert.equal(fifth.ok, false);
    assert.equal(fifth.locked, true);
    // Même le bon PIN est bloqué pendant le lockout
    const blocked = security.checkPinWithRateLimit('10.0.0.5', pin);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.locked, true);
});

test('safeExtractZip rejects Zip Slip traversal archives', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-zip-test-'));
    try {
        const maliciousZipMock = {
            getEntries: () => [{
                entryName: '../../evil.txt',
                isDirectory: false,
                getData: () => Buffer.from('pwned')
            }]
        };
        assert.throws(() => security.safeExtractZip(maliciousZipMock, tmpDir), /Zip Slip/);

        const safeZip = new AdmZip();
        safeZip.addFile('subdir/hello.txt', Buffer.from('bonjour'));
        security.safeExtractZip(safeZip, tmpDir);
        assert.equal(fs.readFileSync(path.join(tmpDir, 'subdir', 'hello.txt'), 'utf8'), 'bonjour');
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('scrypt secret hashing and class session token verification work accurately', () => {
    const hash = security.hashSecret('MonSuperCodeProf2026');
    assert.equal(security.verifySecret('MonSuperCodeProf2026', hash), true);
    assert.equal(security.verifySecret('MauvaisCode', hash), false);

    const cs = security.createClassSession();
    assert.equal(security.verifyClassToken(cs.token), true);
    assert.equal(security.verifyClassToken('faux-token'), false);
    security.clearClassSession();
    assert.equal(security.verifyClassToken(cs.token), false);
});
