const vscode = require('vscode');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const os = require('os');
const archiver = require('archiver');
const { createEcdhKeyPair, deriveAesKeyFromEcdh, encryptPayload } = require('../core/security');

/**
 * Partage simple 1 -> 1 ou 1 -> N (extrait, fichier ou dossier entier).
 * Chiffré bout-en-bout (ECDH + AES-256-GCM) de façon invisible.
 */
async function sendToMultiple(uri, peers, allUris) {
    if (!peers || peers.length === 0) {
        vscode.window.showWarningMessage("📡 Aucun camarade détecté sur le réseau.");
        return;
    }

    const items = [];
    if (peers.length > 1) {
        items.push({
            label: `$(organization) Tous les camarades (${peers.length})`,
            description: 'Envoyer à toute la salle en une fois',
            isAll: true
        });
    }
    for (const p of peers) {
        items.push({
            label: `$(device-desktop) ${p.name}`,
            description: p.ip || p.baseUrl,
            peer: p
        });
    }

    const selected = await vscode.window.showQuickPick(items, {
        canPickMany: true,
        placeHolder: "Choisissez 1 camarade ou « Tous les camarades »"
    });
    if (!selected || selected.length === 0) return;

    const targetPeers = selected.some(s => s.isAll)
        ? peers
        : selected.map(s => s.peer).filter(Boolean);

    const fileInfo = await prepareFileInfo(uri, allUris);
    if (!fileInfo) {
        vscode.window.showErrorMessage("❌ Sélectionnez un fichier, un dossier ou du code à envoyer.");
        return;
    }

    // Étape 1 : Demande d'acceptation + échange de clés ECDH silencieux
    const acceptedTargets = [];
    await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: `En attente d'acceptation pour "${fileInfo.filename}"…`
    }, async () => {
        await Promise.all(targetPeers.map(async (peer) => {
            try {
                const pair = createEcdhKeyPair();
                const response = await axios.post(`${peer.baseUrl}/receive-request`, {
                    senderName: os.hostname(),
                    filename: fileInfo.filename,
                    isFolder: fileInfo.isFolder,
                    isMultiple: fileInfo.isMultiple,
                    isSnippet: fileInfo.isSnippet,
                    size: fileInfo.size,
                    itemCount: fileInfo.itemCount,
                    clientPublicKey: pair.publicKeyBase64
                }, { timeout: 25000 });

                if (response.data.accepted && response.data.transferToken && response.data.serverPublicKey) {
                    const aesKey = deriveAesKeyFromEcdh(pair.ecdh, response.data.serverPublicKey, 'omni-transfer');
                    acceptedTargets.push({
                        peer,
                        transferToken: response.data.transferToken,
                        aesKey
                    });
                }
            } catch {}
        }));
    });

    if (acceptedTargets.length === 0) {
        vscode.window.showWarningMessage("Personne n'a accepté le transfert.");
        return;
    }

    // Étape 2 : Envoi chiffré
    vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: `Envoi de "${fileInfo.filename}"…`
    }, async () => {
        const rawBuffer = await buildContentBuffer(uri, allUris, fileInfo);
        if (!rawBuffer) {
            vscode.window.showErrorMessage("❌ Erreur lors de la préparation du contenu.");
            return;
        }

        let successCount = 0;
        for (const item of acceptedTargets) {
            try {
                const encrypted = encryptPayload(rawBuffer, item.aesKey);
                await axios.post(`${item.peer.baseUrl}/receive-content`, {
                    filename: fileInfo.filename,
                    encrypted,
                    senderName: os.hostname(),
                    isFolder: fileInfo.isFolder,
                    isMultiple: fileInfo.isMultiple,
                    isSnippet: fileInfo.isSnippet
                }, {
                    timeout: 60000,
                    headers: { 'x-omni-transfer-token': item.transferToken }
                });
                successCount++;
            } catch {
                vscode.window.showErrorMessage(`❌ Échec vers ${item.peer.name}`);
            }
        }

        if (successCount > 0) {
            vscode.window.showInformationMessage(`✅ "${fileInfo.filename}" envoyé à ${successCount} personne(s).`);
        }
    });
}

async function prepareFileInfo(uri, allUris) {
    const editor = vscode.window.activeTextEditor;

    if (!uri && editor && !editor.selection.isEmpty) {
        const selectedText = editor.document.getText(editor.selection);
        return {
            filename: `extrait-code-${Date.now()}.txt`,
            isSnippet: true,
            isFolder: false,
            isMultiple: false,
            size: Buffer.byteLength(selectedText, 'utf8'),
            itemCount: 1
        };
    }

    if (allUris && Array.isArray(allUris) && allUris.length > 1) {
        const uniquePaths = new Set(allUris.map(u => u.fsPath));
        if (uniquePaths.size > 1) {
            let totalSize = 0;
            let fileCount = 0;
            for (const u of allUris) {
                try {
                    const stats = fs.statSync(u.fsPath);
                    if (stats.isFile()) { totalSize += stats.size; fileCount++; }
                    else if (stats.isDirectory()) { totalSize += getDirectorySize(u.fsPath); fileCount += getFileCount(u.fsPath); }
                } catch {}
            }
            return {
                filename: `selection-omni-${Date.now()}.zip`,
                isMultiple: true,
                isFolder: false,
                isSnippet: false,
                size: totalSize,
                itemCount: fileCount
            };
        } else if (allUris.length === 1) {
            uri = allUris[0];
        }
    }

    if (uri && uri.fsPath) {
        try {
            const stats = fs.statSync(uri.fsPath);
            if (stats.isDirectory()) {
                return {
                    filename: `${path.basename(uri.fsPath)}.zip`,
                    isFolder: true,
                    isMultiple: false,
                    isSnippet: false,
                    size: getDirectorySize(uri.fsPath),
                    itemCount: getFileCount(uri.fsPath)
                };
            }
            return {
                filename: path.basename(uri.fsPath),
                isFolder: false,
                isMultiple: false,
                isSnippet: false,
                size: stats.size,
                itemCount: 1
            };
        } catch {
            return null;
        }
    }

    // Fallback : fichier ouvert dans l'éditeur actif
    if (editor && editor.document && !editor.document.isUntitled) {
        const fsPath = editor.document.uri.fsPath;
        const stats = fs.statSync(fsPath);
        return {
            filename: path.basename(fsPath),
            isFolder: false,
            isMultiple: false,
            isSnippet: false,
            size: stats.size,
            itemCount: 1,
            fallbackPath: fsPath
        };
    }

    return null;
}

async function buildContentBuffer(uri, allUris, fileInfo) {
    const editor = vscode.window.activeTextEditor;

    if (fileInfo.isSnippet && editor && !editor.selection.isEmpty) {
        return Buffer.from(editor.document.getText(editor.selection), 'utf8');
    }

    if (fileInfo.isMultiple && allUris && Array.isArray(allUris)) {
        return await zipSelectedItemsToBuffer(allUris);
    }

    const targetPath = uri?.fsPath || fileInfo.fallbackPath;
    if (targetPath) {
        try {
            const stats = fs.statSync(targetPath);
            if (stats.isDirectory()) return await zipDirectoryToBuffer(targetPath);
            return fs.readFileSync(targetPath);
        } catch {
            return null;
        }
    }

    return null;
}

function getDirectorySize(dirPath) {
    let size = 0;
    try {
        for (const file of fs.readdirSync(dirPath, { withFileTypes: true })) {
            const fullPath = path.join(dirPath, file.name);
            size += file.isDirectory() ? getDirectorySize(fullPath) : fs.statSync(fullPath).size;
        }
    } catch {}
    return size;
}

function getFileCount(dirPath) {
    let count = 0;
    try {
        for (const file of fs.readdirSync(dirPath, { withFileTypes: true })) {
            const fullPath = path.join(dirPath, file.name);
            count += file.isDirectory() ? getFileCount(fullPath) : 1;
        }
    } catch {}
    return count;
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

function zipSelectedItemsToBuffer(uris) {
    return new Promise((resolve, reject) => {
        const archive = archiver('zip', { zlib: { level: 9 } });
        const buffers = [];
        archive.on('data', d => buffers.push(d));
        archive.on('end', () => resolve(Buffer.concat(buffers)));
        archive.on('error', reject);
        for (const u of uris) {
            try {
                const stats = fs.statSync(u.fsPath);
                if (stats.isFile()) archive.file(u.fsPath, { name: path.basename(u.fsPath) });
                else if (stats.isDirectory()) archive.directory(u.fsPath, path.basename(u.fsPath));
            } catch {}
        }
        archive.finalize();
    });
}

module.exports = { sendToMultiple };
