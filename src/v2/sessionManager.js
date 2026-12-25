/**
 * Gestion des workspaces temporaires (Sandbox) avec persistance dans globalState
 * pour survivre au rechargement de fenêtre provoqué par vscode.openFolder.
 */

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const os = require('os');

const STATE_KEY = 'omniShare.sessionState.v2';

let extensionContext = null;

function init(context) {
    extensionContext = context;
}

function getState() {
    if (!extensionContext) {
        return {
            role: 'free',
            originalWorkspace: null,
            sandboxWorkspace: null,
            professorBaseUrl: null,
            professorName: null,
            professorPin: null,
            sessionId: null
        };
    }
    return extensionContext.globalState.get(STATE_KEY, {
        role: 'free',
        originalWorkspace: null,
        sandboxWorkspace: null,
        professorBaseUrl: null,
        professorName: null,
        professorPin: null,
        sessionId: null
    });
}

async function saveState(patch) {
    const next = { ...getState(), ...patch };
    if (extensionContext) {
        await extensionContext.globalState.update(STATE_KEY, next);
    }
    return next;
}

async function clearState() {
    const empty = {
        role: 'free',
        originalWorkspace: null,
        sandboxWorkspace: null,
        professorBaseUrl: null,
        professorName: null,
        professorPin: null,
        sessionId: null
    };
    if (extensionContext) {
        await extensionContext.globalState.update(STATE_KEY, empty);
    }
    return empty;
}

async function createProfessorWorkspace(sessionId) {
    const originalWorkspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || null;
    const sessionDate = new Date().toISOString().split('T')[0];
    const sandboxWorkspace = path.join(os.homedir(), 'Omni-Share-Sessions', `Cours-du-${sessionDate}`);
    if (!fs.existsSync(sandboxWorkspace)) fs.mkdirSync(sandboxWorkspace, { recursive: true });
    await saveState({
        role: 'professor',
        originalWorkspace,
        sandboxWorkspace,
        sessionId
    });
    return sandboxWorkspace;
}

async function createStudentSandbox(profInfo) {
    const originalWorkspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || null;
    const sessionDate = new Date().toISOString().split('T')[0];
    const sandboxWorkspace = path.join(os.homedir(), 'Omni-Share-Sessions', `Cours-du-${sessionDate}`);
    if (!fs.existsSync(sandboxWorkspace)) fs.mkdirSync(sandboxWorkspace, { recursive: true });

    await saveState({
        role: 'student',
        originalWorkspace,
        sandboxWorkspace,
        professorBaseUrl: profInfo?.baseUrl || null,
        professorName: profInfo?.name || null,
        classToken: profInfo?.classToken || null,
        classKeyBase64: profInfo?.classKeyBase64 || null,
        sessionId: profInfo?.sessionId || null
    });

    if (originalWorkspace !== sandboxWorkspace) {
        await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(sandboxWorkspace), false);
    }
    return sandboxWorkspace;
}

async function restoreOriginalWorkspace(deleteSandbox = false) {
    const state = getState();
    const { originalWorkspace, sandboxWorkspace } = state;
    await clearState();

    if (deleteSandbox && sandboxWorkspace && fs.existsSync(sandboxWorkspace) && sandboxWorkspace.includes('Omni-Share-Sessions')) {
        try {
            fs.rmSync(sandboxWorkspace, { recursive: true, force: true });
        } catch (err) {
            console.error('[Omni-Share Session] Suppression sandbox impossible:', err.message);
        }
    }

    if (originalWorkspace && fs.existsSync(originalWorkspace)) {
        const current = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (current !== originalWorkspace) {
            await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(originalWorkspace), false);
        }
    }
}

module.exports = {
    init,
    getState,
    saveState,
    clearState,
    createProfessorWorkspace,
    createStudentSandbox,
    restoreOriginalWorkspace,
    getSandboxPath: () => getState().sandboxWorkspace,
    getOriginalPath: () => getState().originalWorkspace
};
