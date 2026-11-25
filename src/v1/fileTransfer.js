const vscode = require('vscode');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const os = require('os');
const archiver = require('archiver');

/**
 * Envoie des fichiers/dossiers à un ou plusieurs pairs
 * CORRECTION : Envoie d'abord les métadonnées, puis le contenu seulement après acceptation
 */
async function sendToMultiple(uri, peers, allUris) {
    if (peers.length === 0) {
        vscode.window.showWarningMessage("Aucun appareil détecté.");
        return;
    }

    const items = peers.map(p => ({ 
        label: `$(device-desktop) ${p.name}`,
        description: p.baseUrl,
        peer: p 
    }));
    
    const selected = await vscode.window.showQuickPick(items, { 
        canPickMany: true, 
        placeHolder: "Destinataires" 
    });
    
    if (!selected || selected.length === 0) return;

    // ========== ÉTAPE 1 : Préparer les métadonnées ==========
    let fileInfo = await prepareFileInfo(uri, allUris);
    if (!fileInfo) {
        vscode.window.showErrorMessage("❌ Aucun contenu à envoyer.");
        return;
    }

    // ========== ÉTAPE 2 : Envoyer les métadonnées (demande d'acceptation) ==========
    let acceptedPeers = [];
    
    for (const target of selected) {
        try {
            const response = await axios.post(`${target.peer.baseUrl}/receive-request`, {
                senderName: os.hostname(),
                filename: fileInfo.filename,
                isFolder: fileInfo.isFolder,
                isMultiple: fileInfo.isMultiple,
                isSnippet: fileInfo.isSnippet,
                size: fileInfo.size,
                itemCount: fileInfo.itemCount
            }, { timeout: 10000 });

            if (response.data.accepted) {
                acceptedPeers.push(target);
            }
        } catch (err) {
            console.error(`Échec notification vers ${target.label}:`, err.message);
        }
    }

    if (acceptedPeers.length === 0) {
        vscode.window.showWarningMessage("Aucun destinataire n'a accepté.");
        return;
    }

    // ========== ÉTAPE 3 : Préparer le contenu (seulement si au moins 1 a accepté) ==========
    vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: `Préparation de "${fileInfo.filename}"...`,
        cancellable: false
    }, async (progress) => {
        let contentBase64 = await buildContent(uri, allUris, fileInfo);
        if (!contentBase64) {
            vscode.window.showErrorMessage("❌ Erreur lors de la préparation du contenu.");
            return;
        }

        // ========== ÉTAPE 4 : Envoyer le contenu aux acceptants ==========
        let successCount = 0;
        progress.report({ message: `Envoi à ${acceptedPeers.length} destinataire(s)...` });
        
        for (const target of acceptedPeers) {
            try {
                await axios.post(`${target.peer.baseUrl}/receive-content`, {
                    filename: fileInfo.filename,
                    content: contentBase64,
                    senderName: os.hostname(),
                    isFolder: fileInfo.isFolder,
                    isMultiple: fileInfo.isMultiple,
                    isSnippet: fileInfo.isSnippet
                }, { timeout: 60000 }); // Timeout plus long pour gros fichiers
                successCount++;
            } catch (err) {
                vscode.window.showErrorMessage(`❌ Échec vers ${target.label}`);
            }
        }
        
        if (successCount > 0) {
            vscode.window.showInformationMessage(`✅ Envoi réussi vers ${successCount} destinataire(s)`);
        }
    });
}

/**
 * Prépare les informations du fichier sans le contenu
 */
async function prepareFileInfo(uri, allUris) {
    const editor = vscode.window.activeTextEditor;

    // Cas 1 : Extrait de code
    if (editor && !editor.selection.isEmpty) {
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

    // Cas 2 : Sélection multiple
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
                } catch (err) {}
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

    // Cas 3 : Un seul élément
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
            } else {
                return {
                    filename: path.basename(uri.fsPath),
                    isFolder: false,
                    isMultiple: false,
                    isSnippet: false,
                    size: stats.size,
                    itemCount: 1
                };
            }
        } catch (err) {
            return null;
        }
    }

    return null;
}

/**
 * Construit le contenu à envoyer
 */
async function buildContent(uri, allUris, fileInfo) {
    const editor = vscode.window.activeTextEditor;

    if (fileInfo.isSnippet && editor && !editor.selection.isEmpty) {
        return Buffer.from(editor.document.getText(editor.selection), 'utf8').toString('base64');
    }

    if (fileInfo.isMultiple && allUris && Array.isArray(allUris)) {
        return await zipSelectedItemsToMemory(allUris);
    }

    if (uri && uri.fsPath) {
        try {
            const stats = fs.statSync(uri.fsPath);
            if (stats.isDirectory()) {
                return await zipDirectoryToMemory(uri.fsPath);
            } else {
                return fs.readFileSync(uri.fsPath).toString('base64');
            }
        } catch (err) {
            return null;
        }
    }

    return null;
}

function getDirectorySize(dirPath) {
    let size = 0;
    try {
        const files = fs.readdirSync(dirPath, { withFileTypes: true });
        for (const file of files) {
            const fullPath = path.join(dirPath, file.name);
            if (file.isDirectory()) {
                size += getDirectorySize(fullPath);
            } else {
                size += fs.statSync(fullPath).size;
            }
        }
    } catch (err) {}
    return size;
}

function getFileCount(dirPath) {
    let count = 0;
    try {
        const files = fs.readdirSync(dirPath, { withFileTypes: true });
        for (const file of files) {
            const fullPath = path.join(dirPath, file.name);
            if (file.isDirectory()) {
                count += getFileCount(fullPath);
            } else {
                count++;
            }
        }
    } catch (err) {}
    return count;
}

function zipDirectoryToMemory(dirPath) {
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

function zipSelectedItemsToMemory(uris) {
    return new Promise((resolve, reject) => {
        const archive = archiver('zip', { zlib: { level: 9 } });
        const buffers = [];
        archive.on('data', d => buffers.push(d));
        archive.on('end', () => resolve(Buffer.concat(buffers).toString('base64')));
        archive.on('error', err => reject(err));
        for (const u of uris) {
            try {
                const stats = fs.statSync(u.fsPath);
                if (stats.isFile()) {
                    archive.file(u.fsPath, { name: path.basename(u.fsPath) });
                } else if (stats.isDirectory()) {
                    archive.directory(u.fsPath, path.basename(u.fsPath));
                }
            } catch (err) {}
        }
        archive.finalize();
    });
}

module.exports = { sendToMultiple };