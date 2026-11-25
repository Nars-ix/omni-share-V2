const dgram = require('dgram');
const os = require('os');

let client = null;
let server = null;
const UDP_PORT = 41234;

function getLocalIP() {
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]) {
            if (iface.family === 'IPv4' && !iface.internal) return iface.address;
        }
    }
    return '127.0.0.1';
}

function startDiscovery(myPort, onPeerDetected) {
    const myIP = getLocalIP();
    const hostname = os.hostname();
    client = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    client.bind(() => client.setBroadcast(true));
    const broadcastInterval = setInterval(() => {
        const message = Buffer.from(JSON.stringify({ name: hostname, ip: myIP, port: myPort, timestamp: Date.now() }));
        try { client.send(message, 0, message.length, UDP_PORT, '255.255.255.255'); } catch (err) {}
    }, 3000);
    server = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    server.on('message', (msg) => {
        try {
            const data = JSON.parse(msg.toString());
            if (data.ip !== myIP) onPeerDetected({ name: data.name, baseUrl: `http://${data.ip}:${data.port}`, lastSeen: Date.now() });
        } catch (e) {}
    });
    server.bind(UDP_PORT, '0.0.0.0');
    if (client) client.broadcastInterval = broadcastInterval;
}

function stopDiscovery() {
    if (client) { if (client.broadcastInterval) clearInterval(client.broadcastInterval); try { client.close(); } catch (e) {} client = null; }
    if (server) { try { server.close(); } catch (e) {} server = null; }
}

module.exports = { startDiscovery, stopDiscovery };