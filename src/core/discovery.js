/**
 * Découverte LAN multi-interfaces & sous-réseaux (compatible routeur, SoftAP,
 * hotspot smartphone hors-ligne et câble Ethernet direct 169.254.x.x).
 */

const dgram = require('dgram');
const os = require('os');
const { listNetworkInterfaces, getBestLocalIP } = require('./hotspotManager');

let client = null;
let server = null;
let broadcastInterval = null;
let pruneInterval = null;
let preferredIP = null;

const UDP_PORT = 41234;
const PEER_TTL_MS = 16000;

function setPreferredIP(ip) {
    preferredIP = ip || null;
}

function getActiveIP() {
    return getBestLocalIP(preferredIP);
}

function getOwnIPs() {
    return new Set(listNetworkInterfaces().map(i => i.address));
}

function getBroadcastTargets() {
    const ifaces = listNetworkInterfaces().filter(i => !i.isVirtual);
    const targets = new Set(['255.255.255.255']);
    for (const iface of ifaces) {
        if (iface.broadcast) targets.add(iface.broadcast);
    }
    return Array.from(targets);
}

function startDiscovery(myPort, onPeerDetected, onPeerExpired) {
    stopDiscovery();

    const hostname = os.hostname();
    const seenPeers = new Map();

    client = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    client.on('error', () => {});
    client.bind(() => {
        try { client.setBroadcast(true); } catch {}
    });

    const sendAnnounce = () => {
        if (!client) return;
        const myIP = getActiveIP();
        const message = Buffer.from(JSON.stringify({
            app: 'omni-share',
            version: 2,
            name: hostname,
            ip: myIP,
            port: myPort,
            isProfessor: Boolean(global.isProfessorActive),
            timestamp: Date.now()
        }));

        for (const target of getBroadcastTargets()) {
            try {
                client.send(message, 0, message.length, UDP_PORT, target);
            } catch {}
        }
    };

    // Annonce immédiate puis toutes les 2.5s
    setTimeout(sendAnnounce, 300);
    broadcastInterval = setInterval(sendAnnounce, 2500);

    server = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    server.on('error', (err) => {
        console.error('[Omni-Share Discovery] UDP error:', err.message);
    });

    server.on('message', (msg, rinfo) => {
        try {
            const data = JSON.parse(msg.toString());
            if (!data || !data.port) return;
            const peerIp = (data.ip && data.ip !== '127.0.0.1') ? data.ip : rinfo.address;
            const ownIPs = getOwnIPs();
            if (ownIPs.has(peerIp) && Number(data.port) === Number(myPort)) return;

            const baseUrl = `http://${peerIp}:${data.port}`;
            const peerObj = {
                name: data.name || peerIp,
                ip: peerIp,
                port: data.port,
                baseUrl,
                isProfessor: Boolean(data.isProfessor),
                lastSeen: Date.now(),
                manual: false
            };

            seenPeers.set(baseUrl, peerObj);
            if (onPeerDetected) onPeerDetected(peerObj);
        } catch {}
    });

    try {
        server.bind(UDP_PORT, '0.0.0.0');
    } catch (err) {
        console.error('[Omni-Share Discovery] Bind impossible:', err.message);
    }

    // Nettoyage des pairs déconnectés
    pruneInterval = setInterval(() => {
        const now = Date.now();
        for (const [baseUrl, peer] of seenPeers.entries()) {
            if (!peer.manual && now - peer.lastSeen > PEER_TTL_MS) {
                seenPeers.delete(baseUrl);
                if (onPeerExpired) onPeerExpired(baseUrl);
            }
        }
    }, 5000);
}

function stopDiscovery() {
    if (broadcastInterval) { clearInterval(broadcastInterval); broadcastInterval = null; }
    if (pruneInterval) { clearInterval(pruneInterval); pruneInterval = null; }
    if (client) { try { client.close(); } catch {} client = null; }
    if (server) { try { server.close(); } catch {} server = null; }
}

module.exports = {
    startDiscovery,
    stopDiscovery,
    setPreferredIP,
    getActiveIP,
    getBroadcastTargets
};
