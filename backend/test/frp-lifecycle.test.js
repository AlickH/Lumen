const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FrpManager } = require('../src/frp/manager');
const { SettingsStore } = require('../src/settings');

const logger = { info() {}, warn() {}, error() {}, debug() {} };

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-frp-life-'));
  const settings = await new SettingsStore(dir).init();
  const manager = new FrpManager({ dataDir: dir, logger, settings, frpcBin: '/bin/false' });
  await manager.init();
  return {
    manager,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('disabling a running instance stops it instead of restarting it', async () => {
  const s = await setup();
  try {
    const instance = await s.manager.create({
      name: 'server',
      serverAddr: 'frp.example.test',
      serverPort: 7000,
      enabled: true,
      autoStart: false,
    });
    // 模拟已在运行的 frpc，只验证 update 的分支选择。
    s.manager.runtimeFor(instance.id).child = { exitCode: null };
    const calls = [];
    s.manager.stop = async () => { calls.push('stop'); };
    s.manager.start = async () => { calls.push('start'); };
    s.manager.reload = async () => { calls.push('reload'); };

    await s.manager.update(instance.id, { enabled: false });
    assert.deepEqual(calls, ['stop']);
    assert.equal(s.manager.get(instance.id).enabled, false);
  } finally {
    s.cleanup();
  }
});

test('an enabled instance still hot reloads on proxy-only changes', async () => {
  const s = await setup();
  try {
    const instance = await s.manager.create({
      name: 'server',
      serverAddr: 'frp.example.test',
      serverPort: 7000,
      autoStart: false,
    });
    s.manager.runtimeFor(instance.id).child = { exitCode: null };
    const calls = [];
    s.manager.stop = async () => { calls.push('stop'); };
    s.manager.start = async () => { calls.push('start'); };
    s.manager.reload = async () => { calls.push('reload'); };

    await s.manager.update(instance.id, { logLevel: 'debug' });
    assert.deepEqual(calls, ['reload']);
  } finally {
    s.cleanup();
  }
});
