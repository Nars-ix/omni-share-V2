const vscode = require('vscode');
const path = require('path');
const os = require('os');
const axios = require('axios');

// Core
const network = require(path.join(__dirname, 'src', 'core', 'network.js'));
const discovery = require(path.join(__dirname, 'src', 'core', 'discovery.js'));
const hotspotManager = require(path.join(__dirname, 'src', 'core', 'hotspotManager.js'));
const security = require(path.join(__dirname, 'src', 'core', 'security.js'));

// V1 (Partage 1->1 / 1->N, Correction Entraide, Projecteur)
const fileTransfer = require(path.join(__dirname, 'src', 'v1', 'fileTransfer.js'));
const liveShare = require(path.join(__dirname, 'src', 'v1', 'liveShare.js'));

// V2 (Espace Professeur & Classe)
const classManager = require(path.join(__dirname, 'src', 'v2', 'classManager.js'));
const sessionManager = require(path.join(__dirname, 'src', 'v2', 'sessionManager.js'));
const tpManager = require(path.join(__dirname, 'src', 'v2', 'tpManager.js'));
const dashboard = require(path.join(__dirname, 'src', 'v2', 'dashboard.js'));

const ADMIN_HASH_KEY = 'omniShare.professorAdminHash.v1';

// ==================== ÉTAT GLOBAL ====================
let extensionContext = null;
let peers = [];
let joinedStudents = [];
let raisedHands = [];
let isServerRunning = false;
let currentPort = 48763;
let isProfessorMode = false;
let isStudentMode = false;
let professorCheckInterval = null;

// Barre de statut minimaliste : 1 bouton principal + 1 bouton d'action contextuel si actif
let mainStatusBar, actionStatusBar, profStatusBar;

function getConfig() {
    const cfg = vscode.workspace.getConfiguration('omniShare');
    return {
        port: cfg.get('port', 48763),
        hotspotSsidPrefix: cfg.get('hotspotSsidPrefix', 'Omni-Class')
    };
}

function buildViewState() {
    return {
        isServerRunning,
        isProfessorMode,
        isStudentMode,
        pin: security.getPin(),
        port: currentPort,
        activeIp: discovery.getActiveIP(),
        hotspot: hotspotManager.getHotspotState(),
        live: liveShare.getLiveState(),
        peers,
        joinedStudents,
        raisedHands
    };
}

function syncViews() {
    dashboard.update(buildViewState());
}

function getActiveStudents() {
    return joinedStudents.length > 0 ? joinedStudents : peers;
}

// ==================== ACTIVATION ====================
async function activate(context) {
    console.log('✅ Omni-Share V2.3 activé.');
    extensionContext = context;
    sessionManager.init(context);

    currentPort = getConfig().port;

    // Restaure une session après rechargement de fenêtre
    const saved = sessionManager.getState();
    if (saved.role === 'professor') {
        isProfessorMode = true;
        global.isProfessorActive = true;
        global.professorName = os.hostname();
        global.professorSessionId = saved.sessionId || Date.now().toString();
        if (saved.classToken && saved.classKeyBase64) {
            security.setClassSession(saved.classToken, saved.classKeyBase64);
        } else {
            const cs = security.createClassSession();
            await sessionManager.saveState({ classToken: cs.token, classKeyBase64: cs.keyBase64 });
        }
        vscode.commands.executeCommand('setContext', 'omni:isProfessorMode', true);
    } else if (saved.role === 'student') {
        isStudentMode = true;
        if (saved.classToken && saved.classKeyBase64) {
            security.setClassSession(saved.classToken, saved.classKeyBase64);
        }
        vscode.commands.executeCommand('setContext', 'omni:isStudentMode', true);
    }

    // Barre de statut épurée (zéro surcharge pour un étudiant)
    mainStatusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 10000);
    mainStatusBar.command = 'omni.manageConnection';
    context.subscriptions.push(mainStatusBar);

    actionStatusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 10001);
    actionStatusBar.hide();
    context.subscriptions.push(actionStatusBar);

    profStatusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 10002);
    profStatusBar.text = '$(dashboard) Dashboard Prof';
    profStatusBar.color = '#ffaa00';
    profStatusBar.command = 'omni.openDashboard';
    profStatusBar.hide();
    context.subscriptions.push(profStatusBar);

    // Synchro automatique des vues & barre de statut
    hotspotManager.onHotspotChange(() => {
        const hs = hotspotManager.getHotspotState();
        if (hs.active && hs.ip) discovery.setPreferredIP(hs.ip);
        updateStatusBar();
        syncViews();
    });

    liveShare.onLiveStateChange(() => {
        updateStatusBar();
        syncViews();
    });

    network.onReceiverSessionChange(() => {
        updateStatusBar();
    });

    // Actions venant de la carte Wi-Fi ou du Dashboard Professeur
    dashboard.setActionHandler(async (msg) => {
        switch (msg.command) {
            case 'toggleHotspot':
                await toggleHotspot();
                break;
            case 'addPeerByIp':
                await addPeerByIp();
                break;
            case 'startProjector':
                await startProjectorFlow({ allowSave: msg.allowSave, isClassSession: isProfessorMode });
                break;
            case 'stopProjector':
                await liveShare.stopProjector(false);
                break;
            case 'revokeControl':
                await liveShare.revokeProjectorControl(false);
                break;
            case 'distributeTP': {
                const picked = await vscode.window.showOpenDialog({
                    canSelectFolders: true,
                    canSelectFiles: false,
                    canSelectMany: false,
                    openLabel: 'Distribuer ce dossier TP'
                });
                if (picked?.[0]) await tpManager.distributeTP(picked[0].fsPath, getActiveStudents());
                break;
            }
            case 'collectTP':
                await tpManager.collectTP(getActiveStudents());
                break;
            case 'stopTP':
                await tpManager.stopTP(getActiveStudents());
                break;
            case 'endClass':
                await deactivateProfessor();
                break;
            case 'giveHandTo': {
                const pool = [...joinedStudents, ...peers];
                const target = pool.find(p => (msg.baseUrl && p.baseUrl === msg.baseUrl) || (msg.ip && p.ip === msg.ip));
                if (target) {
                    if (liveShare.getLiveState().isProjecting) {
                        await liveShare.grantProjectorControl(target);
                    } else {
                        await classManager.giveHand(pool, target);
                    }
                    raisedHands = raisedHands.filter(h => h.ip !== target.ip);
                    syncViews();
                }
                break;
            }
            case 'dismissHand':
                raisedHands = raisedHands.filter(h => h.id !== msg.id);
                syncViews();
                break;
        }
    });

    // Événements réseau Classe
    network.onStudentJoined((student) => {
        if (!joinedStudents.find(s => s.ip === student.ip)) joinedStudents.push(student);
        if (!peers.find(p => p.baseUrl === student.baseUrl)) {
            peers.push({ name: student.name, ip: student.ip, baseUrl: student.baseUrl, lastSeen: Date.now(), manual: false });
        }
        vscode.window.showInformationMessage(`🎒 ${student.name} a rejoint le cours.`);
        updateStatusBar();
        syncViews();
    });

    network.onHandRaised((hand) => {
        raisedHands.unshift(hand);
        syncViews();
    });

    network.onClassEnded(async () => {
        if (isStudentMode) {
            isStudentMode = false;
            security.clearClassSession();
            vscode.commands.executeCommand('setContext', 'omni:isStudentMode', false);
            await sessionManager.clearState();
            updateStatusBar();
            syncViews();
        }
    });

    network.onProfessorDetected(async (profInfo) => {
        if (isProfessorMode || isStudentMode) return;
        const join = await vscode.window.showInformationMessage(
            `👨‍🏫 Le professeur ${profInfo.name} a ouvert un cours. Rejoindre ?`,
            'Rejoindre le cours',
            'Plus tard'
        );
        if (join === 'Rejoindre le cours') {
            await joinClassAsStudent(profInfo);
        }
    });

    // ==================== MENU PRINCIPAL SIMPLE ====================
    const manageCmd = vscode.commands.registerCommand('omni.manageConnection', async () => {
        const hs = hotspotManager.getHotspotState();
        const live = liveShare.getLiveState();
        const receiver = network.getReceiverSession();
        const options = [];

        // Si une séance live/projection est en cours, proposer de l'arrêter en premier
        if (live.isCorrecting) {
            options.push({ label: `$(circle-slash) Terminer la correction avec ${live.correctionPeer}`, action: 'stopCorrection' });
        }
        if (live.isProjecting) {
            options.push({ label: `$(circle-slash) Arrêter la projection (${live.projectorViewerCount} écran(s))`, action: 'stopProjector' });
        }
        if (receiver) {
            options.push({
                label: receiver.mode === 'correction' ? '$(circle-slash) Quitter la correction en cours' : '$(circle-slash) Fermer la projection',
                action: 'leaveReceiver'
            });
        }

        // Actions principales ultra-claires pour tout étudiant
        options.push({
            label: `$(cloud-upload) Partager un fichier / code (1 → 1 ou Tous)`,
            description: `${peers.length} camarade(s) disponible(s)`,
            action: 'send'
        });

        if (!live.isCorrecting) {
            options.push({
                label: '$(tools) Demander une correction en direct (Entraide)',
                description: 'Un camarade corrige votre fichier sans rien enregistrer chez lui',
                action: 'startCorrection'
            });
        }

        if (!live.isProjecting) {
            options.push({
                label: '$(screen-full) Projeter mon code à la salle (Mode Projecteur)',
                description: 'Affiche votre éditeur dans le VS Code de toute la salle',
                action: 'startProjector'
            });
        }

        options.push({
            label: hs.active ? `$(radio-tower) Wi-Fi de la salle actif : ${hs.ssid}` : '$(radio-tower) Créer un Wi-Fi de salle (sans routeur)',
            description: hs.active ? 'Voir le QR Code ou arrêter' : 'Connecter la salle sans Internet',
            action: 'wifiCard'
        });

        // Espace cours (élève ou prof)
        if (isProfessorMode) {
            options.push({ label: '$(dashboard) Ouvrir le Tableau de bord Professeur', action: 'profDashboard' });
            options.push({ label: '$(close) Quitter le Mode Professeur', action: 'profOff' });
        } else if (isStudentMode) {
            options.push({ label: '$(megaphone) Lever la main (demander la parole)', action: 'raiseHand' });
            options.push({ label: '$(debug-step-out) Quitter le cours', action: 'leaveClass' });
        } else {
            options.push({ label: '$(mortar-board) Rejoindre le cours du professeur', action: 'joinClass' });
            options.push({ label: '$(person) Espace Professeur (Cours, Projecteur & TP)', action: 'profOn' });
        }

        options.push({ label: '$(settings-gear) Options réseau & serveur…', action: 'advanced' });

        const choice = await vscode.window.showQuickPick(options, {
            placeHolder: isServerRunning
                ? `Omni-Share · PIN : ${security.getPin()} · ${peers.length} appareil(s) autour`
                : 'Omni-Share est en pause'
        });
        if (!choice) return;

        switch (choice.action) {
            case 'send': await vscode.commands.executeCommand('omni.send'); break;
            case 'startCorrection': await startCorrectionFlow(); break;
            case 'stopCorrection': await liveShare.stopCorrection(false); break;
            case 'startProjector': await startProjectorFlow({ isClassSession: isProfessorMode }); break;
            case 'stopProjector': await liveShare.stopProjector(false); break;
            case 'leaveReceiver': await network.cleanupActiveStream({ offerSave: false, notifyHost: true }); break;
            case 'wifiCard': await openWifiCard(); break;
            case 'profDashboard': await dashboard.showProfessorDashboard(buildViewState()); break;
            case 'profOn': await activateProfessor(); break;
            case 'profOff': await deactivateProfessor(); break;
            case 'joinClass': await joinClassAsStudent(); break;
            case 'raiseHand': await raiseHandAsStudent(); break;
            case 'leaveClass': await leaveClass(); break;
            case 'advanced': await showAdvancedMenu(); break;
        }
    });

    // ==================== COMMANDES ENREGISTRÉES ====================
    const sendCmd = vscode.commands.registerCommand('omni.send', async (uri, allUris) => {
        if (!await ensureServerRunning()) return;
        if (peers.length === 0) {
            vscode.window.showWarningMessage("📡 Aucun camarade détecté. Connectez-vous au même Wi-Fi ou créez un Wi-Fi de salle.");
            return;
        }
        await fileTransfer.sendToMultiple(uri, peers, allUris);
    });

    const startStreamCmd = vscode.commands.registerCommand('omni.startStream', startCorrectionFlow);
    const stopStreamCmd = vscode.commands.registerCommand('omni.stopStream', stopAnyLiveSession);
    const startProjectorCmd = vscode.commands.registerCommand('omni.startProjector', () => startProjectorFlow({ isClassSession: isProfessorMode }));
    const extractCmd = vscode.commands.registerCommand('omni.extractCode', () => liveShare.extractStreamedCode());
    const toggleHotspotCmd = vscode.commands.registerCommand('omni.toggleHotspot', toggleHotspot);
    const addPeerCmd = vscode.commands.registerCommand('omni.addPeerByIp', addPeerByIp);
    const selectIfaceCmd = vscode.commands.registerCommand('omni.selectInterface', pickNetworkInterface);
    const activateProfCmd = vscode.commands.registerCommand('omni.activateProfessor', activateProfessor);
    const deactivateProfCmd = vscode.commands.registerCommand('omni.deactivateProfessor', deactivateProfessor);
    const joinClassCmd = vscode.commands.registerCommand('omni.joinClass', () => joinClassAsStudent());
    const leaveClassCmd = vscode.commands.registerCommand('omni.leaveClass', leaveClass);
    const raiseHandCmd = vscode.commands.registerCommand('omni.raiseHand', raiseHandAsStudent);

    const launchTPCmd = vscode.commands.registerCommand('omni.launchTP', async (uri) => {
        if (!isProfessorMode) { vscode.window.showWarningMessage("⚠️ Réservé au Mode Professeur."); return; }
        let targetPath = uri?.fsPath;
        if (!targetPath) {
            const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false });
            if (!picked?.[0]) return;
            targetPath = picked[0].fsPath;
        }
        await tpManager.distributeTP(targetPath, getActiveStudents());
    });

    const collectTPCmd = vscode.commands.registerCommand('omni.collectTP', async () => {
        if (isProfessorMode) await tpManager.collectTP(getActiveStudents());
    });

    const stopTPCmd = vscode.commands.registerCommand('omni.stopTP', async () => {
        if (isProfessorMode) await tpManager.stopTP(getActiveStudents());
    });

    const giveHandCmd = vscode.commands.registerCommand('omni.giveHand', async () => {
        if (!isProfessorMode) return;
        const pool = getActiveStudents();
        if (!pool.length) { vscode.window.showWarningMessage('📡 Aucun élève connecté.'); return; }
        const picked = await vscode.window.showQuickPick(
            pool.map(p => ({ label: `💻 ${p.name}`, peer: p })),
            { placeHolder: 'Donner la main à quel élève ?' }
        );
        if (!picked) return;
        if (liveShare.getLiveState().isProjecting) {
            await liveShare.grantProjectorControl(picked.peer);
        } else {
            await classManager.giveHand(pool, picked.peer);
        }
    });

    const dashboardCmd = vscode.commands.registerCommand('omni.openDashboard', async () => {
        if (!isProfessorMode) {
            const ok = await activateProfessor();
            if (!ok) return;
        }
        await dashboard.showProfessorDashboard(buildViewState());
    });

    context.subscriptions.push(
        manageCmd, sendCmd, startStreamCmd, stopStreamCmd, startProjectorCmd, extractCmd,
        toggleHotspotCmd, addPeerCmd, selectIfaceCmd,
        activateProfCmd, deactivateProfCmd, joinClassCmd, leaveClassCmd, raiseHandCmd,
        launchTPCmd, collectTPCmd, stopTPCmd, giveHandCmd, dashboardCmd
    );

    // Détection automatique si un prof ouvre un cours
    professorCheckInterval = setInterval(async () => {
        if (isProfessorMode || isStudentMode || !isServerRunning) return;
        for (const peer of peers) {
            try {
                const res = await axios.get(`${peer.baseUrl}/api/class/professor/status`, { timeout: 2000 });
                if (res.data.hasActiveProfessor) {
                    updateStatusBar(res.data.professorName);
                    return;
                }
            } catch {}
        }
    }, 6000);

    updateStatusBar();
    await startServer(currentPort);
}

// ==================== FLUX SIMPLES ====================

async function ensureServerRunning() {
    if (isServerRunning) return true;
    return await startServer(currentPort);
}

async function showAdvancedMenu() {
    const options = [
        isServerRunning
            ? { label: '$(primitive-square) Mettre Omni-Share en pause (coupe serveur & Wi-Fi)', action: 'stop' }
            : { label: '$(triangle-right) Démarrer Omni-Share', action: 'start' },
        { label: '$(plug) Connecter un PC manuellement par adresse IP', action: 'addIp' },
        { label: '$(globe) Changer d\'interface réseau', action: 'iface' },
        { label: `$(device-desktop) Voir les appareils détectés (${peers.length})`, action: 'peers' }
    ];
    const choice = await vscode.window.showQuickPick(options, {
        placeHolder: `Mon adresse : ${discovery.getActiveIP()}:${currentPort}`
    });
    if (!choice) return;
    if (choice.action === 'start') await startServer(currentPort);
    else if (choice.action === 'stop') await stopAll();
    else if (choice.action === 'addIp') await addPeerByIp();
    else if (choice.action === 'iface') await pickNetworkInterface();
    else if (choice.action === 'peers') showPeers();
}

async function startCorrectionFlow() {
    if (!await ensureServerRunning()) return;
    if (peers.length === 0) {
        vscode.window.showWarningMessage("📡 Aucun camarade détecté sur le réseau.");
        return;
    }
    const picked = await vscode.window.showQuickPick(
        peers.map(p => ({ label: `$(device-desktop) ${p.name}`, description: p.ip || p.baseUrl, peer: p })),
        { placeHolder: 'Quel camarade doit corriger votre fichier en direct ?' }
    );
    if (!picked) return;
    await liveShare.startCorrection(picked.peer, currentPort);
}

async function startProjectorFlow(options = {}) {
    if (!await ensureServerRunning()) return;
    const targets = isProfessorMode ? getActiveStudents() : peers;
    await liveShare.startProjector(targets, currentPort, options);
}

async function stopAnyLiveSession() {
    const live = liveShare.getLiveState();
    const receiver = network.getReceiverSession();
    if (live.isCorrecting) await liveShare.stopCorrection(false);
    if (live.isProjecting) await liveShare.stopProjector(false);
    if (receiver) await network.cleanupActiveStream({ offerSave: false, notifyHost: true });
    updateStatusBar();
}

async function openWifiCard() {
    await ensureServerRunning();
    if (!hotspotManager.getHotspotState().active) {
        await toggleHotspot(false);
    }
    await dashboard.showWifiCard(buildViewState());
}

async function toggleHotspot(openCard = true) {
    const state = hotspotManager.getHotspotState();
    if (state.active) {
        await hotspotManager.stopHotspot();
        vscode.window.showInformationMessage('📡 Wi-Fi de la salle arrêté.');
        return;
    }

    // Correction bug capture #3 : démarre automatiquement Omni-Share s'il était Off !
    await ensureServerRunning();

    const cfg = getConfig();
    await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Création du Wi-Fi de la salle…' },
        async () => {
            try {
                const hs = await hotspotManager.startHotspot({ ssidPrefix: cfg.hotspotSsidPrefix });
                vscode.window.showInformationMessage(`📡 Wi-Fi « ${hs.ssid} » prêt ! Mot de passe : ${hs.passphrase}`);
                if (openCard) {
                    if (isProfessorMode) await dashboard.showProfessorDashboard(buildViewState());
                    else await dashboard.showWifiCard(buildViewState());
                }
            } catch (err) {
                vscode.window.showWarningMessage(`⚠️ ${err.message}`);
            }
        }
    );
}

async function addPeerByIp() {
    await ensureServerRunning();
    const input = await vscode.window.showInputBox({
        prompt: 'Adresse IP du PC à rejoindre (ex: 192.168.137.1)',
        placeHolder: '192.168.137.1',
        ignoreFocusOut: true
    });
    if (!input) return;

    const trimmed = input.trim().replace(/^https?:\/\//i, '');
    const [ip, portStr] = trimmed.split(':');
    const port = Number(portStr) || currentPort;
    const baseUrl = `http://${ip}:${port}`;

    try {
        const res = await axios.get(`${baseUrl}/api/ping`, { timeout: 4000 });
        const peerObj = {
            name: res.data?.name || ip,
            ip,
            port,
            baseUrl,
            isProfessor: Boolean(res.data?.isProfessor),
            lastSeen: Date.now(),
            manual: true
        };
        const idx = peers.findIndex(p => p.baseUrl === baseUrl);
        if (idx >= 0) peers[idx] = peerObj;
        else peers.push(peerObj);
        updateStatusBar();
        syncViews();
        vscode.window.showInformationMessage(`✅ Connecté à ${peerObj.name}.`);
    } catch {
        vscode.window.showErrorMessage(`❌ Impossible de joindre ${ip}. Vérifiez que vous êtes sur le même Wi-Fi.`);
    }
}

async function pickNetworkInterface() {
    const ifaces = hotspotManager.listNetworkInterfaces();
    if (!ifaces.length) return;
    const choice = await vscode.window.showQuickPick(
        ifaces.map(i => ({ label: i.address, description: i.name, ip: i.address })),
        { placeHolder: 'Choisir l\'interface réseau' }
    );
    if (choice) {
        discovery.setPreferredIP(choice.ip);
        updateStatusBar();
        syncViews();
    }
}

// ==================== ESPACE PROFESSEUR & COURS ====================

async function verifyOrSetupProfessorCode() {
    const storedHash = extensionContext.globalState.get(ADMIN_HASH_KEY);
    if (!storedHash) {
        const newCode = await vscode.window.showInputBox({
            prompt: 'Créez votre mot de passe Professeur (min. 6 caractères)',
            password: true,
            placeHolder: 'Votre mot de passe personnel',
            ignoreFocusOut: true,
            validateInput: v => (v && v.length >= 6) ? null : 'Au moins 6 caractères requis'
        });
        if (!newCode) return false;
        await extensionContext.globalState.update(ADMIN_HASH_KEY, security.hashSecret(newCode));
        return true;
    }

    const entered = await vscode.window.showInputBox({
        prompt: 'Entrez votre mot de passe Professeur',
        password: true,
        ignoreFocusOut: true
    });
    if (!entered) return false;
    if (!security.verifySecret(entered, storedHash)) {
        vscode.window.showErrorMessage('❌ Mot de passe Professeur incorrect.');
        return false;
    }
    return true;
}

async function activateProfessor() {
    if (!await ensureServerRunning()) return false;
    if (isProfessorMode) {
        await dashboard.showProfessorDashboard(buildViewState());
        return true;
    }

    const ok = await verifyOrSetupProfessorCode();
    if (!ok) return false;

    const sessionId = Date.now().toString();
    const cs = security.createClassSession();
    isProfessorMode = true;
    global.isProfessorActive = true;
    global.professorName = os.hostname();
    global.professorSessionId = sessionId;
    joinedStudents = [];
    raisedHands = [];

    vscode.commands.executeCommand('setContext', 'omni:isProfessorMode', true);
    await sessionManager.saveState({
        role: 'professor',
        sessionId,
        classToken: cs.token,
        classKeyBase64: cs.keyBase64
    });

    const myBaseUrl = `http://${discovery.getActiveIP()}:${currentPort}`;
    for (const peer of peers) {
        axios.post(`${peer.baseUrl}/api/class/professor/announce`, {
            professorName: global.professorName,
            sessionId,
            professorBaseUrl: myBaseUrl
        }, { timeout: 3000 }).catch(() => {});
    }

    updateStatusBar();
    await dashboard.showProfessorDashboard(buildViewState());
    return true;
}

async function deactivateProfessor() {
    await liveShare.stopProjector(true);
    const session = security.getClassSession();
    for (const peer of getActiveStudents()) {
        axios.post(`${peer.baseUrl}/api/class/professor/end`, {}, {
            timeout: 3000,
            headers: session ? { 'x-omni-class-token': session.token } : {}
        }).catch(() => {});
    }

    isProfessorMode = false;
    global.isProfessorActive = false;
    global.professorName = "";
    global.professorSessionId = "";
    joinedStudents = [];
    raisedHands = [];
    security.clearClassSession();
    vscode.commands.executeCommand('setContext', 'omni:isProfessorMode', false);
    await sessionManager.clearState();
    dashboard.closeProfessorDashboard();
    updateStatusBar();
    vscode.window.showInformationMessage('👨‍🏫 Cours terminé.');
}

async function joinClassAsStudent(knownProf = null) {
    if (!await ensureServerRunning()) return;

    let foundProf = knownProf;
    if (!foundProf) {
        for (const peer of peers) {
            try {
                const res = await axios.get(`${peer.baseUrl}/api/class/professor/status`, { timeout: 3000 });
                if (res.data.hasActiveProfessor) {
                    foundProf = { name: res.data.professorName, baseUrl: peer.baseUrl, sessionId: res.data.sessionId };
                    break;
                }
            } catch {}
        }
    }

    if (!foundProf) {
        const action = await vscode.window.showInformationMessage(
            "📡 Aucun cours actif détecté. Vérifiez que vous êtes sur le Wi-Fi du professeur.",
            "Entrer l'IP du professeur"
        );
        if (action) {
            await addPeerByIp();
            return joinClassAsStudent();
        }
        return;
    }

    const pinInput = await vscode.window.showInputBox({
        prompt: `Code PIN affiché sur l'écran du professeur (${foundProf.name})`,
        placeHolder: "PIN à 4 chiffres",
        ignoreFocusOut: true,
        validateInput: v => /^\d{4}$/.test(v) ? null : "4 chiffres requis"
    });
    if (!pinInput) return;

    try {
        const pair = security.createEcdhKeyPair();
        const res = await axios.post(`${foundProf.baseUrl}/api/class/verify-pin`, {
            pin: pinInput,
            studentName: os.hostname(),
            studentPort: currentPort,
            clientPublicKey: pair.publicKeyBase64
        }, { timeout: 6000 });

        if (!res.data.valid || !res.data.serverPublicKey || !res.data.encryptedCredentials) {
            vscode.window.showErrorMessage(`❌ ${res.data.message || 'PIN incorrect.'}`);
            return;
        }

        const wrapKey = security.deriveAesKeyFromEcdh(pair.ecdh, res.data.serverPublicKey, 'omni-class-join');
        const { classToken, classKeyBase64 } = JSON.parse(security.decryptPayload(res.data.encryptedCredentials, wrapKey, false));

        security.setClassSession(classToken, classKeyBase64);
        isStudentMode = true;
        vscode.commands.executeCommand('setContext', 'omni:isStudentMode', true);
        await sessionManager.saveState({
            role: 'student',
            professorBaseUrl: foundProf.baseUrl,
            professorName: foundProf.name,
            sessionId: foundProf.sessionId,
            classToken,
            classKeyBase64
        });
        updateStatusBar();
        vscode.window.showInformationMessage(`🎓 Vous êtes connecté au cours de ${foundProf.name}.`);
    } catch (err) {
        vscode.window.showErrorMessage(`❌ ${err.response?.data?.message || 'Impossible de rejoindre le cours.'}`);
    }
}

async function raiseHandAsStudent() {
    if (!isStudentMode) {
        vscode.window.showWarningMessage("⚠️ Rejoignez d'abord un cours pour lever la main.");
        return;
    }
    await classManager.raiseHand(peers, sessionManager.getState().professorBaseUrl);
}

async function leaveClass() {
    isStudentMode = false;
    security.clearClassSession();
    vscode.commands.executeCommand('setContext', 'omni:isStudentMode', false);
    await network.cleanupActiveStream({ offerSave: false, notifyHost: true });
    await sessionManager.restoreOriginalWorkspace(false);
    updateStatusBar();
    vscode.window.showInformationMessage("🏠 Vous avez quitté le cours.");
}

// ==================== SERVEUR & BARRE DE STATUT ====================

function startServer(port) {
    return new Promise((resolve) => {
        network.startServer(port, async (err) => {
            if (err) {
                if (port < 48773) resolve(await startServer(port + 1));
                else resolve(false);
                return;
            }
            currentPort = port;
            isServerRunning = true;
            updateStatusBar();
            discovery.startDiscovery(
                currentPort,
                (newPeer) => {
                    const idx = peers.findIndex(p => p.baseUrl === newPeer.baseUrl);
                    if (idx >= 0) peers[idx] = { ...peers[idx], ...newPeer };
                    else peers.push(newPeer);
                    updateStatusBar();
                    syncViews();
                },
                (expiredBaseUrl) => {
                    peers = peers.filter(p => p.baseUrl !== expiredBaseUrl);
                    updateStatusBar();
                    syncViews();
                }
            );
            syncViews();
            resolve(true);
        });
    });
}

async function stopAll() {
    await stopAnyLiveSession();
    if (isProfessorMode) await deactivateProfessor();
    if (isStudentMode) await leaveClass();
    await hotspotManager.stopHotspot();
    discovery.stopDiscovery();
    network.stopServer();
    security.resetSessions();
    peers = [];
    isServerRunning = false;
    updateStatusBar();
    syncViews();
    vscode.window.showInformationMessage("⏹️ Omni-Share mis en pause.");
}

function showPeers() {
    if (!peers.length) {
        vscode.window.showInformationMessage("📡 Aucun camarade détecté autour de vous.");
        return;
    }
    vscode.window.showQuickPick(
        peers.map(p => ({ label: `💻 ${p.name}`, description: p.ip || p.baseUrl })),
        { placeHolder: `${peers.length} appareil(s) connecté(s)` }
    );
}

function updateStatusBar(detectedProfName = null) {
    const hs = hotspotManager.getHotspotState();
    const live = liveShare.getLiveState();
    const receiver = network.getReceiverSession();

    // 1. Bouton principal unique
    if (!isServerRunning) {
        mainStatusBar.text = '$(circle-outline) Omni-Share (Off)';
        mainStatusBar.color = undefined;
    } else if (isProfessorMode) {
        mainStatusBar.text = `$(mortar-board) Cours actif | PIN: ${security.getPin()}`;
        mainStatusBar.color = '#ffaa00';
    } else if (isStudentMode) {
        mainStatusBar.text = `$(mortar-board) En cours | PIN: ${security.getPin()}`;
        mainStatusBar.color = '#60a5fa';
    } else {
        const wifiTag = hs.active ? ` · 📡 ${hs.ssid}` : '';
        mainStatusBar.text = `$(zap) Omni-Share | PIN: ${security.getPin()}${wifiTag}`;
        mainStatusBar.color = '#4af391';
    }
    mainStatusBar.show();

    // 2. Bouton contextuel (uniquement quand une action rapide est utile)
    if (live.isCorrecting) {
        actionStatusBar.text = `$(circle-slash) Terminer correction (${live.correctionPeer})`;
        actionStatusBar.color = '#ef4444';
        actionStatusBar.command = 'omni.stopStream';
        actionStatusBar.show();
    } else if (live.isProjecting) {
        actionStatusBar.text = `$(circle-slash) Arrêter projection (${live.projectorViewerCount})`;
        actionStatusBar.color = '#ef4444';
        actionStatusBar.command = 'omni.stopStream';
        actionStatusBar.show();
    } else if (receiver) {
        actionStatusBar.text = receiver.mode === 'correction'
            ? '$(circle-slash) Quitter correction'
            : (receiver.canEdit ? '✋ Vous avez la main (Quitter)' : '$(circle-slash) Fermer projection');
        actionStatusBar.color = receiver.canEdit ? '#f59e0b' : '#60a5fa';
        actionStatusBar.command = 'omni.stopStream';
        actionStatusBar.show();
    } else if (isStudentMode) {
        actionStatusBar.text = '$(megaphone) Lever la main';
        actionStatusBar.color = '#f59e0b';
        actionStatusBar.command = 'omni.raiseHand';
        actionStatusBar.show();
    } else if (detectedProfName && !isProfessorMode) {
        actionStatusBar.text = `$(mortar-board) Rejoindre ${detectedProfName}`;
        actionStatusBar.color = '#60a5fa';
        actionStatusBar.command = 'omni.joinClass';
        actionStatusBar.show();
    } else {
        actionStatusBar.hide();
    }

    // 3. Bouton Dashboard Professeur : visible UNIQUEMENT en Mode Professeur
    if (isProfessorMode) profStatusBar.show();
    else profStatusBar.hide();
}

async function deactivate() {
    if (professorCheckInterval) clearInterval(professorCheckInterval);
    await liveShare.stopCorrection(true);
    await liveShare.stopProjector(true);
    await hotspotManager.stopHotspot();
    discovery.stopDiscovery();
    network.stopServer();
}

module.exports = { activate, deactivate };
