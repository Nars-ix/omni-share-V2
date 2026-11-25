const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const os = require('os');
const admZip = require('adm-zip');
const archiver = require('archiver');
const { getPin, approvePeer } = require('./security');

let server = null;
let lastReceivedCode = "";
let isReceivingChange = false;
let activeFilePath = null;
let isFirstSync = true;
let lastReceivedContent = "";
let updateTimeout = null;
let professorDetectedCallback = null;
let virtualStreamDoc = null;

// Variables globales Mode Classe
global.isProfessorActive = false;
global.professorName = "";
global.professorSessionId = "";

function setReceivingFlag(value) { 
    isReceivingChange = value; 
    if (value) setTimeout(() => { isReceivingChange = false; }, 500); // 500ms pour éviter rebond
}
function getReceivingFlag() { return isReceivingChange; }
function getLastReceivedCode() { return lastReceivedCode; }
function onProfessorDetected(callback) { professorDetectedCallback = callback; }

async function cleanupActiveStream() {
    if (global.liveInterval) { clearInterval(global.liveInterval); global.liveInterval = null; }
    if (virtualStreamDoc) {
        try {
            const tabs = vscode.window.tabGroups.all.flatMap(tg => tg.tabs);
            const virtualTab = tabs.find(t => t.input?.uri?.scheme === 'untitled');
            if (virtualTab) await vscode.window.tabGroups.close(virtualTab, true);
        } catch (err) {}
        virtualStreamDoc = null;
    }
    if (activeFilePath) {
        try {
            const tabs = vscode.window.tabGroups.all.flatMap(tg => tg.tabs);
            const openTab = tabs.find(t => t.input?.uri?.fsPath === activeFilePath);
            if (openTab) await vscode.window.tabGroups.close(openTab, true);
            if (fs.existsSync(activeFilePath)) fs.unlinkSync(activeFilePath);
        } catch (err) {}
        activeFilePath = null;
    }
    if (updateTimeout) { clearTimeout(updateTimeout); updateTimeout = null; }
    isReceivingChange = false;
    isFirstSync = true;
    lastReceivedCode = "";
    lastReceivedContent = "";
}

function startServer(port, callback) {
    if (server) { try { server.close(); } catch (e) {} }
    const app = express();
    app.use(express.json({ limit: '100mb' }));

    // ========== V1 : RÉCEPTION FICHIERS ==========
    app.post('/receive-request', async (req, res) => {
        const { senderName, filename, isFolder, isMultiple, isSnippet, size, itemCount } = req.body;
        if (isSnippet) {
            const choice = await vscode.window.showInformationMessage(`📝 ${senderName} vous envoie un extrait de code.`, "Accepter", "Refuser");
            return res.json({ accepted: choice === "Accepter" });
        }
        const sizeStr = size > 1024 * 1024 ? `${(size / (1024 * 1024)).toFixed(1)} Mo` : `${(size / 1024).toFixed(0)} Ko`;
        const desc = itemCount > 1 ? `${itemCount} éléments, ${sizeStr}` : sizeStr;
        const choice = await vscode.window.showInformationMessage(`📁 ${senderName} envoie "${filename}" (${desc}).`, "Accepter", "Refuser");
        res.json({ accepted: choice === "Accepter" });
    });

    app.post('/receive-content', async (req, res) => {
        const { filename, content, senderName, isSnippet } = req.body;
        if (!filename || !content) return res.status(400).json({ success: false });
        if (isSnippet) {
            lastReceivedCode = Buffer.from(content, 'base64').toString('utf8');
            vscode.window.showInformationMessage("✅ Extrait reçu !", "Insérer au curseur").then(sel => {
                if (sel === "Insérer au curseur") insertCodeAtCursor(lastReceivedCode);
            });
            return res.json({ success: true });
        }
        try {
            let targetDir = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || path.join(os.homedir(), 'Downloads');
            const buffer = Buffer.from(content, 'base64');
            const filePath = path.join(targetDir, filename);
            if (filename.endsWith('.zip')) {
                fs.writeFileSync(filePath, buffer);
                new admZip(filePath).extractAllTo(targetDir, true);
                fs.unlinkSync(filePath);
            } else {
                fs.writeFileSync(filePath, buffer);
            }
            vscode.commands.executeCommand('workbench.files.action.refreshFilesMetadata');
            vscode.window.showInformationMessage(`✅ "${filename}" reçu avec succès`);
            return res.json({ success: true });
        } catch (err) {
            return res.status(500).json({ success: false });
        }
    });

    // ========== V1 : LIVE STREAM ==========
    app.post('/api/stream/request', async (req, res) => {
        const { senderName, filename, language, pin } = req.body;
        if (pin !== getPin()) return res.status(403).json({ success: false, message: "PIN incorrect." });
        const choice = await vscode.window.showInformationMessage(`🔴 ${senderName} vous invite à un Live Stream: "${filename}".`, "Accepter", "Refuser");
        if (choice === "Accepter") {
            try {
                await cleanupActiveStream();
                isFirstSync = true;
                const langId = language || getLanguage(filename);
                const doc = await vscode.workspace.openTextDocument({ content: "", language: langId });
                virtualStreamDoc = doc;
                await vscode.window.showTextDocument(doc, { preview: false });
                activeFilePath = null;
                vscode.window.showInformationMessage(`📺 Live: "${filename}" (onglet temporaire)`);
                res.json({ success: true });
            } catch (err) {
                res.status(500).json({ success: false, message: err.message });
            }
        } else {
            res.status(403).json({ success: false });
        }
    });

    app.post('/api/stream/update', async (req, res) => {
        const { code, filename } = req.body;
        res.json({ success: true });
        if (isFirstSync && (!code || code.trim() === "")) return;
        if (code === lastReceivedContent) return;
        lastReceivedCode = code;
        lastReceivedContent = code;

        let streamEditor = null;
        if (virtualStreamDoc) {
            const editors = vscode.window.visibleTextEditors;
            streamEditor = editors.find(e => e.document === virtualStreamDoc);
        }
        if (!streamEditor) {
            const editors = vscode.window.visibleTextEditors;
            streamEditor = editors.find(e => path.basename(e.document.fileName) === filename);
        }
        if (!streamEditor) streamEditor = vscode.window.activeTextEditor;
        if (!streamEditor) return;

        if (isFirstSync && code && code.trim() !== "") {
            isFirstSync = false;
            const senderIp = req.ip.replace('::ffff:', '').replace('::1', '127.0.0.1');
            if (!global.liveInterval) {
                global.liveInterval = setInterval(async () => {
                    try {
                        const currentText = streamEditor.document.getText();
                        if (currentText !== lastReceivedContent) {
                            await require('axios').post(`http://${senderIp}:48763/api/stream/update`, { code: currentText, filename }, { timeout: 1000 });
                        }
                    } catch (e) {}
                }, 800); // 800ms pour éviter les rebonds
            }
        }

        if (streamEditor.document.getText() === code) return;

        if (updateTimeout) clearTimeout(updateTimeout);
        updateTimeout = setTimeout(async () => {
            if (streamEditor.document.getText() === code) return;
            const fullRange = new vscode.Range(
                streamEditor.document.positionAt(0),
                streamEditor.document.positionAt(streamEditor.document.getText().length)
            );
            setReceivingFlag(true);
            try {
                await streamEditor.edit(eb => eb.replace(fullRange, code), { undoStopBefore: false, undoStopAfter: false });
            } catch (err) {}
            updateTimeout = null;
        }, 200); // 200ms debounce
    });

    app.post('/api/stream/stop-notify', async (req, res) => {
        res.json({ success: true });
        vscode.window.showWarningMessage("⏹️ Live Stream interrompu.");
        await cleanupActiveStream();
    });

    app.get('/api/stream/extract', (req, res) => {
        if (lastReceivedCode) res.json({ success: true, code: lastReceivedCode });
        else res.status(404).json({ success: false });
    });

    // ========== V2 : MODE CLASSE ==========
    
    app.get('/api/class/professor/status', (req, res) => {
        res.json({
            hasActiveProfessor: global.isProfessorActive || false,
            professorName: global.professorName || "",
            sessionId: global.professorSessionId || ""
        });
    });

    app.post('/api/class/professor/announce', (req, res) => {
        const { professorName, sessionId } = req.body;
        global.isProfessorActive = true;
        global.professorName = professorName;
        global.professorSessionId = sessionId;
        if (professorDetectedCallback) {
            professorDetectedCallback({ name: professorName, sessionId });
        }
        res.json({ success: true });
    });

    app.post('/api/class/verify-pin', (req, res) => {
        const { pin } = req.body;
        res.json({ valid: pin === getPin() });
    });

    app.post('/api/class/lock', async (req, res) => {
        const { professorPin } = req.body;
        if (professorPin !== getPin()) return res.status(403).json({ success: false });
        vscode.commands.executeCommand('workbench.action.closeAllEditors');
        vscode.window.showInformationMessage("🔒 Cours démarré. En attente des instructions du professeur.");
        res.json({ success: true });
    });

    app.post('/api/class/unlock', (req, res) => {
        vscode.window.showInformationMessage("🔓 Vous avez la main !");
        res.json({ success: true });
    });

    app.post('/api/class/professor/end', (req, res) => {
        global.isProfessorActive = false;
        global.professorName = "";
        global.professorSessionId = "";
        vscode.window.showWarningMessage("🏠 Le professeur a terminé le cours.");
        res.json({ success: true });
    });

    app.post('/api/class/tp/distribute', async (req, res) => {
        const { tpName, content } = req.body;
        try {
            let targetDir = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || path.join(os.homedir(), 'Omni-Share-Sessions');
            const buffer = Buffer.from(content, 'base64');
            const zip = new admZip(buffer);
            zip.extractAllTo(targetDir, true);
            vscode.window.showInformationMessage(`📝 TP "${tpName}" reçu.`);
            vscode.commands.executeCommand('workbench.files.action.refreshFilesMetadata');
            res.json({ success: true });
        } catch (err) { res.status(500).json({ success: false }); }
    });

    app.post('/api/class/tp/collect', (req, res) => {
        let targetDir = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || path.join(os.homedir(), 'Downloads');
        res.setHeader('Content-Type', 'application/zip');
        const archive = archiver('zip');
        archive.pipe(res);
        archive.directory(targetDir, false);
        archive.finalize();
    });

    app.post('/api/class/tp/stop', async (req, res) => {
        res.json({ success: true });
    });

    app.post('/api/class/handraise', (req, res) => {
        const { studentName } = req.body;
        vscode.window.showInformationMessage(`✋ ${studentName} a levé la main !`);
        res.json({ success: true });
    });

    server = http.createServer(app);
    server.listen(port, '0.0.0.0', () => {
        console.log(`🌐 Omni-Share V2 - Port ${port}`);
        if (callback) callback();
    });
}

function getLanguage(filename) {
    const map = { '.js': 'javascript', '.ts': 'typescript', '.html': 'html', '.css': 'css', '.py': 'python', '.json': 'json', '.md': 'markdown', '.txt': 'plaintext', '.java': 'java', '.cpp': 'cpp', '.c': 'c', '.php': 'php' };
    return map[path.extname(filename).toLowerCase()] || 'plaintext';
}

function insertCodeAtCursor(code) {
    const editor = vscode.window.activeTextEditor;
    if (editor && code) editor.edit(eb => eb.insert(editor.selection.active, code));
}

function stopServer() {
    if (server) { cleanupActiveStream(); server.close(); server = null; }
}

module.exports = { startServer, stopServer, insertCodeAtCursor, setReceivingFlag, getReceivingFlag, getLastReceivedCode, cleanupActiveStream, onProfessorDetected };