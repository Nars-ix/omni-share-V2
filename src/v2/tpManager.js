const vscode = require('vscode');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const os = require('os');
const archiver = require('archiver');
const { getClassSession, encryptPayload, decryptPayload } = require('../core/security');

async function distributeTP(tpPath, students) {
    const session = getClassSession();
    if (!session) {
        vscode.window.showWarningMessage('⚠️ Session de classe inactive.');
        return;
    }
    if (!students || students.length === 0) {
        vscode.window.showWarningMessage('📡 Aucun élève connecté.');
        return;
    }

    const tpName = path.basename(tpPath);
    const zipBuffer = await zipDirectoryToBuffer(tpPath);
    const encrypted = encryptPayload(zipBuffer, session.key);

    vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Distribution chiffrée "${tpName}"...` }, async (progress) => {
        let successCount = 0;
        for (const student of students) {
            try {
                await axios.post(`${student.baseUrl}/api/class/tp/distribute`, {
                    tpName,
                    encrypted
                }, {
                    timeout: 20000,
                    headers: { 'x-omni-class-token': session.token }
                });
                successCount++;
                progress.report({ increment: 100 / students.length });
            } catch (err) {
                console.error(`Échec ${student.name}:`, err.message);
            }
        }
        vscode.window.showInformationMessage(`🔒 TP distribué à ${successCount}/${students.length} élèves`);
    });
}

async function collectTP(students) {
    const session = getClassSession();
    if (!session) {
        vscode.window.showWarningMessage('⚠️ Session de classe inactive.');
        return;
    }
    if (!students || students.length === 0) {
        vscode.window.showWarningMessage('📡 Aucun élève connecté.');
        return;
    }

    const sessionDate = new Date().toISOString().split('T')[0];
    const collectDir = path.join(os.homedir(), 'Omni-Share-Collected', `TP-${sessionDate}`);
    if (!fs.existsSync(collectDir)) fs.mkdirSync(collectDir, { recursive: true });

    vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Collecte chiffrée des TP...' }, async (progress) => {
        let successCount = 0;
        for (const student of students) {
            try {
                const response = await axios.post(`${student.baseUrl}/api/class/tp/collect`, {}, {
                    timeout: 20000,
                    headers: { 'x-omni-class-token': session.token }
                });
                if (response.data?.encrypted) {
                    const plainZip = decryptPayload(response.data.encrypted, session.key, true);
                    const safeName = student.name.replace(/[^a-zA-Z0-9_-]/g, '_');
                    fs.writeFileSync(path.join(collectDir, `${safeName}.zip`), plainZip);
                    successCount++;
                }
                progress.report({ increment: 100 / students.length });
            } catch (err) {
                console.error(`Échec collecte ${student.name}:`, err.message);
            }
        }
        await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(collectDir), true);
        vscode.window.showInformationMessage(`🔒 ${successCount}/${students.length} travaux collectés et déchiffrés`);
    });
}

async function stopTP(students) {
    const session = getClassSession();
    if (!session) return;

    const choice = await vscode.window.showQuickPick([
        { label: '📁 Laisser le TP', description: 'Les élèves conservent leur travail', action: 'keep' },
        { label: '🗑️ Supprimer le TP', description: 'Supprimé sur tous les postes', action: 'delete' }
    ], { placeHolder: 'Que faire des fichiers TP ?' });
    if (!choice) return;

    for (const student of students) {
        try {
            await axios.post(`${student.baseUrl}/api/class/tp/stop`, {
                action: choice.action
            }, {
                timeout: 5000,
                headers: { 'x-omni-class-token': session.token }
            });
        } catch {}
    }
    vscode.window.showInformationMessage(choice.action === 'delete' ? '🗑️ TP supprimé.' : '📁 TP conservé.');
}

function zipDirectoryToBuffer(dirPath) {
    return new Promise((resolve, reject) => {
        const archive = archiver('zip', { zlib: { level: 9 } });
        const buffers = [];
        archive.on('data', d => buffers.push(d));
        archive.on('end', () => resolve(Buffer.concat(buffers)));
        archive.on('error', reject);
        archive.directory(dirPath, path.basename(dirPath));
        archive.finalize();
    });
}

module.exports = { distributeTP, collectTP, stopTP };
