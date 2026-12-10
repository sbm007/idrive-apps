// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 JustAnotherPU; adapted by Yousaf Khan.
'use strict';

/**
 * Tailscale-only SOCKS5 relay for Moonlight.
 *
 * The direct GameStream connection is tested by gs_worker.js (running as
 * MOONLIGHT_NET_UID, which has the uplink route). Only after that test fails
 * does server.js start this relay. Moonlight then talks to 127.0.0.1; this
 * process forwards its TCP and UDP ports through IterioDev Tailscale's
 * userspace SOCKS5 proxy.
 */
const net = require('net');
const dgram = require('dgram');

const SOCKS_HOST = process.env.MOONLIGHT_SOCKS_HOST || '127.0.0.2';
const SOCKS_PORT = Number(process.env.MOONLIGHT_SOCKS_PORT) || 1055;
const LOCAL = '127.0.0.1';
const TCP = [47984, 47989, 48010];
const UDP = [47998, 47999, 48000, 48010];

function addressBlock(host, port) {
    const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    let addr;
    if (v4 && v4.slice(1).every((n) => Number(n) <= 255)) {
        addr = Buffer.from([1, Number(v4[1]), Number(v4[2]), Number(v4[3]), Number(v4[4])]);
    } else {
        const name = Buffer.from(host, 'utf8');
        if (!name.length || name.length > 255) throw new Error('invalid SOCKS5 target address');
        addr = Buffer.concat([Buffer.from([3, name.length]), name]);
    }
    const p = Buffer.alloc(2);
    p.writeUInt16BE(port, 0);
    return Buffer.concat([addr, p]);
}

/** Length of a SOCKS5 address block (ATYP included), or -1 if incomplete. */
function addressLength(buf, i) {
    if (buf.length <= i) return -1;
    const type = buf[i];
    const n = type === 1 ? 7 : type === 4 ? 19
        : type === 3 && buf.length > i + 1 ? 4 + buf[i + 1] : -1;
    return n > 0 && buf.length >= i + n ? n : -1;
}

/** One SOCKS5 request: cmd 1 CONNECT, cmd 3 UDP ASSOCIATE. */
function socks(cmd, host, port) {
    return new Promise((resolve, reject) => {
        const s = net.connect(SOCKS_PORT, SOCKS_HOST);
        let stage = 0, buf = Buffer.alloc(0), settled = false;
        const fail = (err) => {
            if (settled) return;
            settled = true;
            s.destroy();
            reject(err instanceof Error ? err : new Error('Tailscale SOCKS5: ' + err));
        };
        s.setTimeout(5000, () => fail('proxy timed out'));
        s.on('error', fail);
        s.on('close', () => fail('proxy closed before its reply'));
        s.on('connect', () => s.write(Buffer.from([5, 1, 0])));
        s.on('data', (data) => {
            buf = Buffer.concat([buf, data]);
            if (stage === 0) {
                if (buf.length < 2) return;
                if (buf[0] !== 5 || buf[1] !== 0) return fail('no-auth method refused');
                buf = buf.slice(2);
                stage = 1;
                let target;
                try { target = addressBlock(host, port); } catch (e) { return fail(e); }
                s.write(Buffer.concat([Buffer.from([5, cmd, 0]), target]));
            }
            if (buf.length < 4) return;
            if (buf[1] !== 0) return fail('SOCKS5 reply ' + buf[1]);
            const n = addressLength(buf, 3);
            if (n < 0) return;
            settled = true;
            s.removeAllListeners('data');
            s.setTimeout(0);
            const atyp = buf[3];
            let boundHost = null;
            if (atyp === 1) boundHost = Array.from(buf.slice(4, 8)).join('.');
            else if (atyp === 3) boundHost = buf.slice(5, 5 + buf[4]).toString('utf8');
            resolve({ sock: s, host: boundHost, port: buf.readUInt16BE(3 + n - 2), rest: buf.slice(3 + n) });
        });
    });
}

let servers = [], target = null, active = false, starting = null, generation = 0;

function tcpPort(port) {
    const srv = net.createServer((client) => {
        client.pause();
        socks(1, target, port).then(({ sock, rest }) => {
            if (rest.length) client.write(rest);
            sock.pipe(client);
            client.pipe(sock);
            client.resume();
            const end = () => { client.destroy(); sock.destroy(); };
            client.on('error', end);
            sock.on('error', end);
            client.on('close', end);
            sock.on('close', end);
        }, (err) => {
            console.log('tailscale relay TCP ' + port + ': ' + err.message);
            client.destroy();
        });
    });
    srv.on('error', (err) => console.log('tailscale relay TCP ' + port + ': ' + err.message));
    srv.ready = new Promise((resolve, reject) => {
        srv.once('listening', resolve);
        srv.once('error', reject);
    });
    srv.listen(port, LOCAL);
    return srv;
}

/** Forward a local Moonlight UDP port through one SOCKS5 UDP association. */
function udpPort(port) {
    const local = dgram.createSocket('udp4');
    let peer = null, upstream = null, control = null, destination = null, pending = [];
    const header = Buffer.concat([Buffer.from([0, 0, 0]), addressBlock(target, port)]);
    const reset = () => {
        if (control) control.destroy();
        if (upstream) try { upstream.close(); } catch (e) { /* already closed */ }
        control = upstream = destination = null;
        pending = [];
    };
    function associate() {
        const u = upstream = dgram.createSocket('udp4');
        u.on('message', (msg) => {
            const n = addressLength(msg, 3);
            if (n > 0 && peer) local.send(msg.slice(3 + n), peer.port, peer.address);
        });
        u.on('error', () => { if (upstream === u) reset(); });
        socks(3, '0.0.0.0', 0).then((reply) => {
            if (upstream !== u) return reply.sock.destroy();
            control = reply.sock;
            control.on('error', reset);
            control.on('close', () => { if (upstream === u) reset(); });
            // SOCKS5 may report 0.0.0.0; in that case send to the proxy itself.
            u.bind(0, control.localAddress, () => {
                if (upstream !== u) return;
                destination = {
                    host: reply.host && reply.host !== '0.0.0.0' ? reply.host : SOCKS_HOST,
                    port: reply.port
                };
                for (const msg of pending.splice(0)) u.send(msg, destination.port, destination.host);
            });
        }, (err) => {
            console.log('tailscale relay UDP ' + port + ': ' + err.message);
            if (upstream === u) reset();
        });
    }
    local.on('message', (msg, remote) => {
        peer = remote;
        const framed = Buffer.concat([header, msg]);
        if (!upstream) associate();
        if (destination) upstream.send(framed, destination.port, destination.host);
        else if (pending.length < 64) pending.push(framed);
    });
    local.on('error', (err) => console.log('tailscale relay UDP ' + port + ': ' + err.message));
    const ready = new Promise((resolve, reject) => {
        local.once('listening', resolve);
        local.once('error', reject);
    });
    local.bind(port, LOCAL);
    return { ready, close: () => { reset(); try { local.close(); } catch (e) { /* already closed */ } } };
}

function proxyWorks(ip) {
    return socks(1, ip, 47989).then((reply) => { reply.sock.destroy(); return true; }, () => false);
}

/** Start the Tailscale relay for one host; reject if the proxy cannot reach it. */
function start(ip) {
    if (starting && starting.ip === ip) return starting;
    const g = ++generation;
    const operation = (async () => {
        if (target === ip && active) return;
        if (!await proxyWorks(ip)) {
            throw new Error('Tailscale SOCKS5 at ' + SOCKS_HOST + ':' + SOCKS_PORT +
                ' cannot reach ' + ip + ':47989 (check that the proxy is enabled and the PC is on your tailnet)');
        }
        if (g !== generation) return;
        stopServers();
        target = ip;
        servers = TCP.map(tcpPort).concat(UDP.map(udpPort));
        try {
            await Promise.all(servers.map((server) => server.ready));
        } catch (err) {
            stopServers();
            throw new Error('could not bind Moonlight relay ports: ' + err.message);
        }
        active = true;
        console.log('Tailscale relay: ' + ip + ' via SOCKS5 ' + SOCKS_HOST + ':' + SOCKS_PORT);
    })();
    // The MGU ships Node.js 8.16.2, whose Promise implementation has no
    // Promise.prototype.finally. Use then's fulfillment and rejection paths
    // to clear the in-flight start without changing its result or error.
    const clearStarting = () => { if (g === generation) starting = null; };
    const p = operation.then((value) => {
        clearStarting();
        return value;
    }, (err) => {
        clearStarting();
        throw err;
    });
    p.ip = ip;
    starting = p;
    return p;
}

function stopServers() {
    for (const s of servers) {
        try { s.close(); } catch (e) { /* already closed */ }
    }
    servers = [];
    target = null;
    active = false;
}
function stop() {
    generation++;
    starting = null;
    stopServers();
}

module.exports = {
    start, stop, LOCAL, SOCKS_HOST, SOCKS_PORT,
    get target() { return target; },
    get active() { return active; },
    _socks: socks,
    _addressLength: addressLength
};
