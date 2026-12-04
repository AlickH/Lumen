const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { CertificateManager } = require('../src/certificates/manager');
const { SettingsStore } = require('../src/settings');

const PEBBLE_BIN = process.env.PEBBLE_BIN || '';
const CHALLTESTSRV_BIN = process.env.PEBBLE_CHALLTESTSRV_BIN || '';

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForPort(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await new Promise((resolve, reject) => {
        const socket = net.connect(port, '127.0.0.1');
        socket.once('connect', () => {
          socket.destroy();
          resolve();
        });
        socket.once('error', reject);
      });
      return true;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
  return false;
}

test('ACME HTTP-01 issuance works end to end', { skip: !PEBBLE_BIN || !CHALLTESTSRV_BIN, timeout: 120000 }, async () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-pebble-'));
  const dataDir = path.join(workspace, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  const acmePort = await freePort();
  const httpPort = await freePort();
  const dnsPort = await freePort();
  const tlsPort = await freePort();

  const certDir = path.join(workspace, 'certs');
  fs.mkdirSync(certDir);
  const { execFileSync } = require('node:child_process');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3650',
    '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
    '-keyout', path.join(certDir, 'key.pem'), '-out', path.join(certDir, 'cert.pem'),
  ], { stdio: 'ignore' });

  const configPath = path.join(workspace, 'pebble.json');
  fs.writeFileSync(configPath, JSON.stringify({
    pebble: {
      listenAddress: `127.0.0.1:${acmePort}`,
      managementListenAddress: `127.0.0.1:${await freePort()}`,
      certificate: path.join(certDir, 'cert.pem'),
      privateKey: path.join(certDir, 'key.pem'),
      httpPort,
      tlsPort,
      ocspResponderURL: '',
      externalAccountBindingRequired: false,
    },
  }));

  const chall = spawn(CHALLTESTSRV_BIN, [
    '-defaultIPv4', '127.0.0.1',
    '-defaultIPv6', '',
    '-http01', '', '-https01', '', '-tlsalpn01', '',
    '-doh', '', '-dnsserver', `127.0.0.1:${dnsPort}`,
  ], { stdio: 'ignore' });
  await waitForPort(dnsPort);

  const pebble = spawn(PEBBLE_BIN, ['-config', configPath, '-dnsserver', `127.0.0.1:${dnsPort}`], {
    stdio: 'ignore',
    env: { ...process.env, PEBBLE_VA_NOSLEEP: '1', PEBBLE_VA_ALWAYS_VALID: '' },
  });
  await waitForPort(acmePort);

  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const settings = await new SettingsStore(dataDir).init();
  await settings.update({
    acmeDirectory: 'custom',
    acmeCustomDirectory: `https://127.0.0.1:${acmePort}/dir`,
    acmeEmail: 'lumen@example.test',
  });
  const certificates = new CertificateManager({ dataDir, logger, settings });
  await certificates.init();

  try {
    const created = await certificates.create({
      name: 'pebble',
      source: 'acme',
      challenge: 'http-01',
      httpPort,
      domains: ['lumen.test'],
      keyType: 'ec-256',
    });
    const issued = await certificates.issue(created.id);
    assert.equal(issued.effectiveStatus, 'valid');
    assert.ok(issued.notAfter > Date.now());
    const pem = await certificates.readPem(certificates.get(created.id));
    assert.match(pem.certificatePem, /BEGIN CERTIFICATE/);
    assert.match(pem.keyPem, /BEGIN/);
  } finally {
    await certificates.stop();
    pebble.kill('SIGTERM');
    chall.kill('SIGTERM');
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('ACME DNS-01 issuance publishes and cleans TXT records', { skip: !PEBBLE_BIN || !CHALLTESTSRV_BIN, timeout: 120000 }, async () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-pebble-dns-'));
  const dataDir = path.join(workspace, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  const acmePort = await freePort();
  const httpPort = await freePort();
  const dnsPort = await freePort();
  const managementPort = await freePort();
  const tlsPort = await freePort();

  const certDir = path.join(workspace, 'certs');
  fs.mkdirSync(certDir);
  const { execFileSync } = require('node:child_process');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3650',
    '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
    '-keyout', path.join(certDir, 'key.pem'), '-out', path.join(certDir, 'cert.pem'),
  ], { stdio: 'ignore' });

  const configPath = path.join(workspace, 'pebble.json');
  fs.writeFileSync(configPath, JSON.stringify({
    pebble: {
      listenAddress: `127.0.0.1:${acmePort}`,
      managementListenAddress: `127.0.0.1:${await freePort()}`,
      certificate: path.join(certDir, 'cert.pem'),
      privateKey: path.join(certDir, 'key.pem'),
      httpPort,
      tlsPort,
      ocspResponderURL: '',
      externalAccountBindingRequired: false,
    },
  }));

  const chall = spawn(CHALLTESTSRV_BIN, [
    '-defaultIPv4', '127.0.0.1',
    '-defaultIPv6', '',
    '-http01', '', '-https01', '', '-tlsalpn01', '',
    '-doh', '', '-dnsserver', `127.0.0.1:${dnsPort}`,
    '-management', `127.0.0.1:${managementPort}`,
  ], { stdio: 'ignore' });
  await waitForPort(dnsPort);
  await waitForPort(managementPort);

  const pebble = spawn(PEBBLE_BIN, ['-config', configPath, '-dnsserver', `127.0.0.1:${dnsPort}`], {
    stdio: 'ignore',
    env: { ...process.env, PEBBLE_VA_NOSLEEP: '1', PEBBLE_VA_ALWAYS_VALID: '' },
  });
  await waitForPort(acmePort);

  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const settings = await new SettingsStore(dataDir).init();
  await settings.update({
    acmeDirectory: 'custom',
    acmeCustomDirectory: `https://127.0.0.1:${acmePort}/dir`,
    acmeEmail: 'lumen@example.test',
  });
  const dns = require('node:dns');
  const dnsResolver = {
    resolveTxt: (name) => new Promise((resolve, reject) => {
      const resolver = new dns.Resolver();
      resolver.setServers([`127.0.0.1:${dnsPort}`]);
      resolver.resolveTxt(name, (error, rows) => (error ? reject(error) : resolve(rows)));
    }),
  };
  const certificates = new CertificateManager({ dataDir, logger, settings, dnsResolver });
  await certificates.init();

  try {
    const created = await certificates.create({
      name: 'pebble-dns',
      source: 'acme',
      challenge: 'dns-01',
      provider: 'callback',
      zone: 'lumen.test',
      domains: ['lumen.test'],
      keyType: 'ec-256',
      credentials: {
        url: `http://127.0.0.1:${managementPort}/set-txt`,
        method: 'POST',
        body: '{"host":"_acme-challenge.lumen.test.","value":"{ip}"}',
      },
    });
    const issued = await certificates.issue(created.id);
    assert.equal(issued.effectiveStatus, 'valid');
    assert.ok(issued.notAfter > Date.now());
    const pem = await certificates.readPem(certificates.get(created.id));
    assert.match(pem.certificatePem, /BEGIN CERTIFICATE/);
  } finally {
    await certificates.stop();
    pebble.kill('SIGTERM');
    chall.kill('SIGTERM');
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('automatic renewal reissues certificates that are inside the renew window', { skip: !PEBBLE_BIN || !CHALLTESTSRV_BIN, timeout: 180000 }, async () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-pebble-renew-'));
  const dataDir = path.join(workspace, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  const acmePort = await freePort();
  const httpPort = await freePort();
  const dnsPort = await freePort();
  const tlsPort = await freePort();

  const certDir = path.join(workspace, 'certs');
  fs.mkdirSync(certDir);
  const { execFileSync } = require('node:child_process');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3650',
    '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
    '-keyout', path.join(certDir, 'key.pem'), '-out', path.join(certDir, 'cert.pem'),
  ], { stdio: 'ignore' });

  const configPath = path.join(workspace, 'pebble.json');
  fs.writeFileSync(configPath, JSON.stringify({
    pebble: {
      listenAddress: `127.0.0.1:${acmePort}`,
      managementListenAddress: `127.0.0.1:${await freePort()}`,
      certificate: path.join(certDir, 'cert.pem'),
      privateKey: path.join(certDir, 'key.pem'),
      httpPort,
      tlsPort,
      ocspResponderURL: '',
      externalAccountBindingRequired: false,
    },
  }));

  const chall = spawn(CHALLTESTSRV_BIN, [
    '-defaultIPv4', '127.0.0.1',
    '-defaultIPv6', '',
    '-http01', '', '-https01', '', '-tlsalpn01', '',
    '-doh', '', '-dnsserver', `127.0.0.1:${dnsPort}`,
  ], { stdio: 'ignore' });
  await waitForPort(dnsPort);

  const pebble = spawn(PEBBLE_BIN, ['-config', configPath, '-dnsserver', `127.0.0.1:${dnsPort}`], {
    stdio: 'ignore',
    env: { ...process.env, PEBBLE_VA_NOSLEEP: '1', PEBBLE_VA_ALWAYS_VALID: '' },
  });
  await waitForPort(acmePort);

  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const settings = await new SettingsStore(dataDir).init();
  await settings.update({
    acmeDirectory: 'custom',
    acmeCustomDirectory: `https://127.0.0.1:${acmePort}/dir`,
    acmeEmail: 'lumen@example.test',
    sslRenewDays: 30,
  });
  const certificates = new CertificateManager({ dataDir, logger, settings });
  await certificates.init();

  try {
    const created = await certificates.create({
      name: 'renew',
      source: 'acme',
      challenge: 'http-01',
      httpPort,
      domains: ['lumen.test'],
      keyType: 'ec-256',
    });

    // Pretend the stored certificate expires in 5 days so checkAll() must renew it.
    const soon = Date.now() + 5 * 24 * 3600 * 1000;
    await certificates.store.update(created.id, { notAfter: soon, notBefore: Date.now(), status: 'expiring' });
    const before = certificates.get(created.id);
    assert.equal(before.notAfter, soon);

    const result = await certificates.checkAll();
    assert.equal(result.results.length, 1);
    assert.ok(!result.results[0].error, `renewal failed: ${result.results[0].error}`);

    const after = certificates.get(created.id);
    assert.ok(after.notAfter > soon, 'notAfter should move beyond the simulated expiry');
    assert.equal(after.effectiveStatus ?? certificates.summarize(after).effectiveStatus, 'valid');
    assert.ok(after.lastIssuedAt > 0, 'lastIssuedAt should be recorded on renewal');
    const pem = await certificates.readPem(after);
    assert.match(pem.certificatePem, /BEGIN CERTIFICATE/);
  } finally {
    await certificates.stop();
    pebble.kill('SIGTERM');
    chall.kill('SIGTERM');
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('checkAll skips certificates that are still outside the renew window', { skip: !PEBBLE_BIN || !CHALLTESTSRV_BIN, timeout: 60000 }, async () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-pebble-skip-'));
  const dataDir = path.join(workspace, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const settings = await new SettingsStore(dataDir).init();
  await settings.update({ sslRenewDays: 30 });
  const certificates = new CertificateManager({ dataDir, logger, settings });
  await certificates.init();
  try {
    const created = await certificates.create({
      name: 'still-valid',
      source: 'acme',
      challenge: 'dns-01',
      provider: 'callback',
      domains: ['later.test'],
    });
    const far = Date.now() + 80 * 24 * 3600 * 1000;
    await certificates.store.update(created.id, { notAfter: far, notBefore: Date.now(), status: 'valid' });
    const result = await certificates.checkAll();
    assert.equal(result.results.length, 0, 'nothing should be renewed');
    assert.equal(certificates.get(created.id).notAfter, far);
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});
