const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CertificateManager } = require('../src/certificates/manager');
const { SettingsStore } = require('../src/settings');

const logger = { info() {}, warn() {}, error() {} };

test('the ACME account key is reused per directory and stored with 0600', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-acme-account-'));
  const settings = await new SettingsStore(dir).init();
  const manager = new CertificateManager({ dataDir: dir, logger, settings });
  await manager.init();
  try {
    const production = 'https://acme-v02.api.letsencrypt.org/directory';
    const first = await manager.accountKeyFor(production);
    const second = await manager.accountKeyFor(production);
    assert.equal(first, second, 'the same directory must reuse the same account key');
    assert.match(first, /PRIVATE KEY/);

    const certDir = path.join(dir, 'certificates');
    const files = fs.readdirSync(certDir).filter((name) => name.startsWith('account-'));
    assert.equal(files.length, 1);
    const mode = fs.statSync(path.join(certDir, files[0])).mode & 0o777;
    assert.equal(mode, 0o600);

    const staging = 'https://acme-staging-v02.api.letsencrypt.org/directory';
    assert.notEqual(await manager.accountKeyFor(staging), first, 'different directories get separate accounts');
  } finally {
    await manager.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
