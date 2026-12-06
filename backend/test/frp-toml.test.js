const test = require('node:test');
const assert = require('node:assert/strict');
const { createFrpToml, dumpToml } = require('../src/frp/toml');
const { normalizeInstance, normalizeProxy } = require('../src/frp/manager');

test('dumpToml renders nested tables and proxy arrays', () => {
  const text = dumpToml({
    serverAddr: '1.2.3.4',
    serverPort: 7000,
    auth: { method: 'token', token: 'abc' },
    proxies: [{ name: 'a', type: 'tcp', localPort: 22, remotePort: 6000 }],
  });
  assert.match(text, /^serverAddr = "1\.2\.3\.4"$/m);
  assert.match(text, /^\[auth\]$/m);
  assert.match(text, /^\[\[proxies\]\]$/m);
  assert.match(text, /^remotePort = 6000$/m);
});

test('createFrpToml skips disabled proxies and empty options', () => {
  const text = createFrpToml(
    {
      serverAddr: 'frps.example.com',
      serverPort: 7000,
      token: 'secret',
      tls: true,
      proxies: [
        { name: 'web', type: 'http', localPort: 8080, customDomains: ['a.example.com'], enabled: true },
        { name: 'off', type: 'tcp', localPort: 22, remotePort: 6001, enabled: false },
      ],
      visitors: [],
    },
    { adminPort: 7400, adminUser: 'lumen', adminPassword: 'pw' },
  );
  assert.match(text, /customDomains = \["a\.example\.com"\]/);
  assert.doesNotMatch(text, /"off"/);
  assert.doesNotMatch(text, /visitors/);
  assert.match(text, /^\[webServer\]$/m);
  assert.match(text, /^port = 7400$/m);
  assert.match(text, /^\[transport\.tls\]$/m);
});

test('createFrpToml quotes special characters', () => {
  const text = createFrpToml(
    { serverAddr: 'a"b', serverPort: 7000, token: 'line\nbreak', proxies: [] },
    { adminPort: 1, adminUser: 'u', adminPassword: 'p' },
  );
  assert.match(text, /serverAddr = "a\\"b"/);
  assert.match(text, /token = "line\\nbreak"/);
});

test('normalizeProxy defaults are valid for frpc', () => {
  const proxy = normalizeProxy({ name: 'x', type: 'tcp', localPort: 22, remotePort: 6000 });
  assert.equal(proxy.localIP, '127.0.0.1');
  assert.equal(proxy.useEncryption, false);
  assert.deepEqual(proxy.customDomains, []);
});

test('normalizeInstance rejects unknown protocol and keeps defaults', () => {
  const instance = normalizeInstance({ serverAddr: 'h', serverPort: 7000, protocol: 'smtp' });
  assert.equal(instance.protocol, 'tcp');
  // TLS 配置统一放在 transport.tls 下，不再有实例级 tls 字段
  assert.equal(instance.transport.tls.enable, true);
  assert.equal(instance.autoStart, true);
  assert.equal(instance.proxies.length, 0);
});

test('frp proxy headers use set tables while metadatas stay flat', () => {
  const { createFrpToml } = require('../src/frp/toml');
  const toml = createFrpToml({
    serverAddr: '1.2.3.4',
    serverPort: 7000,
    token: 'tk',
    tls: true,
    proxies: [{
      name: 'web',
      type: 'http',
      localIP: '127.0.0.1',
      localPort: 80,
      customDomains: ['a.example.com'],
      requestHeaders: [{ name: 'X-From', value: 'frp' }],
      responseHeaders: [{ name: 'X-Back', value: '1' }],
      metadatas: [{ name: 'var1', value: 'abc' }],
    }],
  }, { adminPort: 7400, adminUser: 'u', adminPassword: 'p' });

  // 请求头需要 set 子表，且不能生成空的父表
  assert.match(toml, /\[proxies\.requestHeaders\.set\]/);
  assert.doesNotMatch(toml, /\[proxies\.requestHeaders\]\n\n/);
  // metadatas 是直接键值，不能被包进 set
  assert.match(toml, /\[proxies\.metadatas\]\nvar1 = "abc"/);
  assert.doesNotMatch(toml, /\[proxies\.metadatas\.set\]/);
});

test('generated toml passes frpc validation', () => {
  const { execFileSync } = require('node:child_process');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { createFrpToml } = require('../src/frp/toml');
  const bin = path.join(__dirname, '..', '..', 'vendor', 'frp', 'darwin_arm64', 'frpc');
  if (!fs.existsSync(bin)) return;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-toml-'));
  const file = path.join(dir, 'frpc.toml');
  fs.writeFileSync(file, createFrpToml({
    serverAddr: '127.0.0.1',
    serverPort: 7000,
    token: 'tk',
    tls: true,
    transport: { tcpMux: true, tls: { enable: true, useSystemCa: true } },
    proxies: [{
      name: 'web',
      type: 'http',
      localIP: '127.0.0.1',
      localPort: 80,
      customDomains: ['a.example.com'],
      requestHeaders: [{ name: 'X-From', value: 'frp' }],
      metadatas: [{ name: 'var1', value: 'abc' }],
      healthCheck: { type: 'http', path: '/healthz' },
      loadBalancerGroup: 'g1',
      bandwidthLimit: '1MB',
    }],
    visitors: [{ name: 'v', type: 'xtcp', serverName: 'web', bindPort: 6000, keepTunnelOpen: true }],
  }, { adminPort: 7400, adminUser: 'u', adminPassword: 'p' }));

  try {
    execFileSync(bin, ['verify', '-c', file], { stdio: 'pipe' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
