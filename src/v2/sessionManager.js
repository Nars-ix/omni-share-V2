const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const os = require('os');

let originalWorkspace = null;
let sandboxWorkspace = null;

async function createProfessorWorkspace() {
    const sessionDate = new Date().toISOString().split('T')[0];
    sandboxWorkspace = path.join(os.homedir(), 'Omni-Share-Sessions', `Cours-du-${sessionDate}`);
    if (!fs.existsSync(sandboxWorkspace)) fs.mkdirSync(sandboxWorkspace, { recursive: true });
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(sandboxWorkspace));
    return sandboxWorkspace;
}

async function createStudentSandbox() {
    originalWorkspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const sessionDate = new Date().toISOString().split('T')[0];
    sandboxWorkspace = path.join(os.homedir(), 'Omni-Share-Sessions', `Cours-du-${sessionDate}`);
    if (!fs.existsSync(sandboxWorkspace)) fs.mkdirSync(sandboxWorkspace, { recursive: true });
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(sandboxWorkspace));
    return sandboxWorkspace;
}

async function restoreOriginalWorkspace(deleteSandbox = true) {
    if (originalWorkspace) {
        await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(originalWorkspace));
    }
    if (deleteSandbox && sandboxWorkspace && fs.existsSync(sandboxWorkspace) && sandboxWorkspace.includes('Omni-Share-Sessions')) {
        fs.rmSync(sandboxWorkspace, { recursive: true, force: true });
    }
    originalWorkspace = null;
    sandboxWorkspace = null;
}

module.exports = {
    createProfessorWorkspace, createStudentSandbox, restoreOriginalWorkspace,
    getSandboxPath: () => sandboxWorkspace,
    getOriginalPath: () => originalWorkspace
};