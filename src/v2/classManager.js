const vscode = require('vscode');
const axios = require('axios');
const os = require('os');
const crypto = require('crypto');
const sessionManager = require('./sessionManager');

let isProfessorMode = false;
let isStudentMode = false;
let currentSessionId = null;
let studentHandRaised = false;

async function activateProfessorMode(peers) {
    const password = await vscode.window.showInputBox({ prompt: 'Code administrateur Mode Professeur', password: true, placeHolder: 'Entrez le code admin' });
    if (!password || password !== 'omni-admin-2024') { vscode.window.showErrorMessage('❌ Code incorrect.'); return false; }
    isProfessorMode = true;
    currentSessionId = crypto.randomUUID();
    const workspace = await sessionManager.createProfessorWorkspace();
    for (const peer of peers) {
        try {
            await axios.post(`${peer.baseUrl}/api/class/professor/announce`, { professorName: os.hostname(), sessionId: currentSessionId }, { timeout: 3000 });
            await axios.post(`${peer.baseUrl}/api/class/lock`, {}, { timeout: 3000 });
        } catch (err) { console.error(`Échec verrouillage ${peer.name}:`, err); }
    }
    vscode.window.showInformationMessage(`👨‍🏫 Mode Professeur activé. Workspace: ${workspace}`);
    return true;
}

async function deactivateProfessorMode(peers) {
    for (const peer of peers) {
        try { await axios.post(`${peer.baseUrl}/api/class/professor/end`, {}, { timeout: 3000 }); } catch (err) {}
    }
    await sessionManager.restoreOriginalWorkspace(true);
    isProfessorMode = false;
    currentSessionId = null;
    vscode.window.showInformationMessage('👨‍🏫 Mode Professeur désactivé.');
}

async function activateStudentMode(profInfo) {
    if (isStudentMode) return;
    isStudentMode = true;
    await sessionManager.createStudentSandbox();
    vscode.window.showInformationMessage(`🔒 Mode Élève activé. Prof: ${profInfo.name}`);
}

async function giveHand(peers) {
    const items = peers.map(p => ({ label: `$(device-desktop) ${p.name}`, peer: p }));
    const choice = await vscode.window.showQuickPick(items, { placeHolder: 'Donner la main à...' });
    if (choice) {
        try {
            await axios.post(`${choice.peer.baseUrl}/api/class/unlock`, {}, { timeout: 3000 });
            vscode.window.showInformationMessage(`✋ Main donnée à ${choice.peer.name}`);
        } catch (err) { vscode.window.showErrorMessage(`❌ Échec déverrouillage ${choice.peer.name}`); }
    }
}

async function raiseHand() {
    studentHandRaised = true;
    vscode.window.showInformationMessage('✋ Main levée. En attente du professeur...');
}

module.exports = {
    activateProfessorMode, deactivateProfessorMode, activateStudentMode,
    giveHand, raiseHand,
    isProfessorMode: () => isProfessorMode,
    isStudentMode: () => isStudentMode,
    getCurrentSessionId: () => currentSessionId
};