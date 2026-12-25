const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const os = require('os');
const axios = require('axios');
const admZip = require('adm-zip');
const archiver = require('archiver');
const {
    checkPinWithRateLimit,
    createEcdhKeyPair,
    deriveAesKeyFromEcdh,
    encryptPayload,
    decryptPayload,
    registerPeerSession,
    getPeerSession,
    createTransferToken,
    consumeTransferToken,
    getClassSession,
    verifyClassToken,
    safeExtractZip
} = require('./security');

let server = null;
let serverPort = 48763;
let lastReceivedCode = "";

// État réception Live Correction (Entraide) & Projecteur (côté spectateur/aidant)
let isApplyingRemoteEdit = false;
let virtualStreamDoc = null;
let virtualStreamMode = null; // 'correction' | 'projector' | null
let virtualStreamFilename = "";
let virtualStreamCanEdit = false;
let virtualStreamCanSave = false;
let virtualStreamHostUrl = null;
let virtualStreamToken = null;
let virtualStreamKey = null;
let virtualDocListener = null;
let lastSyncedText = "";
let editDebounce = null;
let pushBackDebounce = null;

let lastReceivedTpPath = null;

// Callbacks d'événements
let professorDetectedCallback = null;
let studentJoinedCallback = null;
let handRaisedCallback = null;
let classEndedCallback = null;
let peerCorrectionEditCallback = null;
let viewerProjectorEditCallback = null;
let receiverSessionStateCallback = null;

// Variables globales Mode Classe
global.isProfessorActive = false;
global.professorName = "";
global.professorSessionId = "";

function normalizeIp(req) {
    return (req.ip || req.socket?.remoteAddress || '')
        .replace('::ffff:', '')
        .replace('::1', '127.0.0.1');
}

function setReceivingFlag(value) {
    isApplyingRemoteEdit = value;
    if (value) setTimeout(() => { isApplyingRemoteEdit = false; }, 350);
}
function getReceivingFlag() { return isApplyingRemoteEdit; }
function getLastReceivedCode() { return lastReceivedCode; }
function getReceiverSession() {
    return virtualStreamMode
        ? { mode: virtualStreamMode, filename: virtualStreamFilename, canEdit: virtualStreamCanEdit, hostUrl: virtualStreamHostUrl }
        : null;
}
function onProfessorDetected(cb) { professorDetectedCallback = cb; }
function onStudentJoined(cb) { studentJoinedCallback = cb; }
function onHandRaised(cb) { handRaisedCallback = cb; }
function onClassEnded(cb) { classEndedCallback = cb; }
function onPeerCorrectionEdit(cb) { peerCorrectionEditCallback = cb; }
function onViewerProjectorEdit(cb) { viewerProjectorEditCallback = cb; }
function onReceiverSessionChange(cb) { receiverSessionStateCallback = cb; }

function notifyReceiverState() {
    if (receiverSessionStateCallback) {
        receiverSessionStateCallback(getReceiverSession());
    }
}

function requireClassAuth(req, res) {
    const token = req.headers['x-omni-class-token'] || req.body?.classToken;
    if (!verifyClassToken(token)) {
        res.status(403).json({ success: false, message: 'Session de classe non autorisée.' });
        return null;
    }
    return getClassSession();
}

async function replaceDocumentText(doc, newText) {
    const editor = vscode.window.visibleTextEditors.find(e => e.document === doc);
    if (!editor) return;
    if (doc.getText() === newText) return;
    const fullRange = new vscode.Range(
        doc.positionAt(0),
        doc.positionAt(doc.getText().length)
    );
    setReceivingFlag(true);
    try {
        await editor.edit(eb => eb.replace(fullRange, newText), {
            undoStopBefore: false,
            undoStopAfter: false
        });
    } catch {}
}

/**
 * Ferme l'onglet virtuel temporaire sans rien sauvegarder sur le disque
 * (sauf si allowSave === true en fin de projection et que l'étudiant choisit d'enregistrer).
 */
async function cleanupActiveStream(options = {}) {
    const { offerSave = false, notifyHost = false } = options;

    if (notifyHost && virtualStreamHostUrl && virtualStreamToken) {
        try {
            const endpoint = virtualStreamMode === 'projector'
                ? '/api/projector/viewer-left'
                : '/api/stream/peer-stop';
            await axios.post(`${virtualStreamHostUrl}${endpoint}`, {
                filename: virtualStreamFilename
            }, {
                timeout: 1500,
                headers: { 'x-omni-stream-token': virtualStreamToken }
            });
        } catch {}
    }

    if (editDebounce) { clearTimeout(editDebounce); editDebounce = null; }
    if (pushBackDebounce) { clearTimeout(pushBackDebounce); pushBackDebounce = null; }
    if (virtualDocListener) { virtualDocListener.dispose(); virtualDocListener = null; }

    const docToClose = virtualStreamDoc;
    const finalContent = docToClose ? docToClose.getText() : lastReceivedCode;
    const finalName = virtualStreamFilename || 'cours-projete.txt';
    const allowSave = offerSave && virtualStreamCanSave && finalContent && finalContent.length > 0;

    virtualStreamDoc = null;
    virtualStreamMode = null;
    virtualStreamFilename = "";
    virtualStreamCanEdit = false;
    virtualStreamCanSave = false;
    virtualStreamHostUrl = null;
    virtualStreamToken = null;
    virtualStreamKey = null;
    lastSyncedText = "";
    isApplyingRemoteEdit = false;

    if (allowSave) {
        const choice = await vscode.window.showInformationMessage(
            `📽️ Projection terminée. Voulez-vous enregistrer "${finalName}" sur votre PC ?`,
            'Enregistrer',
            'Fermer sans enregistrer'
        );
        if (choice === 'Enregistrer') {
            const defaultDir = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || path.join(os.homedir(), 'Downloads');
            const targetUri = await vscode.window.showSaveDialog({
                defaultUri: vscode.Uri.file(path.join(defaultDir, path.basename(finalName))),
                saveLabel: 'Enregistrer le fichier projeté'
            });
            if (targetUri) {
                fs.writeFileSync(targetUri.fsPath, finalContent, 'utf8');
                vscode.window.showInformationMessage(`✅ Enregistré : ${path.basename(targetUri.fsPath)}`);
            }
        }
    }

    // Efface le contenu en mémoire et ferme l'onglet virtuel sans prompt "Save?"
    if (docToClose) {
        try {
            const editor = vscode.window.visibleTextEditors.find(e => e.document === docToClose);
            if (editor) {
                await replaceDocumentText(docToClose, '');
            }
            const tabs = vscode.window.tabGroups.all.flatMap(tg => tg.tabs);
            const virtualTab = tabs.find(t => t.input?.uri?.toString() === docToClose.uri.toString());
            if (virtualTab) {
                await vscode.window.tabGroups.close(virtualTab, true);
            }
        } catch {}
    }

    lastReceivedCode = "";
    notifyReceiverState();
}

async function openVirtualSession({ mode, filename, language, canEdit, canSave, hostUrl, token, aesKey, initialCode = '' }) {
    await cleanupActiveStream({ offerSave: false, notifyHost: false });

    const langId = language || getLanguage(filename);
    const doc = await vscode.workspace.openTextDocument({ content: initialCode, language: langId });
    await vscode.window.showTextDocument(doc, { preview: false });

    virtualStreamDoc = doc;
    virtualStreamMode = mode;
    virtualStreamFilename = filename;
    virtualStreamCanEdit = Boolean(canEdit);
    virtualStreamCanSave = Boolean(canSave);
    virtualStreamHostUrl = hostUrl;
    virtualStreamToken = token;
    virtualStreamKey = aesKey;
    lastSyncedText = initialCode;
    lastReceivedCode = initialCode;

    // Écoute les frappes dans l'onglet virtuel
    virtualDocListener = vscode.workspace.onDidChangeTextDocument(async (event) => {
        if (event.document !== virtualStreamDoc) return;
        if (isApplyingRemoteEdit) return;

        // Mode lecture seule (Projecteur sans la main) : restaure immédiatement
        if (!virtualStreamCanEdit) {
            await replaceDocumentText(virtualStreamDoc, lastSyncedText);
            return;
        }

        // Mode correction / élève ayant la main : renvoie les modifications chiffrées à l'hôte
        const updatedText = event.document.getText();
        if (updatedText === lastSyncedText) return;
        lastSyncedText = updatedText;

        if (pushBackDebounce) clearTimeout(pushBackDebounce);
        pushBackDebounce = setTimeout(async () => {
            if (!virtualStreamHostUrl || !virtualStreamToken || !virtualStreamKey) return;
            try {
                const encrypted = encryptPayload(updatedText, virtualStreamKey);
                const endpoint = virtualStreamMode === 'projector'
                    ? '/api/projector/viewer-edit'
                    : '/api/stream/peer-edit';
                await axios.post(`${virtualStreamHostUrl}${endpoint}`, {
                    filename: virtualStreamFilename,
                    encrypted
                }, {
                    timeout: 2000,
                    headers: { 'x-omni-stream-token': virtualStreamToken }
                });
            } catch {}
        }, 180);
    });

    notifyReceiverState();
}

function startServer(port, callback) {
    if (server) { try { server.close(); } catch (e) {} }
    serverPort = port;
    const app = express();
    app.use(express.json({ limit: '100mb' }));

    // ========== HEALTH / HANDSHAKE ==========
    app.get('/api/ping', (req, res) => {
        res.json({
            app: 'omni-share',
            version: '2.3.0',
            encryption: 'ECDH-P256+AES-256-GCM',
            name: os.hostname(),
            port,
            isProfessor: Boolean(global.isProfessorActive),
            professorName: global.professorName || os.hostname()
        });
    });

    // ========== PARTAGE FICHIERS / DOSSIERS / EXTRAITS (1 -> 1 & 1 -> N) ==========
    app.post('/receive-request', async (req, res) => {
        const senderIp = normalizeIp(req);
        const { senderName, filename, isSnippet, size, itemCount, clientPublicKey } = req.body || {};
        if (!filename) return res.status(400).json({ accepted: false });

        let choice;
        if (isSnippet) {
            choice = await vscode.window.showInformationMessage(`📝 ${senderName} vous envoie un extrait de code.`, "Accepter", "Refuser");
        } else {
            const sizeStr = size > 1024 * 1024 ? `${(size / (1024 * 1024)).toFixed(1)} Mo` : `${(size / 1024).toFixed(0)} Ko`;
            const desc = itemCount > 1 ? `${itemCount} éléments, ${sizeStr}` : sizeStr;
            choice = await vscode.window.showInformationMessage(`📁 ${senderName} vous envoie "${path.basename(filename)}" (${desc}).`, "Accepter", "Refuser");
        }

        if (choice !== "Accepter") {
            return res.json({ accepted: false });
        }

        if (!clientPublicKey) {
            return res.status(400).json({ accepted: false, message: 'Échange de clés requis.' });
        }

        try {
            const pair = createEcdhKeyPair();
            const aesKey = deriveAesKeyFromEcdh(pair.ecdh, clientPublicKey, 'omni-transfer');
            const transferToken = createTransferToken(senderIp, path.basename(filename), Boolean(isSnippet), aesKey);
            return res.json({
                accepted: true,
                transferToken,
                serverPublicKey: pair.publicKeyBase64
            });
        } catch {
            return res.status(400).json({ accepted: false });
        }
    });

    app.post('/receive-content', async (req, res) => {
        const senderIp = normalizeIp(req);
        const token = req.headers['x-omni-transfer-token'] || req.body?.transferToken;
        const auth = consumeTransferToken(token, senderIp);
        if (!auth || !auth.key) {
            return res.status(403).json({ success: false, message: 'Transfert non autorisé ou expiré.' });
        }

        const { filename, encrypted, isSnippet } = req.body || {};
        if (!filename || !encrypted) return res.status(400).json({ success: false });

        let buffer;
        try {
            buffer = decryptPayload(encrypted, auth.key, true);
        } catch {
            return res.status(403).json({ success: false, message: 'Intégrité du transfert invalide.' });
        }

        if (isSnippet || auth.isSnippet) {
            lastReceivedCode = buffer.toString('utf8');
            vscode.window.showInformationMessage("✅ Extrait de code reçu !", "Insérer au curseur").then(sel => {
                if (sel === "Insérer au curseur") insertCodeAtCursor(lastReceivedCode);
            });
            return res.json({ success: true });
        }

        try {
            const targetDir = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || path.join(os.homedir(), 'Downloads');
            const safeName = path.basename(auth.filename || filename);
            if (safeName.endsWith('.zip')) {
                const zip = new admZip(buffer);
                safeExtractZip(zip, targetDir);
            } else {
                fs.writeFileSync(path.join(targetDir, safeName), buffer);
            }
            vscode.commands.executeCommand('workbench.files.action.refreshFilesMetadata');
            vscode.window.showInformationMessage(`✅ "${safeName}" reçu avec succès`);
            return res.json({ success: true });
        } catch (err) {
            return res.status(500).json({ success: false, message: err.message });
        }
    });

    // ========== ENTRAIDE / CORRECTION EN DIRECT (ÉPHÉMÈRE, BIDIRECTIONNEL, CHIFFRÉ) ==========
    app.post('/api/stream/request', async (req, res) => {
        const senderIp = normalizeIp(req);
        const { senderName, senderPort, filename, language, pin, clientPublicKey, initialCode } = req.body || {};

        const pinCheck = checkPinWithRateLimit(senderIp, pin);
        if (!pinCheck.ok) {
            const msg = pinCheck.locked
                ? `Trop d'essais PIN. Réessayez dans ${pinCheck.waitSec}s.`
                : 'PIN incorrect.';
            return res.status(pinCheck.locked ? 429 : 403).json({ success: false, message: msg });
        }

        const choice = await vscode.window.showInformationMessage(
            `🤝 ${senderName} demande votre aide sur "${filename}" (temporaire, rien ne sera enregistré sur votre PC).`,
            "Accepter et aider",
            "Refuser"
        );
        if (choice !== "Accepter et aider") {
            return res.status(403).json({ success: false, message: 'Demande refusée.' });
        }

        if (!clientPublicKey) {
            return res.status(400).json({ success: false, message: 'Clé ECDH requise.' });
        }

        try {
            const pair = createEcdhKeyPair();
            const aesKey = deriveAesKeyFromEcdh(pair.ecdh, clientPublicKey, 'omni-stream');
            const streamToken = registerPeerSession(senderIp, aesKey, 'stream');
            const hostUrl = `http://${senderIp}:${senderPort || serverPort}`;

            await openVirtualSession({
                mode: 'correction',
                filename,
                language,
                canEdit: true,
                canSave: false, // Jamais enregistré sur le PC de l'aidant !
                hostUrl,
                token: streamToken,
                aesKey,
                initialCode: ''
            });

            vscode.window.showInformationMessage(`🤝 Correction en direct sur "${filename}" — vos modifications s'appliquent chez ${senderName}.`);
            return res.json({
                success: true,
                streamToken,
                serverPublicKey: pair.publicKeyBase64
            });
        } catch (err) {
            return res.status(500).json({ success: false, message: err.message });
        }
    });

    app.post('/api/stream/update', async (req, res) => {
        const token = req.headers['x-omni-stream-token'] || req.body?.streamToken;
        const session = getPeerSession(token);
        if (!session) return res.status(403).json({ success: false });

        let code;
        try {
            code = decryptPayload(req.body?.encrypted, session.key, false);
        } catch {
            return res.status(403).json({ success: false });
        }

        res.json({ success: true });
        if (!virtualStreamDoc || code === lastSyncedText) return;
        lastSyncedText = code;
        lastReceivedCode = code;

        if (editDebounce) clearTimeout(editDebounce);
        editDebounce = setTimeout(async () => {
            if (virtualStreamDoc) {
                await replaceDocumentText(virtualStreamDoc, code);
            }
            editDebounce = null;
        }, 120);
    });

    // Reçoit les corrections faites par le camarade aidant -> appliquées sur le fichier réel de l'étudiant hôte
    app.post('/api/stream/peer-edit', async (req, res) => {
        const token = req.headers['x-omni-stream-token'] || req.body?.streamToken;
        if (!peerCorrectionEditCallback) return res.status(404).json({ success: false });
        const ok = await peerCorrectionEditCallback(token, req.body?.encrypted);
        return res.status(ok ? 200 : 403).json({ success: ok });
    });

    // Le camarade aidant met fin à la séance
    app.post('/api/stream/peer-stop', async (req, res) => {
        const token = req.headers['x-omni-stream-token'] || req.body?.streamToken;
        if (peerCorrectionEditCallback) {
            await peerCorrectionEditCallback(token, null, true);
        }
        res.json({ success: true });
    });

    app.post('/api/stream/stop-notify', async (req, res) => {
        const token = req.headers['x-omni-stream-token'] || req.body?.streamToken;
        if (!getPeerSession(token)) return res.status(403).json({ success: false });
        res.json({ success: true });
        await cleanupActiveStream({ offerSave: false, notifyHost: false });
        vscode.window.showInformationMessage("⏹️ Séance de correction terminée (onglet temporaire fermé).");
    });

    // ========== MODE PROJECTEUR (1 -> N, LECTURE SEULE + DONNER LA MAIN + SAUVEGARDE OPTIONNELLE) ==========
    app.post('/api/projector/invite', async (req, res) => {
        const senderIp = normalizeIp(req);
        const { presenterName, presenterPort, filename, language, allowSave, clientPublicKey, isClassSession } = req.body || {};

        // Si le présentateur est le prof d'une session déjà rejointe, on vérifie le jeton classe (zéro friction !)
        let autoAccept = false;
        if (isClassSession) {
            const classToken = req.headers['x-omni-class-token'];
            if (verifyClassToken(classToken)) {
                autoAccept = true;
            }
        }

        if (!autoAccept) {
            const choice = await vscode.window.showInformationMessage(
                `📽️ ${presenterName} projette "${filename}" en direct sur votre écran.`,
                "Afficher la projection",
                "Ignorer"
            );
            if (choice !== "Afficher la projection") {
                return res.json({ accepted: false });
            }
        }

        if (!clientPublicKey) {
            return res.status(400).json({ accepted: false });
        }

        try {
            const pair = createEcdhKeyPair();
            const aesKey = deriveAesKeyFromEcdh(pair.ecdh, clientPublicKey, 'omni-projector');
            const streamToken = registerPeerSession(senderIp, aesKey, 'projector');
            const hostUrl = `http://${senderIp}:${presenterPort || serverPort}`;

            await openVirtualSession({
                mode: 'projector',
                filename,
                language,
                canEdit: false, // Lecture seule par défaut
                canSave: Boolean(allowSave),
                hostUrl,
                token: streamToken,
                aesKey,
                initialCode: ''
            });

            vscode.window.showInformationMessage(`📽️ Projection de ${presenterName} : "${filename}" (lecture seule).`);
            return res.json({
                accepted: true,
                streamToken,
                serverPublicKey: pair.publicKeyBase64
            });
        } catch (err) {
            return res.status(500).json({ accepted: false, message: err.message });
        }
    });

    app.post('/api/projector/update', async (req, res) => {
        const token = req.headers['x-omni-stream-token'];
        const session = getPeerSession(token);
        if (!session || session.role !== 'projector') return res.status(403).json({ success: false });

        let code;
        try {
            code = decryptPayload(req.body?.encrypted, session.key, false);
        } catch {
            return res.status(403).json({ success: false });
        }

        res.json({ success: true });
        if (!virtualStreamDoc || code === lastSyncedText) return;
        lastSyncedText = code;
        lastReceivedCode = code;

        if (editDebounce) clearTimeout(editDebounce);
        editDebounce = setTimeout(async () => {
            if (virtualStreamDoc) {
                await replaceDocumentText(virtualStreamDoc, code);
            }
            editDebounce = null;
        }, 120);
    });

    // Le prof donne ou reprend la main à cet élève sur le code projeté
    app.post('/api/projector/control', (req, res) => {
        const token = req.headers['x-omni-stream-token'];
        const session = getPeerSession(token);
        if (!session || session.role !== 'projector') return res.status(403).json({ success: false });

        const canEdit = Boolean(req.body?.canEdit);
        virtualStreamCanEdit = canEdit;
        notifyReceiverState();
        if (canEdit) {
            vscode.window.showInformationMessage("✋ Vous avez la main sur le code projeté ! Vos modifications apparaissent en direct pour toute la classe.");
        } else {
            vscode.window.showInformationMessage("🔒 Le professeur a repris la main (retour en lecture seule).");
        }
        res.json({ success: true });
    });

    // Côté présentateur : reçoit l'édition de l'élève qui a la main
    app.post('/api/projector/viewer-edit', async (req, res) => {
        const token = req.headers['x-omni-stream-token'];
        if (!viewerProjectorEditCallback) return res.status(404).json({ success: false });
        const ok = await viewerProjectorEditCallback(token, req.body?.encrypted);
        return res.status(ok ? 200 : 403).json({ success: ok });
    });

    app.post('/api/projector/viewer-left', (req, res) => {
        res.json({ success: true });
    });

    app.post('/api/projector/stop', async (req, res) => {
        const token = req.headers['x-omni-stream-token'];
        const session = getPeerSession(token);
        if (!session || session.role !== 'projector') return res.status(403).json({ success: false });

        const allowSave = typeof req.body?.allowSave === 'boolean' ? req.body.allowSave : virtualStreamCanSave;
        virtualStreamCanSave = allowSave;
        res.json({ success: true });
        await cleanupActiveStream({ offerSave: allowSave, notifyHost: false });
    });

    // ========== V2 : MODE CLASSE AUTHENTIFIÉ & CHIFFRÉ ==========
    app.get('/api/class/professor/status', (req, res) => {
        res.json({
            hasActiveProfessor: Boolean(global.isProfessorActive),
            professorName: global.professorName || "",
            sessionId: global.professorSessionId || ""
        });
    });

    app.post('/api/class/professor/announce', (req, res) => {
        const { professorName, sessionId, professorBaseUrl } = req.body || {};
        const senderIp = normalizeIp(req);
        const resolvedUrl = professorBaseUrl || `http://${senderIp}:${port}`;
        if (professorDetectedCallback) {
            professorDetectedCallback({ name: professorName, sessionId, baseUrl: resolvedUrl });
        }
        res.json({ success: true });
    });

    app.post('/api/class/verify-pin', (req, res) => {
        const senderIp = normalizeIp(req);
        const { pin, studentName, studentPort, clientPublicKey } = req.body || {};
        if (!global.isProfessorActive) {
            return res.status(403).json({ valid: false, message: 'Aucun cours actif.' });
        }

        const pinCheck = checkPinWithRateLimit(senderIp, pin);
        if (!pinCheck.ok) {
            const msg = pinCheck.locked
                ? `Trop d'essais PIN. Réessayez dans ${pinCheck.waitSec}s.`
                : 'PIN incorrect.';
            return res.status(pinCheck.locked ? 429 : 403).json({ valid: false, message: msg });
        }

        const classSession = getClassSession();
        if (!classSession || !clientPublicKey) {
            return res.status(400).json({ valid: false, message: 'Handshake sécurisé requis.' });
        }

        try {
            const pair = createEcdhKeyPair();
            const wrapKey = deriveAesKeyFromEcdh(pair.ecdh, clientPublicKey, 'omni-class-join');
            const encryptedCredentials = encryptPayload(JSON.stringify({
                classToken: classSession.token,
                classKeyBase64: classSession.keyBase64
            }), wrapKey);

            if (studentJoinedCallback) {
                studentJoinedCallback({
                    name: studentName || senderIp,
                    ip: senderIp,
                    baseUrl: `http://${senderIp}:${studentPort || port}`,
                    joinedAt: Date.now()
                });
            }

            return res.json({
                valid: true,
                serverPublicKey: pair.publicKeyBase64,
                encryptedCredentials
            });
        } catch (err) {
            return res.status(500).json({ valid: false, message: err.message });
        }
    });

    app.post('/api/class/lock', async (req, res) => {
        if (!requireClassAuth(req, res)) return;
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        vscode.window.showInformationMessage("🔒 Le cours commence. En attente du professeur.");
        res.json({ success: true });
    });

    app.post('/api/class/unlock', (req, res) => {
        if (!requireClassAuth(req, res)) return;
        vscode.window.showInformationMessage("🔓 Le professeur vous a donné la main !");
        res.json({ success: true });
    });

    app.post('/api/class/professor/end', (req, res) => {
        if (!requireClassAuth(req, res)) return;
        if (classEndedCallback) classEndedCallback();
        vscode.window.showWarningMessage("🏠 Le professeur a terminé le cours.");
        res.json({ success: true });
    });

    app.post('/api/class/tp/distribute', async (req, res) => {
        const session = requireClassAuth(req, res);
        if (!session) return;

        const { tpName, encrypted } = req.body || {};
        if (!tpName || !encrypted) return res.status(400).json({ success: false });

        try {
            const buffer = decryptPayload(encrypted, session.key, true);
            const targetDir = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || path.join(os.homedir(), 'Omni-Share-Sessions');
            const zip = new admZip(buffer);
            safeExtractZip(zip, targetDir);
            lastReceivedTpPath = path.join(targetDir, path.basename(tpName));
            vscode.window.showInformationMessage(`📝 Devoir / TP "${path.basename(tpName)}" reçu.`);
            vscode.commands.executeCommand('workbench.files.action.refreshFilesMetadata');
            res.json({ success: true });
        } catch (err) {
            res.status(500).json({ success: false, error: err.message });
        }
    });

    app.post('/api/class/tp/collect', (req, res) => {
        const session = requireClassAuth(req, res);
        if (!session) return;

        const targetDir = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || path.join(os.homedir(), 'Omni-Share-Sessions');
        if (!fs.existsSync(targetDir)) {
            return res.status(404).json({ success: false, message: 'Aucun dossier de travail trouvé.' });
        }

        const archive = archiver('zip', { zlib: { level: 9 } });
        const buffers = [];
        archive.on('data', d => buffers.push(d));
        archive.on('error', err => res.status(500).json({ success: false, error: err.message }));
        archive.on('end', () => {
            const zipBuffer = Buffer.concat(buffers);
            const encrypted = encryptPayload(zipBuffer, session.key);
            res.json({ success: true, encrypted });
        });
        archive.directory(targetDir, false);
        archive.finalize();
    });

    app.post('/api/class/tp/stop', async (req, res) => {
        if (!requireClassAuth(req, res)) return;
        const { action } = req.body || {};
        if (action === 'delete' && lastReceivedTpPath && fs.existsSync(lastReceivedTpPath)) {
            try {
                fs.rmSync(lastReceivedTpPath, { recursive: true, force: true });
                vscode.commands.executeCommand('workbench.files.action.refreshFilesMetadata');
                vscode.window.showInformationMessage("🗑️ Les fichiers du TP ont été supprimés par le professeur.");
            } catch {}
        } else {
            vscode.window.showInformationMessage("📁 Le TP est clôturé (vos fichiers sont conservés).");
        }
        lastReceivedTpPath = null;
        res.json({ success: true });
    });

    app.post('/api/class/handraise', (req, res) => {
        if (!requireClassAuth(req, res)) return;
        const { studentName, message } = req.body || {};
        const senderIp = normalizeIp(req);
        const name = studentName || senderIp;
        if (handRaisedCallback) {
            handRaisedCallback({
                id: `${name}-${Date.now()}`,
                studentName: name,
                ip: senderIp,
                message: message || '',
                timestamp: Date.now()
            });
        }
        vscode.window.showInformationMessage(`✋ ${name} a levé la main !`);
        res.json({ success: true });
    });

    server = http.createServer(app);
    server.on('error', (err) => {
        if (callback) callback(err);
    });
    server.listen(port, '0.0.0.0', () => {
        console.log(`🌐 Omni-Share V2.3 - Port ${port}`);
        if (callback) callback(null);
    });
}

function getLanguage(filename) {
    const map = { '.js': 'javascript', '.ts': 'typescript', '.html': 'html', '.css': 'css', '.py': 'python', '.json': 'json', '.md': 'markdown', '.txt': 'plaintext', '.java': 'java', '.cpp': 'cpp', '.c': 'c', '.php': 'php' };
    return map[path.extname(filename || '').toLowerCase()] || 'plaintext';
}

function insertCodeAtCursor(code) {
    const editor = vscode.window.activeTextEditor;
    if (editor && code) editor.edit(eb => eb.insert(editor.selection.active, code));
}

function stopServer() {
    if (server) {
        cleanupActiveStream({ offerSave: false, notifyHost: false });
        server.close();
        server = null;
    }
}

module.exports = {
    startServer,
    stopServer,
    insertCodeAtCursor,
    setReceivingFlag,
    getReceivingFlag,
    getLastReceivedCode,
    getReceiverSession,
    cleanupActiveStream,
    onProfessorDetected,
    onStudentJoined,
    onHandRaised,
    onClassEnded,
    onPeerCorrectionEdit,
    onViewerProjectorEdit,
    onReceiverSessionChange
};
