let approvedPeers = new Set();
let localPin = null;

function getPin() {
    if (!localPin) localPin = Math.floor(1000 + Math.random() * 9000).toString();
    return localPin;
}
function clearPin() { localPin = null; }
function isPeerApproved(ip) { return approvedPeers.has(ip); }
function approvePeer(ip) { approvedPeers.add(ip); }
function revokePeer(ip) { approvedPeers.delete(ip); }
function resetSessions() { approvedPeers.clear(); clearPin(); }
function getApprovedPeers() { return Array.from(approvedPeers); }

module.exports = { getPin, clearPin, isPeerApproved, approvePeer, revokePeer, resetSessions, getApprovedPeers };