const vscode = require('vscode');
const path = require('path');

// Core
const network = require(path.join(__dirname, 'src', 'core', 'network.js'));
const discovery = require(path.join(__dirname, 'src', 'core', 'discovery.js'));
const { getPin, resetSessions } = require(path.join(__dirname, 'src', 'core', 'security.js'));

// V1
const fileTransfer = require(path.join(__dirname, 'src', 'v1', 'fileTransfer.js'));
const liveShare = require(path.join(__dirname, 'src', 'v1', 'liveShare.js'));

// V2
const classManager = require(path.join(__dirname, 'src', 'v2', 'classManager.js'));
const sessionManager = require(path.join(__dirname, 'src', 'v2', 'sessionManager.js'));
const tpManager = require(path.join(__dirname, 'src', 'v2', 'tpManager.js'));
const dashboard = require(path.join(__dirname, 'src', 'v2', 'dashboard.js'));

// ==================== ÉTAT GLOBAL ====================
let peers = [];
let isServerRunning = false;
let currentPort = 48763;
let statusBar, stopLiveButton, professorButton, studentButton;
let isLiveStreaming = false;
let isProfessorMode = false;
let isStudentMode = false;
let professorCheckInterval = null;

// ==================== ACTIVATION ====================
function activate(context) {
    console.log('✅ Omni-Share V2 activé.');

    // Status Bars
    statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 10000);
    statusBar.command = 'omni.manageConnection';
    context.subscriptions.push(statusBar);

    stopLiveButton = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 10001);
    stopLiveButton.text = "$(circle-slash) Arrêter Live";
    stopLiveButton.tooltip = "Arrêter le Live Stream en cours";
    stopLiveButton.command = 'omni.stopStream';
    stopLiveButton.hide();
    context.subscriptions.push(stopLiveButton);

    professorButton = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 10002);
    professorButton.text = "$(person) Mode Prof";
    professorButton.tooltip = "Activer le Mode Professeur";
    professorButton.command = 'omni.activateProfessor';
    professorButton.hide();
    context.subscriptions.push(professorButton);

    studentButton = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 10003);
    studentButton.text = "$(mortar-board) Rejoindre Cours";
    studentButton.tooltip = "Rejoindre un cours en cours";
    studentButton.command = 'omni.joinClass';
    studentButton.hide();
    context.subscriptions.push(studentButton);

    updateAllStatusBars();

    // ==================== COMMANDES ====================

    // Menu principal
    let manageCmd = vscode.commands.registerCommand('omni.manageConnection', async () => {
        const options = [];
        if (isServerRunning) {
            options.push({ label: "$(primitive-square) Arrêter le serveur", action: "stop" });
        } else {
            options.push({ label: "$(triangle-right) Démarrer le serveur", action: "start" });
        }
        options.push({ label: `$(device-desktop) Appareils détectés (${peers.length})`, action: "list" });

        if (isProfessorMode) {
            options.push({ label: "$(dashboard) Tableau de bord", action: "dashboard" });
            options.push({ label: "$(broadcast) Démarrer le cours (broadcast + lockdown)", action: "startClass" });
            options.push({ label: "$(close) Désactiver Mode Professeur", action: "profOff" });
        } else if (isStudentMode) {
            options.push({ label: "$(debug-step-out) Quitter le cours", action: "leaveClass" });
        } else {
            options.push({ label: "$(person-add) Activer Mode Professeur", action: "profOn" });
        }

        const choice = await vscode.window.showQuickPick(options, {
            placeHolder: `Omni-Share | PIN: ${getPin()} | ${isProfessorMode ? '👨‍🏫 Prof' : isStudentMode ? '🎒 Élève' : '👤 Libre'}`
        });
        if (!choice) return;

        switch (choice.action) {
            case "start": await startServer(currentPort); break;
            case "stop": await stopAll(); break;
            case "list": showPeers(); break;
            case "profOn": await activateProfessor(); break;
            case "profOff": await deactivateProfessor(); break;
            case "dashboard": dashboard.show(peers); break;
            case "startClass": await startClassForAll(); break;
            case "leaveClass": await leaveClass(); break;
        }
    });

    // Activer Mode Professeur
    let activateProfCmd = vscode.commands.registerCommand('omni.activateProfessor', async () => {
        await activateProfessor();
    });

    // Désactiver Mode Professeur
    let deactivateProfCmd = vscode.commands.registerCommand('omni.deactivateProfessor', async () => {
        await deactivateProfessor();
    });

    // Rejoindre un cours (élève)
    let joinClassCmd = vscode.commands.registerCommand('omni.joinClass', async () => {
        await joinClassAsStudent();
    });

    // Quitter le cours (élève)
    let leaveClassCmd = vscode.commands.registerCommand('omni.leaveClass', async () => {
        await leaveClass();
    });

    // Démarrer le cours (broadcast + lockdown)
    async function startClassForAll() {
        if (!isProfessorMode) {
            vscode.window.showWarningMessage("⚠️ Activez d'abord le Mode Professeur.");
            return;
        }

        const currentWorkspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!currentWorkspace) {
            vscode.window.showWarningMessage("⚠️ Ouvrez d'abord un dossier de projet.");
            return;
        }

        vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Démarrage du cours..." }, async () => {
            let lockedCount = 0;
            for (const peer of peers) {
                try {
                    const axios = require('axios');
                    await axios.post(`${peer.baseUrl}/api/class/lock`, {
                        professorPin: getPin()
                    }, { timeout: 5000 });
                    lockedCount++;
                } catch (err) {
                    console.error(`Échec verrouillage ${peer.name}:`, err.message);
                }
            }
            vscode.window.showInformationMessage(`🔒 Cours démarré : ${lockedCount}/${peers.length} élèves verrouillés.`);
            dashboard.show(peers);
        });
    }

    // Rejoindre en tant qu'élève
    async function joinClassAsStudent() {
        if (!isServerRunning) {
            vscode.window.showWarningMessage("⚠️ Démarrez d'abord le serveur.");
            return;
        }

        // Cherche un prof actif
        let foundProf = null;
        for (const peer of peers) {
            try {
                const axios = require('axios');
                const response = await axios.get(`${peer.baseUrl}/api/class/professor/status`, { timeout: 3000 });
                if (response.data.hasActiveProfessor) {
                    foundProf = { name: response.data.professorName, baseUrl: peer.baseUrl, sessionId: response.data.sessionId };
                    break;
                }
            } catch (err) {}
        }

        if (!foundProf) {
            vscode.window.showInformationMessage("📡 Aucun cours actif détecté sur le réseau.");
            return;
        }

        const pinInput = await vscode.window.showInputBox({
            prompt: `PIN affiché sur le PC du professeur (${foundProf.name})`,
            placeHolder: "PIN (4 chiffres)",
            ignoreFocusOut: true,
            validateInput: v => /^\d{4}$/.test(v) ? null : "4 chiffres requis"
        });

        if (!pinInput) return;

        // Vérifie le PIN auprès du professeur
        try {
            const axios = require('axios');
            const response = await axios.post(`${foundProf.baseUrl}/api/class/verify-pin`, {
                pin: pinInput,
                studentName: require('os').hostname()
            }, { timeout: 5000 });

            if (response.data.valid) {
                isStudentMode = true;
                vscode.commands.executeCommand('setContext', 'omni:isStudentMode', true);
                updateAllStatusBars();
                vscode.window.showInformationMessage(`🎒 Vous avez rejoint le cours de ${foundProf.name}.`);
            } else {
                vscode.window.showErrorMessage("❌ PIN incorrect.");
            }
        } catch (err) {
            vscode.window.showErrorMessage("❌ Impossible de vérifier le PIN. Le professeur est-il disponible ?");
        }
    }

    // Quitter le cours (élève)
    async function leaveClass() {
        isStudentMode = false;
        vscode.commands.executeCommand('setContext', 'omni:isStudentMode', false);

        // Restaure le workspace original
        await sessionManager.restoreOriginalWorkspace(false);

        updateAllStatusBars();
        vscode.window.showInformationMessage("🏠 Vous avez quitté le cours.");
    }

    // ==================== ENVOI FICHIERS V1 ====================
    let sendCmd = vscode.commands.registerCommand('omni.send', async (uri, allUris) => {
        if (!isServerRunning) { vscode.window.showWarningMessage("⚠️ Démarrez le serveur."); return; }
        if (peers.length === 0) { vscode.window.showWarningMessage("📡 Aucun appareil détecté."); return; }
        await fileTransfer.sendToMultiple(uri, peers, allUris);
    });

    // ==================== LIVE STREAM V1 ====================
    let streamCmd = vscode.commands.registerCommand('omni.startStream', async () => {
        if (!isServerRunning) { vscode.window.showWarningMessage("⚠️ Démarrez le serveur."); return; }
        if (peers.length === 0) { vscode.window.showWarningMessage("📡 Aucun appareil détecté."); return; }

        if (isLiveStreaming) {
            const r = await vscode.window.showWarningMessage("Un Live Stream est déjà en cours. L'arrêter ?", "Oui", "Non");
            if (r !== "Oui") return;
            await liveShare.stopStreaming();
            isLiveStreaming = false;
            updateAllStatusBars();
        }

        const items = peers.map(p => ({ label: `$(device-desktop) ${p.name}`, description: p.baseUrl, peer: p }));
        const choice = await vscode.window.showQuickPick(items, { placeHolder: "Choisissez le destinataire du Live Stream" });
        if (choice) {
            const success = await liveShare.startStreaming(choice.peer);
            if (success) { isLiveStreaming = true; updateAllStatusBars(); }
        }
    });

    let stopStreamCmd = vscode.commands.registerCommand('omni.stopStream', async () => {
        if (!isLiveStreaming) { vscode.window.showInformationMessage("Aucun Live Stream en cours."); return; }
        await liveShare.stopStreaming();
        isLiveStreaming = false;
        updateAllStatusBars();
        vscode.window.showInformationMessage("⏹️ Live Stream arrêté.");
    });

    let extractCmd = vscode.commands.registerCommand('omni.extractCode', async () => {
        await liveShare.extractStreamedCode();
    });

    // ==================== COMMANDES V2 ====================
    let launchTPCmd = vscode.commands.registerCommand('omni.launchTP', async (uri) => {
        if (!isProfessorMode) { vscode.window.showWarningMessage("⚠️ Activez d'abord le Mode Professeur."); return; }
        if (!uri || !uri.fsPath) { vscode.window.showWarningMessage("⚠️ Clic droit sur un dossier dans l'explorateur."); return; }
        await tpManager.distributeTP(uri.fsPath, peers);
    });

    let collectTPCmd = vscode.commands.registerCommand('omni.collectTP', async () => {
        if (!isProfessorMode) return;
        await tpManager.collectTP(peers);
    });

    let stopTPCmd = vscode.commands.registerCommand('omni.stopTP', async () => {
        if (!isProfessorMode) return;
        await tpManager.stopTP(peers);
    });

    let giveHandCmd = vscode.commands.registerCommand('omni.giveHand', async () => {
        if (!isProfessorMode) return;
        await classManager.giveHand(peers);
    });

    let raiseHandCmd = vscode.commands.registerCommand('omni.raiseHand', async () => {
        if (!isStudentMode) {
            vscode.window.showWarningMessage("⚠️ Vous devez être en Mode Élève pour lever la main.");
            return;
        }
        await classManager.raiseHand(peers);
    });

    let dashboardCmd = vscode.commands.registerCommand('omni.openDashboard', () => {
        dashboard.show(peers);
    });

    // ==================== ENREGISTREMENT ====================
    context.subscriptions.push(
        manageCmd, activateProfCmd, deactivateProfCmd, joinClassCmd, leaveClassCmd,
        sendCmd, streamCmd, stopStreamCmd, extractCmd,
        launchTPCmd, collectTPCmd, stopTPCmd, giveHandCmd, raiseHandCmd, dashboardCmd
    );

    // ==================== DÉTECTION PROF (élèves) ====================
    network.onProfessorDetected(async (profInfo) => {
        if (isProfessorMode || isStudentMode) return;

        const join = await vscode.window.showInformationMessage(
            `👨‍🏫 ${profInfo.name} a activé le Mode Professeur. Rejoindre le cours ?`,
            "Rejoindre", "Ignorer"
        );

        if (join === "Rejoindre") {
            await joinClassAsStudent();
        }
    });

    // ==================== VÉRIFICATION RETARDATAIRES ====================
    professorCheckInterval = setInterval(async () => {
        if (isProfessorMode || isStudentMode || !isServerRunning) return;

        for (const peer of peers) {
            try {
                const axios = require('axios');
                const response = await axios.get(`${peer.baseUrl}/api/class/professor/status`, { timeout: 2000 });
                if (response.data.hasActiveProfessor) {
                    studentButton.show();
                    studentButton.tooltip = `Rejoindre le cours de ${response.data.professorName}`;
                    return;
                }
            } catch (err) {}
        }
        studentButton.hide();
    }, 5000);

    // ==================== DÉMARRAGE AUTO ====================
    startServer(currentPort);
}

// ==================== FONCTIONS ====================

async function activateProfessor() {
    if (!isServerRunning) { vscode.window.showWarningMessage("⚠️ Démarrez d'abord le serveur."); return; }
    if (isProfessorMode) { vscode.window.showInformationMessage("👨‍🏫 Vous êtes déjà en Mode Professeur."); return; }

    const password = await vscode.window.showInputBox({
        prompt: 'Code administrateur pour activer le Mode Professeur',
        password: true,
        placeHolder: 'Code admin (défaut: omni-admin-2024)',
        ignoreFocusOut: true
    });

    if (!password) return;

    if (password !== 'omni-admin-2024') {
        vscode.window.showErrorMessage('❌ Code administrateur incorrect.');
        return;
    }

    isProfessorMode = true;
    vscode.commands.executeCommand('setContext', 'omni:isProfessorMode', true);

    // Annonce aux pairs qu'un prof est actif
    for (const peer of peers) {
        try {
            const axios = require('axios');
            await axios.post(`${peer.baseUrl}/api/class/professor/announce`, {
                professorName: require('os').hostname(),
                sessionId: Date.now().toString()
            }, { timeout: 3000 });
        } catch (err) {}
    }

    updateAllStatusBars();
    dashboard.show(peers);
    vscode.window.showInformationMessage('👨‍🏫 Mode Professeur activé ! Utilisez "Démarrer le cours" pour verrouiller les élèves.');
}

async function deactivateProfessor() {
    // Annonce la fin aux pairs
    for (const peer of peers) {
        try {
            const axios = require('axios');
            await axios.post(`${peer.baseUrl}/api/class/professor/end`, {}, { timeout: 3000 });
        } catch (err) {}
    }

    isProfessorMode = false;
    vscode.commands.executeCommand('setContext', 'omni:isProfessorMode', false);
    updateAllStatusBars();
    vscode.window.showInformationMessage('👨‍🏫 Mode Professeur désactivé.');
}

async function startServer(port) {
    try {
        network.startServer(port);
        currentPort = port;
        isServerRunning = true;
        updateAllStatusBars();
        discovery.startDiscovery(currentPort, (newPeer) => {
            if (!peers.find(p => p.baseUrl === newPeer.baseUrl)) {
                peers.push(newPeer);
                updateAllStatusBars();
            }
        });
        vscode.window.showInformationMessage(`✔ Serveur Omni-Share démarré (Port: ${currentPort})`);
    } catch (err) {
        if (port < 48773) await startServer(port + 1);
        else vscode.window.showErrorMessage("❌ Impossible de démarrer le serveur.");
    }
}

async function stopAll() {
    if (isLiveStreaming) { await liveShare.stopStreaming(); isLiveStreaming = false; }
    if (isProfessorMode) { await deactivateProfessor(); }
    if (isStudentMode) { await leaveClass(); }
    discovery.stopDiscovery();
    network.stopServer();
    resetSessions();
    peers = [];
    isServerRunning = false;
    updateAllStatusBars();
    vscode.window.showWarningMessage("$(circle-slash) Serveur Omni-Share arrêté.");
}

function showPeers() {
    if (peers.length === 0) { vscode.window.showInformationMessage("📡 Aucun appareil détecté."); return; }
    const items = peers.map(p => ({ label: `$(device-desktop) ${p.name}`, description: p.baseUrl }));
    vscode.window.showQuickPick(items, { placeHolder: `${peers.length} appareil(s) détecté(s)` });
}

function updateAllStatusBars() {
    // Barre principale
    if (isProfessorMode) {
        statusBar.text = `$(zap) Omni-Class Prof | PIN: ${getPin()}`;
        statusBar.color = "#ffaa00";
    } else if (isStudentMode) {
        statusBar.text = `$(lock) Omni-Class Élève | PIN: ${getPin()}`;
        statusBar.color = "#569cd6";
    } else if (isServerRunning) {
        statusBar.text = `$(zap) Omni: On | PIN: ${getPin()}`;
        statusBar.color = "#4af391";
    } else {
        statusBar.text = `$(circle-outline) Omni: Off`;
        statusBar.color = "#ffffff";
    }
    statusBar.show();

    // Bouton Stop Live
    if (isLiveStreaming) stopLiveButton.show();
    else stopLiveButton.hide();

    // Bouton Prof
    if (isProfessorMode) {
        professorButton.text = "$(person-filled) Prof Actif";
        professorButton.color = "#ffaa00";
        professorButton.show();
    } else if (!isStudentMode && isServerRunning) {
        professorButton.text = "$(person) Mode Prof";
        professorButton.color = "#ffffff";
        professorButton.show();
    } else {
        professorButton.hide();
    }

    // Bouton Élève
    if (!isProfessorMode && !isStudentMode && isServerRunning) {
        studentButton.show();
    } else if (isStudentMode) {
        studentButton.text = "$(debug-step-out) Quitter Cours";
        studentButton.color = "#ff4d4d";
        studentButton.command = 'omni.leaveClass';
        studentButton.show();
    } else {
        studentButton.hide();
    }
}

function deactivate() {
    if (professorCheckInterval) clearInterval(professorCheckInterval);
    stopAll();
}

module.exports = { activate, deactivate };