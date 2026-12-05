const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { WebProxyManager } = require('../src/proxy/manager');
const { CertificateManager } = require('../src/certificates/manager');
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

function selfSigned(dir, commonName) {
  const keyFile = path.join(dir, 'key.pem');
  const certFile = path.join(dir, 'cert.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-days', '120',
    '-subj', `/CN=${commonName}`,
    '-addext', `subjectAltName=DNS:${commonName}`,
    '-keyout', keyFile, '-out', certFile,
  ], { stdio: 'ignore' });
  return { certificatePem: fs.readFileSync(certFile, 'utf8'), keyPem: fs.readFileSync(keyFile, 'utf8') };
}

test('TLS web rule serves HTTPS with the selected certificate', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-tls-'));
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const settings = await new SettingsStore(dataDir).init();
  const certificates = new CertificateManager({ dataDir, logger, settings });
  await certificates.init();
  const manager = new WebProxyManager({ dataDir, logger, settings, certificates });
  await manager.init();

  const pem = selfSigned(dataDir, 'secure.test');
  const certificate = await certificates.create({
    name: 'secure.test',
    source: 'upload',
    domains: ['secure.test'],
    certificatePem: pem.certificatePem,
    keyPem: pem.keyPem,
  });
  assert.equal(certificate.effectiveStatus, 'valid');

  const backend = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('backend-ok');
  });
  await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve));

  const listenPort = await freePort();
  await manager.create({
    name: 'tls',
    port: listenPort,
    listenHost: '127.0.0.1',
    tls: true,
    certificateId: certificate.id,
    subrules: [{
      name: 'secure',
      domains: ['secure.test'],
      target: `http://127.0.0.1:${backend.address().port}`,
    }],
  });

  try {
    const result = await new Promise((resolve, reject) => {
      const request = https.request(
        {
          hostname: '127.0.0.1',
          port: listenPort,
          path: '/',
          headers: { Host: 'secure.test' },
          servername: 'secure.test',
          rejectUnauthorized: false,
          agent: false,
        },
        (res) => {
          const cert = res.socket.getPeerCertificate();
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString(), cert }));
        },
      );
      request.on('error', reject);
      request.end();
    });
    assert.equal(result.status, 200);
    assert.equal(result.body, 'backend-ok');
    assert.match(result.cert.subject.CN, /secure\.test/);
  } finally {
    await manager.stop();
    backend.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('certificate files are written with restrictive permissions', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-cert-perm-'));
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const settings = await new SettingsStore(dataDir).init();
  const certificates = new CertificateManager({ dataDir, logger, settings });
  await certificates.init();
  const pem = selfSigned(dataDir, 'perm.test');
  const record = await certificates.create({
    name: 'perm.test',
    source: 'upload',
    domains: ['perm.test'],
    certificatePem: pem.certificatePem,
    keyPem: pem.keyPem,
  });
  try {
    const files = certificates.filesFor(certificates.get(record.id));
    assert.equal(fs.statSync(files.certificate).mode & 0o777, 0o600);
    assert.equal(fs.statSync(files.key).mode & 0o777, 0o600);
    const read = await certificates.readPem(certificates.get(record.id));
    assert.match(read.certificatePem, /BEGIN CERTIFICATE/);
    assert.match(read.keyPem, /BEGIN/);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('stored certificate PEM is not duplicated in certificates.json', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-cert-store-'));
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const settings = await new SettingsStore(dataDir).init();
  const certificates = new CertificateManager({ dataDir, logger, settings });
  await certificates.init();
  const pem = selfSigned(dataDir, 'store.test');
  await certificates.create({
    name: 'store.test',
    source: 'upload',
    domains: ['store.test'],
    certificatePem: pem.certificatePem,
    keyPem: pem.keyPem,
  });
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'certificates.json'), 'utf8'));
    assert.equal(raw[0].certificatePem, '');
    assert.equal(raw[0].keyPem, '');
    assert.equal(raw[0].domains[0], 'store.test');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('certificates in use by a web rule cannot be deleted', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-cert-inuse-'));
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const settings = await new SettingsStore(dataDir).init();
  const certificates = new CertificateManager({
    dataDir,
    logger,
    settings,
    findUsers: () => ['home'],
  });
  await certificates.init();
  const pem = selfSigned(dataDir, 'inuse.test');
  const record = await certificates.create({
    name: 'inuse.test',
    source: 'upload',
    domains: ['inuse.test'],
    certificatePem: pem.certificatePem,
    keyPem: pem.keyPem,
  });
  try {
    await assert.rejects(() => certificates.remove(record.id), /正在被 Web 服务规则使用/);
    assert.ok(certificates.get(record.id));
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('zip extraction reads entries through the central directory', () => {
  const { extractCertificate, readZipEntries } = require('../src/importer/zip');
  const buildZip = (files) => {
    const chunks = [];
    const central = [];
    let offset = 0;
    for (const [name, content] of files) {
      const data = Buffer.from(content);
      const nameBuf = Buffer.from(name);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt32LE(data.length, 18);
      local.writeUInt16LE(nameBuf.length, 26);
      chunks.push(local, nameBuf, data);
      const cd = Buffer.alloc(46);
      cd.writeUInt32LE(0x02014b50, 0);
      cd.writeUInt32LE(data.length, 20);
      cd.writeUInt16LE(nameBuf.length, 28);
      cd.writeUInt32LE(offset, 42);
      central.push(cd, nameBuf);
      offset += local.length + nameBuf.length + data.length;
    }
    const centralBuf = Buffer.concat(central);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(files.length, 8);
    eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...chunks, centralBuf, eocd]);
  };

  const pemCert = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n';
  const pemKey = '-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----\n';
  const zip = buildZip([
    ['a.crt', pemCert],
    ['a.key', pemKey],
    ['a_issuerCertificate.crt', '-----BEGIN CERTIFICATE-----\nISSUER\n-----END CERTIFICATE-----\n'],
  ]);

  const entries = readZipEntries(zip);
  assert.equal(entries.size, 3);
  assert.ok(entries.has('a_issuerCertificate.crt'));

  const extracted = extractCertificate(zip.toString('base64'));
  assert.ok(extracted);
  assert.match(extracted.certificatePem, /BEGIN CERTIFICATE/);
  assert.doesNotMatch(extracted.certificatePem, /ISSUER/, 'issuer cert must not be the picked leaf');
  assert.match(extracted.keyPem, /BEGIN PRIVATE KEY/);

  assert.equal(extractCertificate(''), null);
  assert.equal(extractCertificate(Buffer.from('not a zip').toString('base64')), null);
});
