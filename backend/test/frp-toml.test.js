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
  assert.equal(instance.tls, true);
  assert.equal(instance.autoStart, true);
  assert.equal(instance.proxies.length, 0);
});
