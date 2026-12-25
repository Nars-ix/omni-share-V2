/**
 * Interfaces Webview épurées d'Omni-Share :
 * 1. Carte Wi-Fi de salle (showWifiCard) : ultra-simple pour tout étudiant (SSID + MDP + QR Code uniquement).
 * 2. Tableau de bord Professeur (showProfessorDashboard) : uniquement en Mode Professeur (Wi-Fi, Projecteur, TP, Mains levées & Donner la main).
 */

const vscode = require('vscode');
const crypto = require('crypto');

let QRCode = null;
try { QRCode = require('qrcode'); } catch {}

let profPanel = null;
let profReady = false;
let wifiPanel = null;
let wifiReady = false;
let actionHandler = null;
let lastState = null;

function setActionHandler(handler) {
    actionHandler = handler;
}

async function generateQrSvg(qrPayload) {
    if (!qrPayload || !QRCode) return '';
    try {
        return await QRCode.toString(qrPayload, {
            type: 'svg',
            width: 170,
            margin: 1,
            color: { dark: '#0f172a', light: '#ffffff' }
        });
    } catch {
        return '';
    }
}

// ==================== 1. CARTE WI-FI ULTRA-SIMPLE (ÉTUDIANT) ====================

async function showWifiCard(state) {
    lastState = state;
    if (wifiPanel) {
        wifiPanel.reveal(vscode.ViewColumn.Beside);
        if (wifiReady) await update(state);
        return;
    }

    wifiReady = false;
    wifiPanel = vscode.window.createWebviewPanel(
        'omniWifiCard',
        'Wi-Fi de la salle — Omni-Share',
        vscode.ViewColumn.Beside,
        { enableScripts: true, retainContextWhenHidden: true }
    );

    const nonce = crypto.randomBytes(16).toString('base64');
    wifiPanel.webview.html = getWifiCardHTML(nonce);

    wifiPanel.webview.onDidReceiveMessage(async (msg) => {
        if (!msg?.command) return;
        if (msg.command === 'ready') {
            wifiReady = true;
            if (lastState) await update(lastState);
            return;
        }
        if (actionHandler) {
            try { await actionHandler(msg); } catch (err) {
                vscode.window.showErrorMessage(`Omni-Share : ${err.message}`);
            }
        }
    });

    wifiPanel.onDidDispose(() => {
        wifiPanel = null;
        wifiReady = false;
    });
}

// ==================== 2. DASHBOARD PROFESSEUR (MODE PROF UNIQUEMENT) ====================

async function showProfessorDashboard(state) {
    lastState = state;
    if (profPanel) {
        profPanel.reveal(vscode.ViewColumn.Beside);
        if (profReady) await update(state);
        return;
    }

    profReady = false;
    profPanel = vscode.window.createWebviewPanel(
        'omniProfDashboard',
        'Tableau de bord Professeur — Omni-Share',
        vscode.ViewColumn.Beside,
        { enableScripts: true, retainContextWhenHidden: true }
    );

    const nonce = crypto.randomBytes(16).toString('base64');
    profPanel.webview.html = getProfessorDashboardHTML(nonce);

    profPanel.webview.onDidReceiveMessage(async (msg) => {
        if (!msg?.command) return;
        if (msg.command === 'ready') {
            profReady = true;
            if (lastState) await update(lastState);
            return;
        }
        if (actionHandler) {
            try { await actionHandler(msg); } catch (err) {
                vscode.window.showErrorMessage(`Omni-Share : ${err.message}`);
            }
        }
    });

    profPanel.onDidDispose(() => {
        profPanel = null;
        profReady = false;
    });
}

function closeProfessorDashboard() {
    if (profPanel) {
        profPanel.dispose();
        profPanel = null;
        profReady = false;
    }
}

async function update(state) {
    lastState = state;
    const qrSvg = state?.hotspot?.active ? await generateQrSvg(state.hotspot.qrPayload) : '';
    const payload = { command: 'stateUpdate', state: { ...state, qrSvg } };

    if (profPanel && profReady) {
        profPanel.webview.postMessage(payload);
    }
    if (wifiPanel && wifiReady) {
        wifiPanel.webview.postMessage(payload);
    }
}

// ==================== HTML : CARTE WI-FI SIMPLE ====================

function getWifiCardHTML(nonce) {
    return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src data:;">
<style>
  :root {
    --bg: var(--vscode-editor-background, #181a1f);
    --surface: var(--vscode-sideBar-background, #21252b);
    --border: var(--vscode-panel-border, #30363d);
    --text: var(--vscode-editor-foreground, #e6edf3);
    --muted: var(--vscode-descriptionForeground, #9aa4b2);
    --accent: #3b82f6;
    --ok: #22c55e;
    --danger: #ef4444;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--bg); color: var(--text); padding: 28px 20px; line-height: 1.5;
  }
  .card {
    max-width: 520px; margin: 0 auto; background: var(--surface);
    border: 1px solid var(--border); border-radius: 16px; padding: 26px;
    display: flex; flex-direction: column; gap: 20px; text-align: center;
  }
  h1 { font-size: 1.25rem; font-weight: 700; }
  .sub { color: var(--muted); font-size: 0.9rem; }
  .qr { background: #fff; padding: 12px; border-radius: 14px; display: inline-flex; margin: 0 auto; }
  .creds { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; text-align: left; }
  .cred { background: var(--bg); border: 1px solid var(--border); border-radius: 10px; padding: 12px; }
  .cred label { display: block; font-size: 0.75rem; color: var(--muted); margin-bottom: 4px; }
  .cred strong { font-size: 1.05rem; letter-spacing: 0.02em; }
  .btn {
    padding: 11px 18px; border-radius: 10px; border: none; font-size: 0.92rem;
    font-weight: 650; cursor: pointer; width: 100%;
  }
  .btn.primary { background: var(--accent); color: #fff; }
  .btn.danger { background: var(--danger); color: #fff; }
  .pill { display: inline-block; padding: 5px 12px; border-radius: 999px; font-size: 0.8rem; font-weight: 600; background: rgba(34,197,94,0.14); color: var(--ok); }
  .tip { font-size: 0.8rem; color: var(--muted); text-align: left; background: var(--bg); border: 1px solid var(--border); border-radius: 10px; padding: 12px; }
  .hidden { display: none !important; }
</style>
</head>
<body>
  <div class="card">
    <div>
      <h1>Réseau Wi-Fi de la salle</h1>
      <p class="sub">Les postes participants se connectent à ce réseau local sans routeur ni Internet.</p>
    </div>

    <div id="activeArea" class="hidden" style="display:flex;flex-direction:column;gap:16px;">
      <div><span class="pill">Actif · <span id="peersNum">0</span> poste(s) connecté(s)</span></div>
      <div id="qrBox" class="qr hidden"></div>
      <div class="creds">
        <div class="cred"><label>Nom du réseau (SSID)</label><strong id="ssidVal">-</strong></div>
        <div class="cred"><label>Mot de passe WPA2</label><strong id="passVal">-</strong></div>
      </div>
      <button class="btn danger" data-action="toggleHotspot">Arrêter le réseau Wi-Fi</button>
    </div>

    <div id="inactiveArea" style="display:flex;flex-direction:column;gap:14px;">
      <p class="sub">Démarrez un point d'accès local directement depuis ce poste.</p>
      <button class="btn primary" data-action="toggleHotspot">Créer le réseau Wi-Fi de la salle</button>
      <div class="tip">
        <strong>Alternative universelle :</strong><br>
        Si la carte Wi-Fi de ce poste ne prend pas en charge le mode point d'accès, activez un partage mobile <em>données cellulaires coupées</em> ou connectez les postes sur le même réseau local.
      </div>
    </div>
  </div>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (btn) vscode.postMessage({ command: btn.getAttribute('data-action') });
  });

  window.addEventListener('message', (e) => {
    const msg = e.data;
    if (!msg || msg.command !== 'stateUpdate' || !msg.state) return;
    const s = msg.state;
    const hs = s.hotspot || { active: false };
    document.getElementById('activeArea').classList.toggle('hidden', !hs.active);
    document.getElementById('inactiveArea').classList.toggle('hidden', hs.active);

    if (hs.active) {
      document.getElementById('ssidVal').textContent = hs.ssid || '-';
      document.getElementById('passVal').textContent = hs.passphrase || '-';
      document.getElementById('peersNum').textContent = String((s.peers || []).length);
      const qrBox = document.getElementById('qrBox');
      if (s.qrSvg) {
        qrBox.innerHTML = s.qrSvg;
        qrBox.classList.remove('hidden');
      } else {
        qrBox.classList.add('hidden');
      }
    }
  });
  vscode.postMessage({ command: 'ready' });
</script>
</body>
</html>`;
}

// ==================== HTML : DASHBOARD PROFESSEUR ÉPURÉ ====================

function getProfessorDashboardHTML(nonce) {
    return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src data:;">
<style>
  :root {
    --bg: var(--vscode-editor-background, #181a1f);
    --surface: var(--vscode-sideBar-background, #21252b);
    --border: var(--vscode-panel-border, #30363d);
    --text: var(--vscode-editor-foreground, #e6edf3);
    --muted: var(--vscode-descriptionForeground, #9aa4b2);
    --accent: #3b82f6;
    --warn: #f59e0b;
    --ok: #22c55e;
    --danger: #ef4444;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--bg); color: var(--text); padding: 22px; line-height: 1.5;
  }
  .wrap { max-width: 820px; margin: 0 auto; display: flex; flex-direction: column; gap: 18px; }
  .top { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; }
  .top h1 { font-size: 1.25rem; font-weight: 700; }
  .pills { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .pill { font-size: 0.8rem; font-weight: 600; padding: 5px 12px; border-radius: 999px; background: var(--surface); border: 1px solid var(--border); }
  .pill.pin { border-color: rgba(245,158,11,0.5); color: var(--warn); }

  .card {
    background: var(--surface); border: 1px solid var(--border); border-radius: 14px;
    padding: 18px 20px; display: flex; flex-direction: column; gap: 14px;
  }
  .card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  .card-title { font-size: 0.98rem; font-weight: 650; }
  .muted { color: var(--muted); font-size: 0.85rem; }
  .row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }

  .btn {
    padding: 9px 15px; border-radius: 9px; border: 1px solid var(--border);
    background: transparent; color: var(--text); font-size: 0.85rem; font-weight: 600; cursor: pointer;
  }
  .btn:hover:not(:disabled) { background: rgba(255,255,255,0.08); }
  .btn.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  .btn.ok { background: var(--ok); border-color: var(--ok); color: #0b1120; }
  .btn.warn { background: var(--warn); border-color: var(--warn); color: #111; }
  .btn.danger { background: var(--danger); border-color: var(--danger); color: #fff; }

  .wifi-grid {
    display: grid; grid-template-columns: 1fr auto; gap: 16px; align-items: center;
    padding: 14px; border-radius: 10px; background: rgba(34,197,94,0.08); border: 1px solid rgba(34,197,94,0.35);
  }
  .creds { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
  .cred { background: var(--bg); border: 1px solid var(--border); border-radius: 8px; padding: 10px; }
  .cred label { display: block; font-size: 0.72rem; color: var(--muted); }
  .cred strong { font-size: 1rem; }
  .qr { background: #fff; padding: 8px; border-radius: 10px; display: inline-flex; }

  .banner {
    padding: 12px 14px; border-radius: 10px; background: rgba(59,130,246,0.12);
    border: 1px solid rgba(59,130,246,0.4); display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  }

  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 10px; }
  .student {
    background: var(--bg); border: 1px solid var(--border); border-radius: 10px;
    padding: 12px; display: flex; flex-direction: column; gap: 8px;
  }
  .student.active-ctrl { border-color: var(--warn); background: rgba(245,158,11,0.08); }
  .hand {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 10px 14px; border-radius: 10px; background: rgba(245,158,11,0.1); border: 1px solid rgba(245,158,11,0.4);
  }
  label.check { display: inline-flex; align-items: center; gap: 8px; font-size: 0.85rem; color: var(--muted); cursor: pointer; }
  .hidden { display: none !important; }
</style>
</head>
<body>
<div class="wrap">
  <div class="top">
    <h1>Console Enseignant — Omni-Share Offline</h1>
    <div class="pills">
      <span class="pill pin">PIN de session : <strong id="pinVal">----</strong></span>
      <button class="btn danger" data-action="endClass">Clôturer la session</button>
    </div>
  </div>

  <!-- 1. Wi-Fi de la salle -->
  <section class="card">
    <div class="card-head">
      <div>
        <div class="card-title">Réseau Wi-Fi de la salle (sans routeur)</div>
        <div class="muted">Créez un point d'accès local WPA2 pour connecter la salle sans Internet.</div>
      </div>
      <button id="hsBtn" class="btn primary" data-action="toggleHotspot">Créer le réseau Wi-Fi</button>
    </div>
    <div id="hsBox" class="wifi-grid hidden">
      <div class="creds">
        <div class="cred"><label>Nom du réseau (SSID)</label><strong id="hsSsid">-</strong></div>
        <div class="cred"><label>Mot de passe WPA2</label><strong id="hsPass">-</strong></div>
      </div>
      <div id="qrBox" class="qr hidden"></div>
    </div>
  </section>

  <!-- 2. Diffusion en salle -->
  <section class="card">
    <div class="card-head">
      <div>
        <div class="card-title">Diffusion synchronisée du code (1 → toute la salle)</div>
        <div class="muted">Affiche votre fichier ouvert en temps réel dans l'éditeur de chaque participant.</div>
      </div>
      <div class="row">
        <button id="projStartBtn" class="btn primary" data-action="startProjector">Diffuser le fichier actif</button>
        <button id="projStopBtn" class="btn danger hidden" data-action="stopProjector">Arrêter la diffusion</button>
      </div>
    </div>

    <label class="check">
      <input type="checkbox" id="allowSaveCheck" checked />
      Autoriser les participants à enregistrer le fichier en fin de diffusion
    </label>

    <div id="projLiveBanner" class="banner hidden">
      <div>
        <strong id="projStatusText">Diffusion en cours</strong>
        <div id="ctrlStatusText" class="muted"></div>
      </div>
      <button id="revokeCtrlBtn" class="btn warn hidden" data-action="revokeControl">Reprendre le contrôle</button>
    </div>
  </section>

  <!-- 3. Travaux pratiques -->
  <section class="card">
    <div class="card-head">
      <div>
        <div class="card-title">Travaux pratiques &amp; évaluations</div>
        <div class="muted">Distribuez un dossier de TP à la classe puis collectez automatiquement les rendus.</div>
      </div>
    </div>
    <div class="row">
      <button class="btn primary" data-action="distributeTP">Distribuer un dossier TP</button>
      <button class="btn ok" data-action="collectTP">Collecter les rendus</button>
      <button class="btn" data-action="stopTP">Clôturer le TP</button>
    </div>
  </section>

  <!-- 4. Demandes de parole -->
  <section id="handsCard" class="card">
    <div class="card-title">Demandes de parole (<span id="handsCount">0</span>)</div>
    <div id="handsList" class="muted">Aucune demande de parole en attente.</div>
  </section>

  <!-- 5. Participants connectés -->
  <section class="card">
    <div class="card-head">
      <div class="card-title">Postes connectés (<span id="studentsCount">0</span>)</div>
      <button class="btn" data-action="addPeerByIp">Ajouter un poste par IP</button>
    </div>
    <div id="studentsGrid" class="grid">
      <div class="muted">En attente de connexion des postes participants…</div>
    </div>
  </section>
</div>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();

  function esc(str) {
    return String(str || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const command = btn.getAttribute('data-action');
    const payload = {};
    if (command === 'startProjector') {
      payload.allowSave = document.getElementById('allowSaveCheck').checked;
    }
    if (btn.dataset.baseurl) payload.baseUrl = btn.dataset.baseurl;
    if (btn.dataset.ip) payload.ip = btn.dataset.ip;
    if (btn.dataset.handid) payload.id = btn.dataset.handid;
    vscode.postMessage(Object.assign({ command }, payload));
  });

  window.addEventListener('message', (e) => {
    const msg = e.data;
    if (!msg || msg.command !== 'stateUpdate' || !msg.state) return;
    const s = msg.state;

    document.getElementById('pinVal').textContent = s.pin || '----';

    // Wi-Fi
    const hs = s.hotspot || { active: false };
    const hsBtn = document.getElementById('hsBtn');
    const hsBox = document.getElementById('hsBox');
    if (hs.active) {
      hsBtn.textContent = 'Arrêter le réseau Wi-Fi';
      hsBtn.className = 'btn danger';
      hsBox.classList.remove('hidden');
      document.getElementById('hsSsid').textContent = hs.ssid || '-';
      document.getElementById('hsPass').textContent = hs.passphrase || '-';
      const qrBox = document.getElementById('qrBox');
      if (s.qrSvg) { qrBox.innerHTML = s.qrSvg; qrBox.classList.remove('hidden'); }
      else { qrBox.classList.add('hidden'); }
    } else {
      hsBtn.textContent = 'Créer le réseau Wi-Fi';
      hsBtn.className = 'btn primary';
      hsBox.classList.add('hidden');
    }

    // Diffusion
    const live = s.live || {};
    document.getElementById('projStartBtn').classList.toggle('hidden', Boolean(live.isProjecting));
    document.getElementById('projStopBtn').classList.toggle('hidden', !live.isProjecting);
    const banner = document.getElementById('projLiveBanner');
    banner.classList.toggle('hidden', !live.isProjecting);
    if (live.isProjecting) {
      document.getElementById('projStatusText').textContent =
        '"' + (live.projectorFile || 'Fichier') + '" diffusé sur ' + (live.projectorViewerCount || 0) + ' poste(s)';
      const ctrlText = document.getElementById('ctrlStatusText');
      const revokeBtn = document.getElementById('revokeCtrlBtn');
      if (live.activeControllerName) {
        ctrlText.textContent = live.activeControllerName + ' dispose actuellement du contrôle d\\'édition.';
        revokeBtn.classList.remove('hidden');
      } else {
        ctrlText.textContent = 'Lecture seule active sur les postes. Accordez le contrôle à un participant pour une démonstration.';
        revokeBtn.classList.add('hidden');
      }
    }

    // Demandes de parole
    const hands = s.raisedHands || [];
    document.getElementById('handsCount').textContent = String(hands.length);
    const handsList = document.getElementById('handsList');
    if (!hands.length) {
      handsList.innerHTML = '<span class="muted">Aucune demande de parole en attente.</span>';
    } else {
      handsList.innerHTML = hands.map(h =>
        '<div class="hand">' +
          '<strong>' + esc(h.studentName) + '</strong>' +
          '<div class="row">' +
            '<button class="btn warn" data-action="giveHandTo" data-ip="' + esc(h.ip) + '">Accorder le contrôle</button>' +
            '<button class="btn" data-action="dismissHand" data-handid="' + esc(h.id) + '">Effacer</button>' +
          '</div>' +
        '</div>'
      ).join('');
    }

    // Postes connectés
    const list = (s.joinedStudents && s.joinedStudents.length) ? s.joinedStudents : (s.peers || []);
    document.getElementById('studentsCount').textContent = String(list.length);
    const grid = document.getElementById('studentsGrid');
    if (!list.length) {
      grid.innerHTML = '<div class="muted">En attente de connexion des postes participants…</div>';
    } else {
      grid.innerHTML = list.map(st => {
        const hasCtrl = live.activeControllerBaseUrl && live.activeControllerBaseUrl === st.baseUrl;
        return '<div class="student ' + (hasCtrl ? 'active-ctrl' : '') + '">' +
          '<strong>' + esc(st.name) + '</strong>' +
          '<span class="muted">' + (hasCtrl ? 'Contrôle d\\'édition actif' : 'Connecté') + '</span>' +
          (hasCtrl
            ? '<button class="btn warn" data-action="revokeControl">Reprendre le contrôle</button>'
            : '<button class="btn" data-action="giveHandTo" data-baseurl="' + esc(st.baseUrl) + '">Accorder le contrôle</button>') +
        '</div>';
      }).join('');
    }
  });

  vscode.postMessage({ command: 'ready' });
</script>
</body>
</html>`;
}

module.exports = {
    showWifiCard,
    showProfessorDashboard,
    closeProfessorDashboard,
    update,
    setActionHandler
};
