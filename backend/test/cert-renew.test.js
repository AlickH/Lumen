const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { CertificateManager } = require('../src/certificates/manager');
const { SettingsStore } = require('../src/settings');

function selfSigned(dir, cn, days = 20) {
  const keyFile = path.join(dir, `${cn}.key.pem`);
  const certFile = path.join(dir, `${cn}.cert.pem`);
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', String(days),
    '-subj', `/CN=${cn}`, '-addext', `subjectAltName=DNS:${cn}`,
    '-keyout', keyFile, '-out', certFile,
  ], { stdio: 'ignore' });
  return { certificatePem: fs.readFileSync(certFile, 'utf8'), keyPem: fs.readFileSync(keyFile, 'utf8') };
}

test('a certificate imported with existing PEM is still auto-renewed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-renew-'));
  const settings = await new SettingsStore(dir).init();
  await settings.update({ sslRenewDays: 30 });
  const manager = new CertificateManager({ dataDir: dir, logger: { info() {}, warn() {}, error() {} }, settings });
  await manager.init();

  // 模拟从 Lucky 迁移进来：带 PEM、很快就到期
  const pem = selfSigned(dir, 'migrated.test', 10);
  const created = await manager.create({
    name: 'migrated.test',
    domains: ['migrated.test'],
    source: 'acme',
    challenge: 'dns-01',
    provider: 'aliyun',
    certificatePem: pem.certificatePem,
    keyPem: pem.keyPem,
  });

  assert.equal(created.source, 'acme', 'source is normalised to acme');
  assert.equal(created.hasCertificate, true);
  assert.equal(created.effectiveStatus, 'expiring', 'inside the 30-day window');

  // 续签必须会被触发（此处只验证进入签发分支，网络由真实 ACME 决定）
  let attempted = false;
  manager.issue = async (id) => { attempted = true; return manager.summarize(manager.get(id)); };
  const result = await manager.checkAll();
  assert.equal(attempted, true, 'checkAll must try to renew an expiring certificate');
  assert.equal(result.results.length, 1);

  await manager.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a far-from-expiry certificate is left alone', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-renew2-'));
  const settings = await new SettingsStore(dir).init();
  await settings.update({ sslRenewDays: 30 });
  const manager = new CertificateManager({ dataDir: dir, logger: { info() {}, warn() {}, error() {} }, settings });
  await manager.init();

  const pem = selfSigned(dir, 'later.test', 80);
  await manager.create({
    name: 'later.test', domains: ['later.test'], source: 'acme',
    challenge: 'dns-01', provider: 'aliyun',
    certificatePem: pem.certificatePem, keyPem: pem.keyPem,
  });

  let attempted = false;
  manager.issue = async (id) => { attempted = true; return manager.summarize(manager.get(id)); };
  await manager.checkAll();
  assert.equal(attempted, false, 'must not renew outside the window');

  await manager.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('upload and path sources are normalised away', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-renew3-'));
  const settings = await new SettingsStore(dir).init();
  const manager = new CertificateManager({ dataDir: dir, logger: { info() {}, warn() {}, error() {} }, settings });
  await manager.init();
  const pem = selfSigned(dir, 'norm.test', 90);
  const created = await manager.create({
    name: 'norm.test', domains: ['norm.test'], source: 'upload',
    certificatePem: pem.certificatePem, keyPem: pem.keyPem,
  });
  assert.equal(created.source, 'acme');
  await manager.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});
