/**
 * Deux modes collaboratifs simples et naturels :
 * 1. Entraide / Correction en direct (1 <-> 1) :
 *    Le camarade corrige dans un onglet temporaire en mémoire, les corrections s'appliquent
 *    sur le vrai fichier de l'étudiant, puis tout disparaît chez le camarade à la fin.
 * 2. Projecteur (1 -> N) :
 *    Diffuse l'éditeur actif sur tous les VS Code de la salle (lecture seule par défaut),
 *    avec possibilité de donner/reprendre la main à un élève en direct et option d'enregistrement à la fin.
 */

const vscode = require('vscode');
const axios = require('axios');
const path = require('path');
const os = require('os');
const {
    approvePeer,
    createEcdhKeyPair,
    deriveAesKeyFromEcdh,
    encryptPayload,
    decryptPayload,
    getClassSession
} = require('../core/security');

// État Entraide (1 <-> 1)
let correctionSession = null; // { editor, doc, filename, targetPeer, token, key, listener, lastSent, debounce }

// État Projecteur (1 -> N)
let projectorSession = null; // { editor, doc, filename, allowSave, viewers: Map<baseUrl, { peer, token, key }>, activeControllerBaseUrl, listener, lastSent, debounce }

let stateChangeCallback = null;
function onLiveStateChange(cb) { stateChangeCallback = cb; }
function emitLiveState() {
    if (stateChangeCallback) stateChangeCallback(getLiveState());
}

function getLiveState() {
    return {
        isCorrecting: Boolean(correctionSession),
        correctionPeer: correctionSession?.targetPeer?.name || null,
        correctionFile: correctionSession?.filename || null,
        isProjecting: Boolean(projectorSession),
        projectorFile: projectorSession?.filename || null,
        projectorViewerCount: projectorSession ? projectorSession.viewers.size : 0,
        projectorAllowSave: Boolean(projectorSession?.allowSave),
        activeControllerName: projectorSession?.activeControllerBaseUrl
            ? projectorSession.viewers.get(projectorSession.activeControllerBaseUrl)?.peer?.name || null
            : null,
        activeControllerBaseUrl: projectorSession?.activeControllerBaseUrl || null
    };
}

async function applyRemoteTextToHostEditor(doc, newText) {
    const network = require('../core/network');
    const editor = vscode.window.visibleTextEditors.find(e => e.document === doc);
    if (!editor || doc.getText() === newText) return;
    const fullRange = new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length));
    network.setReceivingFlag(true);
    try {
        await editor.edit(eb => eb.replace(fullRange, newText), {
            undoStopBefore: false,
            undoStopAfter: false
        });
    } catch {}
}

// ==================== 1. ENTRAIDE / CORRECTION EN DIRECT ====================

async function startCorrection(targetPeer, localPort) {
    await stopCorrection(true);

    const editor = vscode.window.activeTextEditor;
    if (!editor) {
        vscode.window.showWarningMessage("⚠️ Ouvrez le fichier sur lequel vous voulez de l'aide.");
        return false;
    }

    const filename = path.basename(editor.document.fileName || 'code.txt');
    const language = editor.document.languageId;
    const pinCode = await vscode.window.showInputBox({
        prompt: `Entrez le code PIN affiché sur le VS Code de ${targetPeer.name}`,
        placeHolder: "PIN à 4 chiffres",
        ignoreFocusOut: true,
        validateInput: v => /^\d{4}$/.test(v) ? null : "4 chiffres requis"
    });
    if (!pinCode) return false;

    try {
        const pair = createEcdhKeyPair();
        const response = await axios.post(`${targetPeer.baseUrl}/api/stream/request`, {
            senderName: os.hostname(),
            senderPort: localPort,
            filename,
            language,
            pin: pinCode,
            clientPublicKey: pair.publicKeyBase64
        }, { timeout: 20000 });

        if (!response.data.success || !response.data.streamToken || !response.data.serverPublicKey) {
            throw new Error(response.data.message || "Demande refusée");
        }

        const aesKey = deriveAesKeyFromEcdh(pair.ecdh, response.data.serverPublicKey, 'omni-stream');
        const token = response.data.streamToken;
        approvePeer(targetPeer.ip || targetPeer.baseUrl);

        correctionSession = {
            editor,
            doc: editor.document,
            filename,
            targetPeer,
            token,
            key: aesKey,
            lastSent: '',
            debounce: null,
            listener: null
        };

        const network = require('../core/network');
        network.onPeerCorrectionEdit(async (incomingToken, encrypted, isStop = false) => {
            if (!correctionSession || incomingToken !== correctionSession.token) return false;
            if (isStop) {
                vscode.window.showInformationMessage(`🤝 ${correctionSession.targetPeer.name} a terminé la correction.`);
                await stopCorrection(true);
                return true;
            }
            try {
                const updatedCode = decryptPayload(encrypted, correctionSession.key, false);
                correctionSession.lastSent = updatedCode;
                await applyRemoteTextToHostEditor(correctionSession.doc, updatedCode);
                return true;
            } catch {
                return false;
            }
        });

        const pushToHelper = (text) => {
            if (!correctionSession || text === correctionSession.lastSent) return;
            correctionSession.lastSent = text;
            const encrypted = encryptPayload(text, correctionSession.key);
            axios.post(`${correctionSession.targetPeer.baseUrl}/api/stream/update`, {
                encrypted,
                filename: correctionSession.filename
            }, {
                timeout: 2000,
                headers: { 'x-omni-stream-token': correctionSession.token }
            }).catch(() => {});
        };

        // Envoi initial
        setTimeout(() => {
            if (correctionSession) pushToHelper(correctionSession.doc.getText());
        }, 350);

        correctionSession.listener = vscode.workspace.onDidChangeTextDocument((event) => {
            if (!correctionSession || event.document !== correctionSession.doc) return;
            if (network.getReceivingFlag()) return;
            if (correctionSession.debounce) clearTimeout(correctionSession.debounce);
            correctionSession.debounce = setTimeout(() => {
                if (correctionSession) pushToHelper(event.document.getText());
            }, 150);
        });

        vscode.commands.executeCommand('setContext', 'omni:isLiveStreaming', true);
        emitLiveState();
        vscode.window.showInformationMessage(`🤝 ${targetPeer.name} peut maintenant corriger "${filename}" en direct.`);
        return true;
    } catch (err) {
        const msg = err.response?.data?.message || err.message;
        vscode.window.showErrorMessage(`❌ Impossible de démarrer la correction : ${msg}`);
        await stopCorrection(true);
        return false;
    }
}

async function stopCorrection(silent = false) {
    if (!correctionSession) return;
    const sess = correctionSession;
    correctionSession = null;

    if (sess.debounce) clearTimeout(sess.debounce);
    if (sess.listener) sess.listener.dispose();

    try {
        await axios.post(`${sess.targetPeer.baseUrl}/api/stream/stop-notify`, {
            filename: sess.filename
        }, {
            timeout: 2000,
            headers: { 'x-omni-stream-token': sess.token }
        });
    } catch {}

    vscode.commands.executeCommand('setContext', 'omni:isLiveStreaming', false);
    emitLiveState();
    if (!silent) {
        vscode.window.showInformationMessage("⏹️ Correction en direct terminée. L'onglet temporaire chez votre camarade a été fermé.");
    }
}

// ==================== 2. MODE PROJECTEUR (1 -> N) ====================

async function startProjector(peers, localPort, options = {}) {
    await stopProjector(true);

    const editor = vscode.window.activeTextEditor;
    if (!editor) {
        vscode.window.showWarningMessage("⚠️ Ouvrez d'abord le fichier de code à projeter.");
        return false;
    }
    if (!peers || peers.length === 0) {
        vscode.window.showWarningMessage("📡 Aucun appareil connecté sur le réseau pour recevoir la projection.");
        return false;
    }

    let allowSave = options.allowSave;
    if (typeof allowSave !== 'boolean') {
        const savePick = await vscode.window.showQuickPick([
            { label: '💾 Oui, autoriser l\'enregistrement à la fin', value: true },
            { label: '🔒 Non, projection temporaire uniquement', value: false }
        ], { placeHolder: 'À la fin de la projection, les spectateurs pourront-ils enregistrer le fichier ?' });
        if (!savePick) return false;
        allowSave = savePick.value;
    }

    const filename = path.basename(editor.document.fileName || 'projection.txt');
    const language = editor.document.languageId;
    const classSession = options.isClassSession ? getClassSession() : null;
    const viewers = new Map();

    await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: `Lancement de la projection "${filename}" vers ${peers.length} écran(s)…`
    }, async () => {
        await Promise.all(peers.map(async (peer) => {
            try {
                const pair = createEcdhKeyPair();
                const headers = classSession ? { 'x-omni-class-token': classSession.token } : {};
                const res = await axios.post(`${peer.baseUrl}/api/projector/invite`, {
                    presenterName: os.hostname(),
                    presenterPort: localPort,
                    filename,
                    language,
                    allowSave,
                    isClassSession: Boolean(classSession),
                    clientPublicKey: pair.publicKeyBase64
                }, { timeout: 20000, headers });

                if (res.data?.accepted && res.data.streamToken && res.data.serverPublicKey) {
                    const aesKey = deriveAesKeyFromEcdh(pair.ecdh, res.data.serverPublicKey, 'omni-projector');
                    viewers.set(peer.baseUrl, { peer, token: res.data.streamToken, key: aesKey });
                }
            } catch {}
        }));
    });

    if (viewers.size === 0) {
        vscode.window.showWarningMessage("Aucun écran n'a rejoint la projection.");
        return false;
    }

    projectorSession = {
        editor,
        doc: editor.document,
        filename,
        allowSave,
        viewers,
        activeControllerBaseUrl: null,
        lastSent: '',
        debounce: null,
        listener: null
    };

    const broadcastToViewers = (text, excludeBaseUrl = null) => {
        if (!projectorSession) return;
        projectorSession.lastSent = text;
        for (const [baseUrl, viewer] of projectorSession.viewers.entries()) {
            if (excludeBaseUrl && baseUrl === excludeBaseUrl) continue;
            const encrypted = encryptPayload(text, viewer.key);
            axios.post(`${baseUrl}/api/projector/update`, {
                encrypted,
                filename: projectorSession.filename
            }, {
                timeout: 2000,
                headers: { 'x-omni-stream-token': viewer.token }
            }).catch(() => {});
        }
    };

    // Permet à l'élève qui a reçu la main d'éditer en direct le code projeté pour toute la classe
    const network = require('../core/network');
    network.onViewerProjectorEdit(async (incomingToken, encrypted) => {
        if (!projectorSession || !projectorSession.activeControllerBaseUrl) return false;
        const controller = projectorSession.viewers.get(projectorSession.activeControllerBaseUrl);
        if (!controller || controller.token !== incomingToken) return false;
        try {
            const updatedCode = decryptPayload(encrypted, controller.key, false);
            await applyRemoteTextToHostEditor(projectorSession.doc, updatedCode);
            broadcastToViewers(updatedCode, projectorSession.activeControllerBaseUrl);
            return true;
        } catch {
            return false;
        }
    });

    // Envoi initial
    setTimeout(() => {
        if (projectorSession) broadcastToViewers(projectorSession.doc.getText());
    }, 350);

    projectorSession.listener = vscode.workspace.onDidChangeTextDocument((event) => {
        if (!projectorSession || event.document !== projectorSession.doc) return;
        if (network.getReceivingFlag()) return;
        if (projectorSession.debounce) clearTimeout(projectorSession.debounce);
        projectorSession.debounce = setTimeout(() => {
            if (projectorSession) broadcastToViewers(event.document.getText());
        }, 150);
    });

    emitLiveState();
    vscode.window.showInformationMessage(`📽️ Projection active sur ${viewers.size} écran(s) !`);
    return true;
}

async function grantProjectorControl(targetPeer) {
    if (!projectorSession) return false;
    const viewer = projectorSession.viewers.get(targetPeer.baseUrl);
    if (!viewer) {
        vscode.window.showWarningMessage(`⚠️ ${targetPeer.name} ne regarde pas encore la projection en cours.`);
        return false;
    }

    // Reprend la main au précédent élève si besoin
    if (projectorSession.activeControllerBaseUrl && projectorSession.activeControllerBaseUrl !== targetPeer.baseUrl) {
        await revokeProjectorControl(true);
    }

    try {
        await axios.post(`${targetPeer.baseUrl}/api/projector/control`, { canEdit: true }, {
            timeout: 3000,
            headers: { 'x-omni-stream-token': viewer.token }
        });
        projectorSession.activeControllerBaseUrl = targetPeer.baseUrl;
        emitLiveState();
        vscode.window.showInformationMessage(`✋ ${targetPeer.name} a la main sur le code projeté !`);
        return true;
    } catch {
        vscode.window.showErrorMessage(`❌ Impossible de donner la main à ${targetPeer.name}.`);
        return false;
    }
}

async function revokeProjectorControl(silent = false) {
    if (!projectorSession || !projectorSession.activeControllerBaseUrl) return;
    const baseUrl = projectorSession.activeControllerBaseUrl;
    const viewer = projectorSession.viewers.get(baseUrl);
    projectorSession.activeControllerBaseUrl = null;
    if (viewer) {
        try {
            await axios.post(`${baseUrl}/api/projector/control`, { canEdit: false }, {
                timeout: 3000,
                headers: { 'x-omni-stream-token': viewer.token }
            });
        } catch {}
    }
    emitLiveState();
    if (!silent) vscode.window.showInformationMessage("🔒 Vous avez repris la main sur la projection.");
}

async function stopProjector(silent = false) {
    if (!projectorSession) return;
    const sess = projectorSession;
    projectorSession = null;

    if (sess.debounce) clearTimeout(sess.debounce);
    if (sess.listener) sess.listener.dispose();

    for (const [baseUrl, viewer] of sess.viewers.entries()) {
        axios.post(`${baseUrl}/api/projector/stop`, {
            allowSave: sess.allowSave
        }, {
            timeout: 2500,
            headers: { 'x-omni-stream-token': viewer.token }
        }).catch(() => {});
    }

    emitLiveState();
    if (!silent) {
        vscode.window.showInformationMessage(
            sess.allowSave
                ? "⏹️ Projection arrêtée (les étudiants peuvent enregistrer le fichier)."
                : "⏹️ Projection arrêtée."
        );
    }
}

async function extractStreamedCode() {
    const network = require('../core/network');
    const code = network.getLastReceivedCode();
    if (!code) {
        vscode.window.showWarningMessage("📭 Aucun code reçu en mémoire.");
        return;
    }
    const editor = vscode.window.activeTextEditor;
    if (editor) {
        await editor.edit(eb => eb.insert(editor.selection.active, code));
        vscode.window.showInformationMessage("✅ Code inséré !");
    } else {
        vscode.window.showWarningMessage("⚠️ Ouvrez un fichier pour insérer le code.");
    }
}

module.exports = {
    startCorrection,
    stopCorrection,
    startProjector,
    stopProjector,
    grantProjectorControl,
    revokeProjectorControl,
    extractStreamedCode,
    getLiveState,
    onLiveStateChange
};
