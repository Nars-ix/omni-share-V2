const vscode = require('vscode');
const axios = require('axios');
const os = require('os');
const { getClassSession } = require('../core/security');

async function giveHand(peers, targetPeer = null) {
    const session = getClassSession();
    if (!session) {
        vscode.window.showWarningMessage('⚠️ Session de classe inactive.');
        return false;
    }

    let selected = targetPeer;
    if (!selected) {
        if (!peers || peers.length === 0) {
            vscode.window.showWarningMessage('📡 Aucun élève connecté.');
            return false;
        }
        const items = peers.map(p => ({ label: `$(device-desktop) ${p.name}`, description: p.baseUrl, peer: p }));
        const choice = await vscode.window.showQuickPick(items, { placeHolder: 'Donner la main à...' });
        if (!choice) return false;
        selected = choice.peer;
    }

    try {
        await axios.post(`${selected.baseUrl}/api/class/unlock`, {}, {
            timeout: 4000,
            headers: { 'x-omni-class-token': session.token }
        });
        vscode.window.showInformationMessage(`✋ Main donnée à ${selected.name}`);
        return true;
    } catch {
        vscode.window.showErrorMessage(`❌ Impossible de donner la main à ${selected.name}`);
        return false;
    }
}

async function raiseHand(peers, professorBaseUrl = null) {
    const session = getClassSession();
    if (!session) {
        vscode.window.showWarningMessage('⚠️ Rejoignez d\'abord un cours.');
        return false;
    }

    const targets = [];
    if (professorBaseUrl) {
        targets.push(professorBaseUrl);
    } else if (Array.isArray(peers)) {
        for (const p of peers) {
            if (p.isProfessor) targets.push(p.baseUrl);
        }
        if (targets.length === 0) {
            for (const p of peers) targets.push(p.baseUrl);
        }
    }

    if (targets.length === 0) {
        vscode.window.showWarningMessage('📡 Aucun professeur joignable sur le réseau.');
        return false;
    }

    let delivered = false;
    for (const url of targets) {
        try {
            await axios.post(`${url}/api/class/handraise`, {
                studentName: os.hostname()
            }, {
                timeout: 4000,
                headers: { 'x-omni-class-token': session.token }
            });
            delivered = true;
            break;
        } catch {}
    }

    if (delivered) {
        vscode.window.showInformationMessage('✋ Main levée ! Le professeur a été notifié.');
        return true;
    }

    vscode.window.showErrorMessage('❌ Impossible de contacter le professeur.');
    return false;
}

module.exports = {
    giveHand,
    raiseHand
};
