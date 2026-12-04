const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { FrpManager } = require('../src/frp/manager');
const { SettingsStore } = require('../src/settings');

const ROOT = path.resolve(__dirname, '..', '..');
const FRPC = path.join(ROOT, 'vendor', 'frp', process.platform === 'darwin' ? 'darwin_arm64' : 'linux_amd64', 'frpc');
const FRPS = path.join(ROOT, 'vendor', 'frp', process.platform === 'darwin' ? 'darwin_arm64' : 'linux_amd64', 'frps');

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(check, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

test('frpc instance dials frps and exposes the local service', { skip: !fs.existsSync(FRPC) || !fs.existsSync(FRPS) }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-frp-'));
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const settings = await new SettingsStore(dataDir).init();
  const manager = new FrpManager({ dataDir, logger, settings, frpcBin: FRPC });
  await manager.init();

  const backend = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('tunnel-ok');
  });
  await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve));

  const bindPort = await freePort();
  const remotePort = await freePort();
  const frpsConfig = path.join(dataDir, 'frps.toml');
  fs.writeFileSync(
    frpsConfig,
    `bindPort = ${bindPort}\nauth.method = "token"\nauth.token = "test-token"\n`,
  );
  const frps = spawn(FRPS, ['-c', frpsConfig], { stdio: 'ignore' });
  let instanceId = '';
  try {
    await waitFor(async () => {
      try {
        const socket = net.connect(bindPort, '127.0.0.1');
        await new Promise((resolve, reject) => {
          socket.once('connect', () => {
            socket.destroy();
            resolve();
          });
          socket.once('error', reject);
        });
        return true;
      } catch {
        return false;
      }
    });

    const instance = await manager.create({
      name: 'test',
      serverAddr: '127.0.0.1',
      serverPort: bindPort,
      token: 'test-token',
      tls: false,
      proxies: [
        {
          name: 'web',
          type: 'tcp',
          localIP: '127.0.0.1',
          localPort: backend.address().port,
          remotePort,
        },
      ],
    });
    instanceId = instance.id;
    assert.equal(instance.running, true);

    const running = await waitFor(async () => {
      const status = await manager.refreshStatus(instanceId);
      const items = status?.tcp || [];
      return items.some((item) => item.name === 'web' && item.status === 'running');
    });
    assert.equal(running, true, 'frpc reported the proxy as running');

    const body = await new Promise((resolve, reject) => {
      const request = http.request({ hostname: '127.0.0.1', port: remotePort, path: '/', method: 'GET' }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve(Buffer.concat(chunks).toString()));
      });
      request.on('error', reject);
      request.end();
    });
    assert.equal(body, 'tunnel-ok');

    const stopped = await manager.stop(instanceId);
    assert.equal(stopped.running, false);
  } finally {
    if (instanceId) await manager.stop(instanceId).catch(() => {});
    await manager.stopAll();
    frps.kill('SIGTERM');
    backend.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('frpc verify rejects a broken generated config', { skip: !fs.existsSync(FRPC) }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-frp-bad-'));
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const settings = await new SettingsStore(dataDir).init();
  const manager = new FrpManager({ dataDir, logger, settings, frpcBin: FRPC });
  await manager.init();
  try {
    const configPath = path.join(dataDir, 'bad.toml');
    fs.writeFileSync(configPath, 'this is not toml\n');
    const result = await manager.verifyConfig(configPath);
    assert.equal(result.ok, false);
    assert.ok(result.message.length > 0);
    void execFileSync;
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
