// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// End-to-end test of the Tailscale-only relay against a tiny local SOCKS5 server.
const assert = require('assert');
const net = require('net');
const dgram = require('dgram');

// Match the MGU's Node 8.16.2 Promise API: Promise.prototype.finally is absent.
// This guards against accidentally reintroducing a newer-runtime-only API.
Promise.prototype.finally = undefined;

const PROXY = '127.0.0.2';
const PC = '127.0.0.3';
const PROXY_PORT = 11055;
process.env.MOONLIGHT_SOCKS_HOST = PROXY;
process.env.MOONLIGHT_SOCKS_PORT = String(PROXY_PORT);
const relay = require('../src/relay');
const { GameStream } = require('../src/gamestream');

const pcTcp = net.createServer((c) => c.on('data', (d) => c.write(Buffer.concat([Buffer.from('pc:'), d]))));
const pcUdp = [47998, 48010].map((port) => {
    const s = dgram.createSocket('udp4');
    s.on('message', (m, r) => s.send(Buffer.concat([Buffer.from('pc:'), m]), r.port, r.address));
    return { port, socket: s };
});

function readTarget(d) {
    assert.strictEqual(d[3], 1, 'test uses IPv4 SOCKS address');
    return { host: Array.from(d.slice(4, 8)).join('.'), port: d.readUInt16BE(8) };
}

function fakeSocks() {
    const counts = { connect: 0, udp: 0 };
    const srv = net.createServer((c) => {
        let stage = 0;
        c.on('error', () => {});
        c.on('data', function onData(d) {
            if (stage === 0) {
                stage = 1;
                c.write(Buffer.from([5, 0]));
                return;
            }
            c.removeListener('data', onData);
            if (d[1] === 1) {
                counts.connect++;
                const t = readTarget(d);
                const upstream = net.connect(t.port, t.host, () => {
                    c.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
                    upstream.pipe(c); c.pipe(upstream);
                });
                upstream.on('error', () => c.end(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0])));
                c.on('close', () => upstream.destroy());
            } else {
                const u = dgram.createSocket('udp4');
                let client = null;
                u.on('message', (m, r) => {
                    if (r.address === PC) {
                        const h = Buffer.from([0, 0, 0, 1, 127, 0, 0, 3, 0, 0]);
                        h.writeUInt16BE(r.port, 8);
                        return u.send(Buffer.concat([h, m]), client.port, client.address);
                    }
                    if (!client) client = r;
                    if (r.address !== client.address || r.port !== client.port) return;
                    const target = readTarget(m);
                    counts.udp++;
                    u.send(m.slice(10), target.port, target.host);
                });
                u.bind(0, PROXY, () => {
                    const b = Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
                    b.writeUInt16BE(u.address().port, 8);
                    c.write(b);
                });
                c.on('close', () => u.close());
            }
        });
    });
    return new Promise((resolve) => srv.listen(PROXY_PORT, PROXY, () => resolve({ srv, counts })));
}

function tcpThrough() {
    return new Promise((resolve, reject) => {
        const c = net.connect(47989, relay.LOCAL, () => c.write('hello'));
        c.setTimeout(3000, () => reject(new Error('TCP relay timeout')));
        c.once('data', (d) => { c.end(); resolve(String(d)); });
        c.once('error', reject);
    });
}
function udpThrough(port) {
    return new Promise((resolve, reject) => {
        const s = dgram.createSocket('udp4');
        const t = setTimeout(() => { s.close(); reject(new Error('UDP relay timeout')); }, 4000);
        s.once('message', (m) => { clearTimeout(t); s.close(); resolve(String(m)); });
        s.bind(0, '127.0.0.1', () => s.send(Buffer.from('ping'), port, relay.LOCAL));
    });
}

(async () => {
    const proxy = await fakeSocks();
    pcTcp.listen(47989, PC);
    pcUdp.forEach(({ port, socket }) => socket.bind(port, PC));
    await new Promise((r) => setTimeout(r, 50));
    try {
        const directProbe = new GameStream({ uniqueId: 'test' }, { address: PC });
        assert.strictEqual(await directProbe.probe(500), true, 'NET_UID direct probe sees the reachable PC');
        const missingProbe = new GameStream({ uniqueId: 'test' }, { address: '127.0.0.4' });
        assert.strictEqual(await missingProbe.probe(200), false, 'direct probe reports an unreachable PC');
        await relay.start(PC);
        assert.strictEqual(relay.target, PC);
        assert.strictEqual(await tcpThrough(), 'pc:hello');
        assert.strictEqual(await udpThrough(47998), 'pc:ping');
        assert.strictEqual(await udpThrough(48010), 'pc:ping');
        assert.ok(proxy.counts.connect >= 2, 'SOCKS5 CONNECT used for probe and TCP');
        assert.ok(proxy.counts.udp >= 1, 'SOCKS5 UDP ASSOCIATE used');
        console.log('Tailscale relay: TCP and UDP checks passed');
    } finally {
        relay.stop();
        proxy.srv.close();
        pcTcp.close();
        pcUdp.forEach(({ socket }) => socket.close());
    }
})().catch((e) => { console.error(e); process.exitCode = 1; });
