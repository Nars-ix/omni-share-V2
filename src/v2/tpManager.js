const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const os = require('os');
const archiver = require('archiver');
const axios = require('axios');

async function distributeTP(tpPath, students) {
    const tpName = path.basename(tpPath);
    const zipContent = await zipDirectory(tpPath);
    vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Distribution "${tpName}"...` }, async (progress) => {
        let successCount = 0;
        for (const student of students) {
            try {
                await axios.post(`${student.baseUrl}/api/class/tp/distribute`, { tpName, content: zipContent }, { timeout: 15000 });
                successCount++;
                progress.report({ increment: 100 / students.length });
            } catch (err) { console.error(`Échec ${student.name}:`, err); }
        }
        vscode.window.showInformationMessage(`✅ TP distribué à ${successCount}/${students.length} élèves`);
    });
}

async function collectTP(students) {
    const sessionDate = new Date().toISOString().split('T')[0];
    const collectDir = path.join(os.homedir(), 'Omni-Share-Collected', `TP-${sessionDate}`);
    if (!fs.existsSync(collectDir)) fs.mkdirSync(collectDir, { recursive: true });
    vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Collecte...` }, async (progress) => {
        let successCount = 0;
        for (const student of students) {
            try {
                const response = await axios.post(`${student.baseUrl}/api/class/tp/collect`, {}, { timeout: 15000, responseType: 'arraybuffer' });
                fs.writeFileSync(path.join(collectDir, `${student.name}.zip`), response.data);
                successCount++;
                progress.report({ increment: 100 / students.length });
            } catch (err) { console.error(`Échec ${student.name}:`, err); }
        }
        await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(collectDir));
        vscode.window.showInformationMessage(`✅ ${successCount}/${students.length} travaux collectés`);
    });
}

async function stopTP(students) {
    const choice = await vscode.window.showQuickPick([
        { label: '📁 Laisser le TP', description: 'Les élèves conservent leur travail', action: 'keep' },
        { label: '🗑️ Supprimer le TP', description: 'Supprimé sur tous les postes', action: 'delete' }
    ], { placeHolder: 'Que faire des fichiers TP ?' });
    if (!choice) return;
    for (const student of students) {
        try { await axios.post(`${student.baseUrl}/api/class/tp/stop`, { action: choice.action }, { timeout: 5000 }); } catch (err) {}
    }
    vscode.window.showInformationMessage(choice.action === 'delete' ? '🗑️ TP supprimé.' : '📁 TP conservé.');
}

function zipDirectory(dirPath) {
    return new Promise((resolve, reject) => {
        const archive = archiver('zip', { zlib: { level: 9 } });
        const buffers = [];
        archive.on('data', d => buffers.push(d));
        archive.on('end', () => resolve(Buffer.concat(buffers).toString('base64')));
        archive.on('error', err => reject(err));
        archive.directory(dirPath, path.basename(dirPath));
        archive.finalize();
    });
}

module.exports = { distributeTP, collectTP, stopTP };