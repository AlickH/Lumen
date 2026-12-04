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
    ruleType: 'proxy',
    domain: 'app.test',
    pathPrefix: '/svc',
    target: `http://127.0.0.1:${backendPort}`,
    rewrite: true,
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
    ruleType: 'proxy',
    domain: 'secure.test',
    target: `http://127.0.0.1:${backend.address().port}`,
    basicAuth: 'user:secret',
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
