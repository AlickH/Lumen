const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { LumenService } = require('../src/service');

const logger = { info() {}, warn() {}, error() {}, debug() {}, list() { return []; }, latestId() { return 0; }, clear() {} };

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function service(dir) {
  const env = {
    packaged: false,
    dev: true,
    dataDir: dir,
    webDir: path.join(dir, 'web'),
    frpcBin: '/bin/false',
    gatewayPrefix: '',
    allowNoAuth: true,
    version: 'test',
  };
  const instance = new LumenService({ env, logger });
  await instance.init();
  await instance.updateSettings({ ddnsEnabled: false, webEnabled: false, frpEnabled: false });
  return instance;
}

test('backup keeps the shared credentials the profiles reference', async () => {
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-backup-a-'));
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-backup-b-'));
  const a = await service(dirA);
  const b = await service(dirB);
  try {
    const credential = await a.credentials.create({ name: 'cf', provider: 'cloudflare', values: { token: 'secret-token' } });
    await a.ddns.create({
      name: 'home',
      provider: 'cloudflare',
      credentialId: credential.id,
      records: [{ domain: 'home.example.test', zone: 'example.test' }],
    });

    const backup = await a.exportBackup();
    assert.equal(backup.credentials.length, 1);

    await b.importBackup(backup);
    assert.equal(b.credentials.list().length, 1);
    const profile = b.ddns.list()[0];
    assert.equal(profile.credentialId, credential.id);
    assert.deepEqual(b.ddns.resolveCredentials(b.ddns.get(profile.id)), { token: 'secret-token' });
  } finally {
    await a.shutdown();
    await b.shutdown();
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

test('a failed restore still brings the existing web rules back up', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-backup-c-'));
  const instance = await service(dir);
  try {
    const port = await freePort();
    const existing = {
      id: 'web_existing',
      name: 'existing',
      enabled: true,
      listenHost: '127.0.0.1',
      port,
      tls: false,
      subrules: [],
    };
    await instance.proxy.store.replace([existing]);
    await instance.proxy.start();

    instance.proxy.store.replace = async () => { throw new Error('磁盘写入失败'); };
    await assert.rejects(
      () => instance.importBackup({ settings: { webEnabled: true }, webRules: [] }),
      /磁盘写入失败/,
    );
    const rule = instance.proxy.list().find((item) => item.id === 'web_existing');
    assert.equal(rule.active, true);
  } finally {
    await instance.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
