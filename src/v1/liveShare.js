const vscode = require('vscode');
const axios = require('axios');
const path = require('path');
const os = require('os');
const { isPeerApproved, approvePeer } = require('../core/security');

let streamListener = null;
let currentTargetBaseUrl = null;
let currentStreamFilename = null;
let lastSentContent = "";
let isSending = false;
let sendTimeout = null; // Document virtuel chez le receveur

// ==================== ENVOI ANTI-REBOND ====================

async function sendContentToPeer(content, filename) {
    if (isSending || content === lastSentContent) return;
    if (sendTimeout) clearTimeout(sendTimeout);
    sendTimeout = setTimeout(async () => {
        if (!currentTargetBaseUrl || content === lastSentContent) return;
        isSending = true;
        lastSentContent = content;
        try {
            await axios.post(`${currentTargetBaseUrl}/api/stream/update`, {
                code: content,
                filename: filename
            }, { timeout: 1000 });
        } catch (err) {}
        isSending = false;
        sendTimeout = null;
    }, 150);
}

// ==================== DÉMARRAGE LIVE STREAM ====================

async function startStreaming(targetPeer) {
    await stopStreamingInternal(true);

    const editor = vscode.window.activeTextEditor;
    if (!editor) {
        vscode.window.showErrorMessage("❌ Ouvrez un fichier pour lancer le Live Stream.");
        return false;
    }

    const filename = path.basename(editor.document.fileName);
    const language = editor.document.languageId;
    lastSentContent = editor.document.getText();
    currentStreamFilename = filename;
    const targetIp = targetPeer.baseUrl.split('//')[1].split(':')[0];

    const pinCode = await vscode.window.showInputBox({
        prompt: `PIN du PC de ${targetPeer.name}`,
        placeHolder: "PIN (4 chiffres)",
        ignoreFocusOut: true,
        validateInput: v => /^\d{4}$/.test(v) ? null : "4 chiffres requis"
    });
    if (!pinCode) return false;

    try {
        const response = await axios.post(`${targetPeer.baseUrl}/api/stream/request`, {
            senderName: os.hostname(),
            filename: filename,
            language: language, // Envoie le langage pour la coloration
            pin: pinCode,
            mode: 'virtual-tab'
        }, { timeout: 5000 });

        if (!response.data.success) throw new Error("Autorisation refusée");

        approvePeer(targetIp);
        currentTargetBaseUrl = targetPeer.baseUrl;
        vscode.commands.executeCommand('setContext', 'omni:isLiveStreaming', true);

        setTimeout(async () => {
            const content = editor.document.getText();
            lastSentContent = content;
            try {
                await axios.post(`${targetPeer.baseUrl}/api/stream/update`, {
                    code: content,
                    filename: filename
                }, { timeout: 2000 });
            } catch (err) {}
        }, 800);

        streamListener = vscode.workspace.onDidChangeTextDocument(async (event) => {
            const network = require('../core/network');
            if (network.getReceivingFlag() || event.document !== editor.document) return;
            sendContentToPeer(event.document.getText(), filename);
        });

        return true;

    } catch (err) {
        vscode.window.showErrorMessage(`❌ Connexion refusée: ${err.message}`);
        await stopStreamingInternal(true);
        return false;
    }
}

// ==================== EXTRACTION CODE ====================

async function extractStreamedCode() {
    try {
        const network = require('../core/network');
        const code = network.getLastReceivedCode();
        if (code) {
            const editor = vscode.window.activeTextEditor;
            if (editor) {
                await editor.edit(eb => eb.insert(editor.selection.active, code));
                vscode.window.showInformationMessage("✅ Code inséré !");
            } else {
                vscode.window.showWarningMessage("⚠️ Ouvrez un fichier.");
            }
        } else {
            vscode.window.showWarningMessage("📭 Aucun code en mémoire.");
        }
    } catch (err) {
        vscode.window.showErrorMessage(`❌ Erreur extraction: ${err.message}`);
    }
}


// ==================== ARRÊT ====================

async function stopStreamingInternal(silent = false) {
    if (sendTimeout) { clearTimeout(sendTimeout); sendTimeout = null; }
    if (currentTargetBaseUrl) {
        try {
            await axios.post(`${currentTargetBaseUrl}/api/stream/stop-notify`, {
                filename: currentStreamFilename
            }, { timeout: 2000 });
        } catch (err) {
            if (!silent) console.log('⚠️ Notification échouée');
        }
    }
    if (streamListener) { streamListener.dispose(); streamListener = null; }
    currentTargetBaseUrl = null;
    currentStreamFilename = null;
    lastSentContent = "";
    isSending = false;
    try {
        const network = require('../core/network');
        if (network.cleanupActiveStream) network.cleanupActiveStream();
    } catch (err) {}
    vscode.commands.executeCommand('setContext', 'omni:isLiveStreaming', false);
}


async function stopStreaming() {
    await stopStreamingInternal(false);
}

module.exports = { startStreaming, stopStreaming, extractStreamedCode };