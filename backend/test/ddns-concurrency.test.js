const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { DdnsManager } = require('../src/ddns/manager');
const { SettingsStore } = require('../src/settings');

const logger = { info() {}, warn() {}, error() {}, debug() {} };

test('two syncs of the same profile run one after another', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-ddns-race-'));
  const settings = await new SettingsStore(dir).init();
  // 关掉自动同步，只测手动触发的并发。
  await settings.update({ ddnsEnabled: false, ddnsConfirmRounds: 1 });

  let active = 0;
  let maxActive = 0;
  let calls = 0;
  const provider = http.createServer((req, res) => {
    active += 1;
    calls += 1;
    maxActive = Math.max(maxActive, active);
    setTimeout(() => {
      active -= 1;
      res.end('good');
    }, 80);
  });
  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));

  const manager = new DdnsManager({ dataDir: dir, logger, settings });
  await manager.init();
  try {
    const profile = await manager.create({
      name: 'home',
      provider: 'callback',
      credentials: {
        url: `http://127.0.0.1:${provider.address().port}/update?domain={domain}&ip={ip}`,
        successKeyword: 'good',
      },
      ipv4: { mode: 'command', command: 'echo 203.0.113.5' },
      records: [{ domain: 'home.example.test', zone: 'example.test', recordType: 'A' }],
    });

    await Promise.all([manager.runOne(profile.id), manager.runOne(profile.id)]);
    assert.equal(calls, 2, 'both syncs must reach the provider');
    assert.equal(maxActive, 1, 'the provider must never see two writes at once');
  } finally {
    manager.stop();
    provider.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
