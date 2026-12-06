const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { WebProxyManager } = require('../src/proxy/manager');
const { SettingsStore } = require('../src/settings');

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function startBackend() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          method: req.method,
          url: req.url,
          host: req.headers.host,
          forwardedFor: req.headers['x-forwarded-for'] || '',
          realIp: req.headers['x-real-ip'] || '',
          body: Buffer.concat(chunks).toString(),
        }));
      });
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

test('web proxy forwards requests with rewritten paths and headers', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-proxy-'));
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const settings = await new SettingsStore(dataDir).init();
  const certificates = { readPemById: async () => null };
  const manager = new WebProxyManager({ dataDir, logger, settings, certificates });
  await manager.init();

  const backend = await startBackend();
  const backendPort = backend.address().port;
  const listenPort = await freePort();

  await manager.create({
    name: 'integration',
    port: listenPort,
    listenHost: '127.0.0.1',
    subrules: [{
      name: 'svc',
      domains: ['app.test'],
      pathPrefix: '/svc',
      target: `http://127.0.0.1:${backendPort}`,
      rewrite: true,
    }],
  });

  try {
    const response = await new Promise((resolve, reject) => {
      const request = http.request(
        { hostname: '127.0.0.1', port: listenPort, path: '/svc/inner?x=1', method: 'POST', headers: { Host: 'app.test' } },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
        },
      );
      request.on('error', reject);
      request.end('payload');
    });
    assert.equal(response.status, 200);
    const payload = JSON.parse(response.body);
    assert.equal(payload.url, '/inner?x=1');
    assert.equal(payload.method, 'POST');
    assert.equal(payload.body, 'payload');
    assert.equal(payload.host, `127.0.0.1:${backendPort}`);
    assert.match(payload.forwardedFor, /127\.0\.0\.1/);
    assert.equal(payload.realIp, '127.0.0.1');
  } finally {
    await manager.stop();
    backend.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('web proxy enforces basic auth and matches by host', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-auth-'));
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const settings = await new SettingsStore(dataDir).init();
  const certificates = { readPemById: async () => null };
  const manager = new WebProxyManager({ dataDir, logger, settings, certificates });
  await manager.init();

  const backend = await startBackend();
  const listenPort = await freePort();
  await manager.create({
    name: 'auth',
    port: listenPort,
    listenHost: '127.0.0.1',
    subrules: [{
      name: 'secure',
      domains: ['secure.test'],
      target: `http://127.0.0.1:${backend.address().port}`,
      basicAuth: 'user:secret',
    }],
  });

  const call = (headers) =>
    new Promise((resolve, reject) => {
      const request = http.request(
        { hostname: '127.0.0.1', port: listenPort, path: '/', method: 'GET', headers },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        },
      );
      request.on('error', reject);
      request.end();
    });

  try {
    assert.equal(await call({ Host: 'secure.test' }), 401);
    assert.equal(await call({ Host: 'secure.test', Authorization: `Basic ${Buffer.from('user:secret').toString('base64')}` }), 200);
    assert.equal(await call({ Host: 'other.test' }), 404);
  } finally {
    await manager.stop();
    backend.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('subrules under one listener route by domain', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-subrule-'));
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const settings = await new SettingsStore(dataDir).init();
  const certificates = { readPemById: async () => null };
  const manager = new WebProxyManager({ dataDir, logger, settings, certificates });
  await manager.init();

  const makeBackend = (label) => new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ label, url: req.url }));
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
  const a = await makeBackend('a');
  const b = await makeBackend('b');
  const listenPort = await freePort();

  const rule = await manager.create({
    name: 'grouped',
    port: listenPort,
    listenHost: '127.0.0.1',
    tls: false,
    subrules: [
      { name: 'a', domains: ['a.test'], target: `http://127.0.0.1:${a.address().port}`, rewrite: false },
      { name: 'b', domains: ['b.test'], target: `http://127.0.0.1:${b.address().port}`, rewrite: false },
    ],
  });
  assert.equal(rule.subrules.length, 2);

  const call = (host, path = '/') => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: listenPort, path, method: 'GET', headers: { Host: host } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end();
  });

  try {
    const ra = await call('a.test', '/x?q=1');
    const rb = await call('b.test');
    assert.equal(ra.status, 200);
    assert.deepEqual(JSON.parse(ra.body), { label: 'a', url: '/x?q=1' });
    assert.deepEqual(JSON.parse(rb.body), { label: 'b', url: '/' });
    assert.equal((await call('unknown.test')).status, 404, 'no matching subrule => 404');

    // 热加子规则：不需要重建监听
    const before = manager.publicListener(manager.get(rule.id)).active;
    const updated = await manager.addSubrule(rule.id, { name: 'c', domains: ['c.test'], target: `http://127.0.0.1:${a.address().port}` });
    assert.equal(updated.subrules.length, 3);
    assert.equal(manager.publicListener(manager.get(rule.id)).active, before);
    assert.deepEqual(JSON.parse((await call('c.test')).body).label, 'a');

    // 删除子规则
    const target = updated.subrules.find((s) => s.domains.includes('b.test'));
    const after = await manager.removeSubrule(rule.id, target.id);
    assert.equal(after.subrules.length, 2);
    assert.equal((await call('b.test')).status, 404);
  } finally {
    await manager.stop();
    a.close(); b.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('default subrule catches unmatched hosts', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-default-'));
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const settings = await new SettingsStore(dataDir).init();
  const certificates = { readPemById: async () => null };
  const manager = new WebProxyManager({ dataDir, logger, settings, certificates });
  await manager.init();
  const backend = await new Promise((resolve) => {
    const server = http.createServer((req, res) => { res.writeHead(200); res.end('fallback'); });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
  const listenPort = await freePort();
  await manager.create({
    name: 'fallback',
    port: listenPort,
    listenHost: '127.0.0.1',
    tls: false,
    subrules: [{ name: 'only', domains: ['known.test'], target: `http://127.0.0.1:${backend.address().port}` }],
    defaultSubrule: { name: 'default', target: `http://127.0.0.1:${backend.address().port}` },
  });
  try {
    const body = await new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port: listenPort, path: '/', headers: { Host: 'other.test' } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks).toString()));
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(body, 'fallback');
  } finally {
    await manager.stop();
    backend.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('websocket upgrades honour the subrule basic auth', async () => {
  const net = require('node:net');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-ws-'));
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const settings = await new SettingsStore(dataDir).init();
  const certificates = { readPemById: async () => null };
  const manager = new WebProxyManager({ dataDir, logger, settings, certificates });
  await manager.init();

  const backend = await startBackend();
  const listenPort = await freePort();
  await manager.create({
    name: 'ws',
    port: listenPort,
    listenHost: '127.0.0.1',
    subrules: [{
      name: 'secure',
      domains: ['secure.test'],
      target: `http://127.0.0.1:${backend.address().port}`,
      basicAuth: 'user:secret',
    }],
  });

  const upgradeStatus = (authorization) => new Promise((resolve, reject) => {
    const socket = net.connect(listenPort, '127.0.0.1');
    let text = '';
    const timer = setTimeout(() => { socket.destroy(); resolve(text.split('\r\n')[0] || ''); }, 2000);
    socket.on('connect', () => {
      socket.write([
        'GET / HTTP/1.1',
        'Host: secure.test',
        'Connection: Upgrade',
        'Upgrade: websocket',
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        ...(authorization ? [`Authorization: ${authorization}`] : []),
        '',
        '',
      ].join('\r\n'));
    });
    socket.on('data', (chunk) => {
      text += chunk.toString();
      if (text.includes('\r\n\r\n')) {
        clearTimeout(timer);
        socket.destroy();
        resolve(text.split('\r\n')[0]);
      }
    });
    socket.on('error', reject);
  });

  try {
    assert.equal(await upgradeStatus(), 'HTTP/1.1 401 Unauthorized');
    assert.equal(
      await upgradeStatus(`Basic ${Buffer.from('user:secret').toString('base64')}`),
      'HTTP/1.1 200 OK',
    );
  } finally {
    await manager.stop();
    backend.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a forged X-Forwarded-For does not replace the real client address', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-xff-'));
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const settings = await new SettingsStore(dataDir).init();
  const certificates = { readPemById: async () => null };
  const manager = new WebProxyManager({ dataDir, logger, settings, certificates });
  await manager.init();

  const backend = await startBackend();
  const listenPort = await freePort();
  await manager.create({
    name: 'xff',
    port: listenPort,
    listenHost: '127.0.0.1',
    subrules: [{ name: 'app', domains: ['app.test'], target: `http://127.0.0.1:${backend.address().port}` }],
  });

  const call = (headers) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: listenPort, path: '/', headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(JSON.parse(Buffer.concat(chunks).toString())));
    });
    req.on('error', reject);
    req.end();
  });

  try {
    const body = await call({ Host: 'app.test', 'X-Forwarded-For': '203.0.113.9' });
    assert.equal(body.realIp, '127.0.0.1');
    assert.match(body.forwardedFor, /127\.0\.0\.1$/);
    assert.match(body.forwardedFor, /^203\.0\.113\.9, /);
  } finally {
    await manager.stop();
    backend.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('static rules stream files and honour byte ranges', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-static-'));
  const siteDir = path.join(dataDir, 'site');
  fs.mkdirSync(siteDir, { recursive: true });
  fs.writeFileSync(path.join(siteDir, 'data.txt'), 'abcdefghij');
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const settings = await new SettingsStore(dataDir).init();
  const certificates = { readPemById: async () => null };
  const manager = new WebProxyManager({ dataDir, logger, settings, certificates });
  await manager.init();

  const listenPort = await freePort();
  await manager.create({
    name: 'static',
    port: listenPort,
    listenHost: '127.0.0.1',
    subrules: [{ name: 'site', domains: ['static.test'], ruleType: 'static', target: siteDir }],
  });

  const call = (path, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: listenPort, path, headers: { Host: 'static.test', ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end();
  });

  try {
    const full = await call('/data.txt');
    assert.equal(full.status, 200);
    assert.equal(full.body, 'abcdefghij');
    assert.equal(full.headers['accept-ranges'], 'bytes');

    const partial = await call('/data.txt', { Range: 'bytes=2-5' });
    assert.equal(partial.status, 206);
    assert.equal(partial.body, 'cdef');
    assert.equal(partial.headers['content-range'], 'bytes 2-5/10');
    assert.equal(partial.headers['content-length'], '4');

    assert.equal((await call('/missing.txt')).status, 404);
    assert.equal((await call('/data.txt', { Range: 'bytes=99-100' })).status, 416);
  } finally {
    await manager.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
