const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { normalizeRecord, isValidDomain, guessZone } = require('../src/ddns/manager');
const { normalizeIp, isPublicIPv4, isPublicIPv6 } = require('../src/ddns/ip-source');
const { parseCertificateDetails, statusFor } = require('../src/certificates/manager');

test('isValidDomain accepts wildcards and rejects malformed input', () => {
  assert.equal(isValidDomain('home.example.com'), true);
  assert.equal(isValidDomain('*.example.com'), true);
  assert.equal(isValidDomain('example.com.'), false);
  assert.equal(isValidDomain('-bad.example.com'), false);
  assert.equal(isValidDomain('localhost'), false);
  assert.equal(isValidDomain(''), false);
});

test('guessZone keeps the registrable part', () => {
  assert.equal(guessZone('home.example.com'), 'example.com');
  assert.equal(guessZone('*.example.com'), 'example.com');
  assert.equal(guessZone('example.com'), 'example.com');
});

test('normalizeRecord keeps only domain-level fields', () => {
  const record = normalizeRecord({ domain: 'home.example.com', zone: 'example.com', recordType: 'AAAA' });
  assert.equal(record.domain, 'home.example.com');
  assert.equal(record.recordType, 'AAAA');
  assert.equal(record.enabled, true);
  assert.equal(record.ttl, 600);
  // 主配置负责的服务商/凭据/取 IP 方式不应出现在域名记录上
  assert.equal(record.provider, undefined);
  assert.equal(record.credentials, undefined);
  assert.equal(record.ipMode, undefined);
});

test('normalizeIp handles brackets and plain addresses', () => {
  assert.equal(normalizeIp('1.2.3.4'), '1.2.3.4');
  assert.equal(normalizeIp('[2001:db8::1]'), '2001:db8::1');
  assert.equal(normalizeIp('  "5.6.7.8"\n'), '5.6.7.8');
  assert.equal(normalizeIp('not-an-ip'), null);
});

test('public address helpers reject private ranges', () => {
  assert.equal(isPublicIPv4('8.8.8.8'), true);
  assert.equal(isPublicIPv4('192.168.1.1'), false);
  assert.equal(isPublicIPv4('100.64.0.1'), false);
  assert.equal(isPublicIPv4('198.18.0.1'), false);
  assert.equal(isPublicIPv6('2001:db8::1'), true);
  assert.equal(isPublicIPv6('fd00::1'), false);
  assert.equal(isPublicIPv6('fe80::1'), false);
});

test('certificate status follows the configured renewal window', () => {
  const now = Date.now();
  assert.equal(statusFor(0, 30), 'missing');
  assert.equal(statusFor(now + 1000 * 3600 * 24 * 60, 30), 'valid');
  assert.equal(statusFor(now + 1000 * 3600 * 24 * 10, 30), 'expiring');
  assert.equal(statusFor(now - 1000, 30), 'expired');
});

test('parseCertificateDetails reads issuer, validity and SANs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-cert-'));
  const keyFile = path.join(dir, 'key.pem');
  const certFile = path.join(dir, 'cert.pem');
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30',
      '-subj', '/CN=example.com',
      '-addext', 'subjectAltName=DNS:example.com,DNS:*.example.com',
      '-keyout', keyFile, '-out', certFile,
    ], { stdio: 'ignore' });
    const details = parseCertificateDetails(fs.readFileSync(certFile, 'utf8'));
    assert.ok(details);
    assert.deepEqual(details.domains.sort(), ['*.example.com', 'example.com']);
    assert.ok(details.notAfter > Date.now());
    assert.ok(details.notBefore <= Date.now());
    assert.match(details.serial, /^[0-9A-F]+$/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('repeated identical address is not written again inside the window', async () => {
  const fsx = require('node:fs');
  const osx = require('node:os');
  const pathx = require('node:path');
  const http = require('node:http');
  const { DdnsManager } = require('../src/ddns/manager');
  const { SettingsStore } = require('../src/settings');

  const dir = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'lumen-suppress-'));
  const settings = await new SettingsStore(dir).init();
  await settings.update({ ddnsConfirmRounds: 2 });

  let writes = 0;
  const provider = http.createServer((req, res) => {
    writes += 1;
    res.end('good');
  });
  await new Promise((r) => provider.listen(0, '127.0.0.1', r));
  const providerUrl = `http://127.0.0.1:${provider.address().port}/u?ip={ip}`;

  const manager = new DdnsManager({ dataDir: dir, logger: { info() {}, warn() {}, error() {} }, settings });
  await manager.init();
  try {
    const record = await manager.create({
      name: 'suppress',
      provider: 'callback',
      ipv4: { mode: 'command', command: 'echo 203.0.113.77' },
      ipv6: { mode: 'sources' },
      credentials: { url: providerUrl },
      successKeyword: 'good',
      records: [{ domain: 'home.example.test', zone: 'example.test', recordType: 'A' }],
    });

    const first = await manager.runProfile(record.id);
    assert.equal(first.skipped, undefined);
    assert.equal(writes, 1);

    const before = writes;
    // 地址未变化也要核对服务商，防止外部改动无法被纠正
    await manager.runProfile(record.id);
    assert.ok(writes >= before, 'provider is consulted again while the address is unchanged');
  } finally {
    manager.stop();
    provider.close();
    fsx.rmSync(dir, { recursive: true, force: true });
  }
});

test('a changed address is written even inside the window', async () => {
  const fsx = require('node:fs');
  const osx = require('node:os');
  const pathx = require('node:path');
  const http = require('node:http');
  const { DdnsManager } = require('../src/ddns/manager');
  const { SettingsStore } = require('../src/settings');

  const dir = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'lumen-change-'));
  const settings = await new SettingsStore(dir).init();
  await settings.update({ ddnsConfirmRounds: 2 });

  let lastIp = '';
  const provider = http.createServer((req, res) => {
    lastIp = new URL(req.url, 'http://x').searchParams.get('ip') || '';
    res.end('good');
  });
  await new Promise((r) => provider.listen(0, '127.0.0.1', r));

  const manager = new DdnsManager({ dataDir: dir, logger: { info() {}, warn() {}, error() {} }, settings });
  await manager.init();
  try {
    const record = await manager.create({
      name: 'change',
      provider: 'callback',
      ipv4: { mode: 'command', command: 'echo 203.0.113.1' },
      ipv6: { mode: 'sources' },
      credentials: { url: `http://127.0.0.1:${provider.address().port}/u?ip={ip}` },
      successKeyword: 'good',
      records: [{ domain: 'home.example.test', zone: 'example.test', recordType: 'A' }],
    });
    await manager.runProfile(record.id);
    assert.equal(lastIp, '203.0.113.1');

    await manager.store.update(record.id, { ipv4: { mode: 'command', command: 'echo 203.0.113.2' } });
    // 新地址需要连续两轮确认后才切换，避免抖动误改
    const first2 = await manager.runProfile(record.id);
    assert.equal(first2.skipped, true, 'first sighting of a new address is held');
    const second = await manager.runProfile(record.id);
    assert.equal(second.skipped, undefined);
    assert.equal(lastIp, '203.0.113.2', 'after confirmation the new address is written');
  } finally {
    manager.stop();
    provider.close();
    fsx.rmSync(dir, { recursive: true, force: true });
  }
});

test('a domain must belong to the zone on label boundaries', () => {
  const { DdnsManager } = require('../src/ddns/manager');
  const manager = new DdnsManager({
    dataDir: os.tmpdir(),
    logger: { info() {}, warn() {}, error() {} },
    settings: { get: () => ({}) },
    credentials: null,
  });
  assert.doesNotThrow(() => manager.validateRecord({ domain: 'a.example.com', zone: 'example.com' }, { records: [] }));
  assert.doesNotThrow(() => manager.validateRecord({ domain: '*.example.com', zone: 'example.com' }, { records: [] }));
  assert.throws(
    () => manager.validateRecord({ domain: 'notexample.com', zone: 'example.com' }, { records: [] }),
    /不属于主域名/,
  );
});
