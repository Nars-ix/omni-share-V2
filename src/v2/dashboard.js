const vscode = require('vscode');

function show() {
    const panel = vscode.window.createWebviewPanel(
        'omniDashboard',
        'Omni-Class Tableau de Bord',
        vscode.ViewColumn.Beside,
        { enableScripts: true }
    );
    panel.webview.html = getDashboardHTML();
}

function getDashboardHTML() {
    return `<!DOCTYPE html>
<html lang="fr">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #1e1e1e; color: #d4d4d4; padding: 20px; }
        h1 { color: #ffaa00; margin-bottom: 20px; font-size: 1.5em; }
        h2 { color: #569cd6; margin: 20px 0 10px; font-size: 1.1em; }
        .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 10px; }
        .student-card { background: #2d2d2d; border: 1px solid #3e3e3e; border-radius: 8px; padding: 15px; text-align: center; }
        .student-card.connected { border-color: #4af391; }
        .student-card.disconnected { border-color: #ff4d4d; opacity: 0.5; }
        .student-card .icon { font-size: 2em; }
        .student-card .name { font-size: 0.8em; margin-top: 8px; word-break: break-all; }
        .student-card .status { font-size: 0.7em; margin-top: 4px; color: #888; }
        .btn { background: #ffaa00; color: #1e1e1e; border: none; padding: 10px 20px; border-radius: 6px; cursor: pointer; margin: 5px; font-weight: bold; font-size: 0.9em; }
        .btn:hover { background: #ffbb33; }
        .btn.danger { background: #ff4d4d; }
        .btn.danger:hover { background: #ff6666; }
        .actions { margin: 15px 0; }
    </style>
</head>
<body>
    <h1>👨‍🏫 Omni-Class - Tableau de Bord</h1>
    <div class="actions">
        <button class="btn" onclick="collectTP()">📥 Collecter TP</button>
        <button class="btn danger" onclick="stopTP()">⏹️ Arrêter TP</button>
        <button class="btn danger" onclick="endClass()">🚪 Fin du cours</button>
    </div>
    <h2>📋 Élèves connectés</h2>
    <div class="grid" id="studentsGrid">
        <div class="student-card connected"><div class="icon">💻</div><div class="name">En attente...</div><div class="status">🟢 Connecté</div></div>
    </div>
    <h2>✋ Mains levées</h2>
    <div id="handsList" style="color: #ffaa00;">Aucune main levée</div>
    <script>
        function collectTP() { const vscode = acquireVsCodeApi(); vscode.postMessage({ command: 'collectTP' }); }
        function stopTP() { const vscode = acquireVsCodeApi(); vscode.postMessage({ command: 'stopTP' }); }
        function endClass() { const vscode = acquireVsCodeApi(); vscode.postMessage({ command: 'endClass' }); }
        window.addEventListener('message', event => {
            const message = event.data;
            if (message.command === 'updateStudents') {
                // Mise à jour dynamique des élèves
            }
        });
    </script>
</body>
</html>`;
}

module.exports = { show };