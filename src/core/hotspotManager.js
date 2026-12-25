/**
 * Gestionnaire réseau cross-plateforme (Windows / Linux / macOS)
 * Permet de créer un réseau Wi-Fi local 100 % hors-ligne SANS routeur
 * et fournit des solutions de repli universelles quel que soit le matériel.
 */

const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const VIRTUAL_IFACE_PATTERN = /(virtualbox|vbox|vmware|docker|veth|br-|wsl|hyper-v|vethernet|loopback|tailscale|zerotier|hamachi|tun|tap|utun|awdl|llw)/i;
const HOTSPOT_IFACE_PATTERN = /(local area connection\*|wi-fi direct|ap0|hotspot|tether|bridge100)/i;
const WIFI_IFACE_PATTERN = /(wi-fi|wifi|wlan|wlp|en0|airport)/i;

let activeHotspot = null;
let winProcess = null;
let linuxConnectionName = null;
let statusListeners = [];

function onHotspotChange(cb) {
    statusListeners.push(cb);
    return () => {
        statusListeners = statusListeners.filter(fn => fn !== cb);
    };
}

function emitChange() {
    const state = getHotspotState();
    for (const cb of statusListeners) {
        try { cb(state); } catch (e) {}
    }
}

function generateCredentials(prefix = 'Omni-Class') {
    const cleanPrefix = String(prefix || 'Omni-Class').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 18) || 'Omni-Class';
    const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
    // Mot de passe WPA2 (8+ caractères lisibles sans caractères ambigus)
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let pass = '';
    const bytes = crypto.randomBytes(8);
    for (let i = 0; i < 8; i++) pass += chars[bytes[i] % chars.length];
    return {
        ssid: `${cleanPrefix}-${suffix}`,
        passphrase: pass
    };
}

function ipToInt(ip) {
    return ip.split('.').reduce((acc, oct) => ((acc << 8) + parseInt(oct, 10)) >>> 0, 0);
}

function intToIp(num) {
    return [(num >>> 24) & 255, (num >>> 16) & 255, (num >>> 8) & 255, num & 255].join('.');
}

function computeBroadcast(ip, netmask) {
    try {
        const ipInt = ipToInt(ip);
        const maskInt = ipToInt(netmask || '255.255.255.0');
        const bcastInt = (ipInt | (~maskInt >>> 0)) >>> 0;
        return intToIp(bcastInt);
    } catch {
        return '255.255.255.255';
    }
}

/**
 * Liste toutes les interfaces IPv4 actives, triées par pertinence pour le LAN / Hotspot.
 */
function listNetworkInterfaces() {
    const raw = os.networkInterfaces();
    const list = [];

    for (const [name, addrs] of Object.entries(raw)) {
        if (!addrs) continue;
        for (const info of addrs) {
            const isV4 = info.family === 'IPv4' || info.family === 4;
            if (!isV4 || info.internal) continue;

            const isVirtual = VIRTUAL_IFACE_PATTERN.test(name);
            const isHotspot = HOTSPOT_IFACE_PATTERN.test(name) || info.address.startsWith('192.168.137.') || info.address.startsWith('10.42.0.');
            const isWifi = WIFI_IFACE_PATTERN.test(name);
            const isLinkLocal = info.address.startsWith('169.254.');

            let score = 50;
            if (isHotspot) score += 45;
            if (isWifi) score += 25;
            if (isLinkLocal) score += 5;
            if (isVirtual) score -= 40;

            list.push({
                name,
                address: info.address,
                netmask: info.netmask || '255.255.255.0',
                broadcast: computeBroadcast(info.address, info.netmask),
                isVirtual,
                isHotspot,
                isWifi,
                isLinkLocal,
                score
            });
        }
    }

    return list.sort((a, b) => b.score - a.score);
}

function getBestLocalIP(preferredIp = null) {
    const list = listNetworkInterfaces();
    if (preferredIp && list.some(i => i.address === preferredIp)) {
        return preferredIp;
    }
    return list.length > 0 ? list[0].address : '127.0.0.1';
}

function getWifiQrPayload(ssid, passphrase) {
    const esc = (v) => String(v || '').replace(/([\\;,:"])/g, '\\$1');
    return `WIFI:T:WPA;S:${esc(ssid)};P:${esc(passphrase)};;`;
}

/**
 * Détecte les capacités du système courant sans rien supposer sur la carte Wi-Fi ou l'OS.
 */
async function detectCapabilities() {
    const platform = process.platform;
    const result = {
        platform,
        platformLabel: platform === 'win32' ? 'Windows' : platform === 'linux' ? 'Linux' : platform === 'darwin' ? 'macOS' : platform,
        canAutoCreateHotspot: false,
        strategy: 'manual-fallback',
        summary: '',
        interfaces: listNetworkInterfaces()
    };

    if (platform === 'win32') {
        result.canAutoCreateHotspot = true;
        result.strategy = 'windows-wifidirect-softap';
        result.summary = 'Point d\'accès Wi-Fi Direct natif Windows 10/11 (100 % hors-ligne, sans routeur ni Internet).';
        return result;
    }

    if (platform === 'linux') {
        try {
            const { stdout } = await execFileAsync('nmcli', ['-t', '-f', 'DEVICE,TYPE,STATE', 'device'], { timeout: 4000 });
            const wifiLine = stdout.split('\n').find(l => l.includes(':wifi:'));
            if (wifiLine) {
                result.canAutoCreateHotspot = true;
                result.strategy = 'linux-nmcli-hotspot';
                result.wifiDevice = wifiLine.split(':')[0];
                result.summary = `Hotspot natif Linux via NetworkManager (${result.wifiDevice}), 100 % hors-ligne.`;
                return result;
            }
            result.summary = 'NetworkManager détecté mais aucune interface Wi-Fi disponible. Utilisez Ethernet direct ou un smartphone hors-ligne.';
        } catch {
            result.summary = 'nmcli indisponible. Utilisez un hotspot système, un smartphone sans data ou un câble Ethernet direct.';
        }
        return result;
    }

    if (platform === 'darwin') {
        result.canAutoCreateHotspot = false;
        result.strategy = 'macos-guided';
        result.summary = 'macOS restreint la création automatique de SoftAP par script. Mode guidé (Partage local / Hotspot smartphone sans data / Ethernet direct) disponible.';
        return result;
    }

    result.summary = 'Système détecté : utilisez un hotspot local, un smartphone hors-ligne ou la connexion par IP.';
    return result;
}

/**
 * Démarre un réseau Wi-Fi local sans routeur (cross-plateforme avec repli propre).
 */
async function startHotspot(options = {}) {
    if (activeHotspot && activeHotspot.active) {
        return activeHotspot;
    }

    const creds = generateCredentials(options.ssidPrefix || 'Omni-Class');
    const ssid = options.ssid || creds.ssid;
    const passphrase = options.passphrase || creds.passphrase;

    if (process.platform === 'win32') {
        return startWindowsSoftAp(ssid, passphrase);
    }

    if (process.platform === 'linux') {
        return startLinuxHotspot(ssid, passphrase);
    }

    if (process.platform === 'darwin') {
        // Ouvre les Réglages Partage macOS pour guider l'utilisateur en 1 clic
        try {
            spawn('open', ['x-apple.systempreferences:com.apple.Sharing-Settings.extension'], { detached: true, stdio: 'ignore' }).unref();
        } catch {}
        throw new Error(
            'Sur macOS, Apple impose l\'activation manuelle du partage réseau. ' +
            'Astuce universelle 100 % gratuite et sans data : activez le « Partage de connexion » d\'un smartphone avec les données mobiles COUPÉES, puis connectez les PC dessus.'
        );
    }

    throw new Error('Création automatique de hotspot non supportée sur ce système. Utilisez un smartphone hors-ligne ou un câble Ethernet direct.');
}

function startWindowsSoftAp(ssid, passphrase) {
    return new Promise((resolve, reject) => {
        const scriptPath = path.join(__dirname, '..', '..', 'scripts', 'win-softap.ps1');
        const ps = spawn('powershell.exe', [
            '-NoProfile',
            '-ExecutionPolicy', 'Bypass',
            '-File', scriptPath,
            '-Ssid', ssid,
            '-Passphrase', passphrase
        ], { windowsHide: true });

        winProcess = ps;
        let settled = false;
        let stderrBuf = '';
        let stdoutBuf = '';

        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                stopHotspot();
                reject(new Error('Délai dépassé lors de la création du réseau Wi-Fi Direct. Vérifiez que le Wi-Fi de ce PC est activé.'));
            }
        }, 12000);

        ps.stdout.on('data', (chunk) => {
            stdoutBuf += chunk.toString('utf8');
            const lines = stdoutBuf.split(/\r?\n/);
            stdoutBuf = lines.pop() || '';
            for (const line of lines) {
                if (!line.trim()) continue;
                try {
                    const msg = JSON.parse(line);
                    if (msg.type === 'READY' && !settled) {
                        settled = true;
                        clearTimeout(timer);
                        const detectedIp = msg.data.ip || getBestLocalIP();
                        activeHotspot = {
                            active: true,
                            ssid,
                            passphrase,
                            ip: detectedIp,
                            strategy: msg.data.strategy || 'windows-wifidirect-softap',
                            qrPayload: getWifiQrPayload(ssid, passphrase),
                            startedAt: Date.now()
                        };
                        emitChange();
                        resolve(activeHotspot);
                    } else if (msg.type === 'ERROR' && !settled) {
                        settled = true;
                        clearTimeout(timer);
                        reject(new Error(msg.data.message || 'Impossible de démarrer le Wi-Fi Direct SoftAP.'));
                    } else if (msg.type === 'STOPPED') {
                        activeHotspot = null;
                        emitChange();
                    }
                } catch {}
            }
        });

        ps.stderr.on('data', (chunk) => {
            stderrBuf += chunk.toString('utf8');
        });

        ps.on('exit', () => {
            winProcess = null;
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                reject(new Error(stderrBuf.trim() || 'Le point d\'accès Wi-Fi s\'est arrêté prématurément.'));
            } else if (activeHotspot) {
                activeHotspot = null;
                emitChange();
            }
        });
    });
}

async function startLinuxHotspot(ssid, passphrase) {
    const caps = await detectCapabilities();
    if (!caps.wifiDevice) {
        throw new Error('Aucune carte Wi-Fi détectée via nmcli. Utilisez un câble Ethernet direct ou un smartphone hors-ligne.');
    }

    const conName = `omni-share-${ssid}`;
    try {
        await execFileAsync('nmcli', [
            'device', 'wifi', 'hotspot',
            'ifname', caps.wifiDevice,
            'con-name', conName,
            'ssid', ssid,
            'password', passphrase
        ], { timeout: 15000 });
    } catch (err) {
        throw new Error(
            `Impossible de créer le hotspot Linux (${err.stderr || err.message}). ` +
            'Vérifiez que votre carte Wi-Fi supporte le mode AP (iw list) ou utilisez un smartphone sans data.'
        );
    }

    linuxConnectionName = conName;
    // Laisse un bref délai pour que l'IP (souvent 10.42.0.1) soit assignée
    await new Promise(r => setTimeout(r, 1200));
    const detectedIp = getBestLocalIP();
    activeHotspot = {
        active: true,
        ssid,
        passphrase,
        ip: detectedIp,
        strategy: 'linux-nmcli-hotspot',
        qrPayload: getWifiQrPayload(ssid, passphrase),
        startedAt: Date.now()
    };
    emitChange();
    return activeHotspot;
}

async function stopHotspot() {
    if (winProcess) {
        try {
            winProcess.stdin.write('STOP\n');
            winProcess.stdin.end();
        } catch {}
        const proc = winProcess;
        setTimeout(() => {
            try { proc.kill(); } catch {}
        }, 1500);
        winProcess = null;
    }

    if (linuxConnectionName) {
        const name = linuxConnectionName;
        linuxConnectionName = null;
        try { await execFileAsync('nmcli', ['connection', 'down', name], { timeout: 6000 }); } catch {}
        try { await execFileAsync('nmcli', ['connection', 'delete', name], { timeout: 6000 }); } catch {}
    }

    if (activeHotspot) {
        activeHotspot = null;
        emitChange();
    }
}

function getHotspotState() {
    return activeHotspot ? { ...activeHotspot } : { active: false };
}

module.exports = {
    detectCapabilities,
    startHotspot,
    stopHotspot,
    getHotspotState,
    onHotspotChange,
    listNetworkInterfaces,
    getBestLocalIP,
    computeBroadcast,
    getWifiQrPayload,
    generateCredentials
};
