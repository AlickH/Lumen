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

test('proxies can be added to a running instance without restarting frpc', { skip: !fs.existsSync(FRPC) || !fs.existsSync(FRPS), timeout: 120000 }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-frp-group-'));
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const settings = await new SettingsStore(dataDir).init();
  const manager = new FrpManager({ dataDir, logger, settings, frpcBin: FRPC });
  await manager.init();

  const backend = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('svc-ok');
  });
  await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve));
  const svcPort = backend.address().port;

  const bindPort = await freePort();
  const remoteA = await freePort();
  const remoteB = await freePort();
  const frpsConfig = path.join(dataDir, 'frps.toml');
  fs.writeFileSync(frpsConfig, `bindPort = ${bindPort}\nauth.method = "token"\nauth.token = "g"\n`);
  const frps = spawn(FRPS, ['-c', frpsConfig], { stdio: 'ignore' });
  await waitFor(async () => {
    try {
      const socket = net.connect(bindPort, '127.0.0.1');
      await new Promise((resolve, reject) => {
        socket.once('connect', () => { socket.destroy(); resolve(); });
        socket.once('error', reject);
      });
      return true;
    } catch { return false; }
  });

  let instanceId = '';
  try {
    const created = await manager.create({ name: 'grouped', serverAddr: '127.0.0.1', serverPort: bindPort, token: 'g', tls: false });
    instanceId = created.id;
    assert.equal(created.proxies.length, 0, 'a server config starts with no services');
    await manager.start(instanceId);

    // 添加第一个服务：共用同一份服务器配置
    const childBefore = manager.runtimeFor(instanceId).child;
    let after = await manager.addProxy(instanceId, {
      name: 'a', type: 'tcp', localIP: '127.0.0.1', localPort: svcPort, remotePort: remoteA,
    });
    assert.deepEqual(after.proxies.map((p) => p.name), ['a']);
    assert.equal(manager.runtimeFor(instanceId).child, childBefore, 'adding a service must not restart frpc');
    // frpc 从 wait start 到 running 有短暂延迟，轮询等它稳定。
    const becameRunning = await waitFor(async () => {
      const status = await manager.refreshStatus(instanceId);
      return (status?.tcp || []).some((item) => item.name === 'a' && item.status === 'running');
    });
    assert.equal(becameRunning, true, 'the new service should reach running');

    // 再添加一个服务到同一份配置
    after = await manager.addProxy(instanceId, {
      name: 'b', type: 'tcp', localIP: '127.0.0.1', localPort: svcPort, remotePort: remoteB,
    });
    assert.deepEqual(after.proxies.map((p) => p.name), ['a', 'b']);
    assert.equal(manager.runtimeFor(instanceId).child, childBefore, 'still no restart');

    // 两个服务都能独立打通
    for (const port of [remoteA, remoteB]) {
      const body = await new Promise((resolve, reject) => {
        const request = http.request({ hostname: '127.0.0.1', port, path: '/', method: 'GET' }, (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => resolve(Buffer.concat(chunks).toString()));
        });
        request.on('error', reject);
        request.end();
      });
      assert.equal(body, 'svc-ok');
    }

    // 重名要被拒绝
    await assert.rejects(
      () => manager.addProxy(instanceId, { name: 'a', type: 'tcp', localPort: svcPort, remotePort: remoteA }),
      /代理名称重复/,
    );

    // 删除一个服务，另一个仍在
    after = await manager.removeProxy(instanceId, after.proxies.find((p) => p.name === 'a').id);
    assert.deepEqual(after.proxies.map((p) => p.name), ['b']);
    assert.equal(manager.runtimeFor(instanceId).child, childBefore, 'removing a service must not restart frpc');

    // 改连接参数才需要重启
    const childBeforeConn = manager.runtimeFor(instanceId).child;
    after = await manager.update(instanceId, { transport: { poolCount: 3 } });
    assert.notEqual(manager.runtimeFor(instanceId).child, childBeforeConn, 'connection changes restart frpc');
    assert.equal(after.running, true);

    // 生成的配置里两个服务是独立的 [[proxies]] 分组
    const config = manager.renderConfig(instanceId);
    assert.match(config, /\[\[proxies\]\]/);
  } finally {
    if (instanceId) await manager.stop(instanceId).catch(() => {});
    await manager.stopAll();
    frps.kill('SIGTERM');
    backend.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
