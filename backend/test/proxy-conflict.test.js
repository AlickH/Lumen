const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { WebProxyManager } = require('../src/proxy/manager');
const { SettingsStore } = require('../src/settings');

const logger = { info() {}, warn() {}, error() {}, debug() {} };

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-conflict-'));
  const settings = await new SettingsStore(dir).init();
  const manager = new WebProxyManager({
    dataDir: dir,
    logger,
    settings,
    certificates: { readPemById: async () => null },
  });
  await manager.init();
  return {
    manager,
    cleanup: async () => {
      await manager.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function rule(name, port, extra = {}) {
  return { name, port, listenHost: '127.0.0.1', subrules: [], ...extra };
}

test('a second rule on the same port is rejected instead of silently taking over', async () => {
  const s = await setup();
  try {
    const port = await freePort();
    await s.manager.create(rule('first', port));
    await assert.rejects(
      () => s.manager.create(rule('second', port)),
      (error) => error.status === 409 && /端口 \d+ 已被规则「first」使用/.test(error.message),
    );
    assert.equal(s.manager.list().length, 1);
    assert.equal(s.manager.listeners.size, 1);
  } finally {
    await s.cleanup();
  }
});

test('a wildcard listener conflicts with a specific address on the same port', async () => {
  const s = await setup();
  try {
    const port = await freePort();
    await s.manager.create(rule('wildcard', port, { listenHost: '0.0.0.0' }));
    await assert.rejects(
      () => s.manager.create(rule('loopback', port, { listenHost: '127.0.0.1' })),
      (error) => error.status === 409,
    );
  } finally {
    await s.cleanup();
  }
});

test('the same port can be reused once the occupying rule is disabled', async () => {
  const s = await setup();
  try {
    const port = await freePort();
    const first = await s.manager.create(rule('first', port));
    await s.manager.update(first.id, { enabled: false });
    const second = await s.manager.create(rule('second', port));
    assert.equal(second.active, true);

    await assert.rejects(
      () => s.manager.update(first.id, { enabled: true }),
      (error) => error.status === 409,
    );
  } finally {
    await s.cleanup();
  }
});

test('rules left on the same port by older versions report the conflict and recover', async () => {
  const s = await setup();
  try {
    const port = await freePort();
    await s.manager.store.add(rule('first', port));
    await s.manager.store.add(rule('second', port));
    await s.manager.start();

    const list = s.manager.list();
    assert.equal(list.filter((item) => item.active).length, 1);
    const blocked = list.find((item) => !item.active);
    assert.match(blocked.listenError, /已被规则/);

    await s.manager.remove(list.find((item) => item.active).id);
    const recovered = s.manager.list().find((item) => item.id === blocked.id);
    assert.equal(recovered.active, true);
    assert.equal(recovered.listenError, '');
  } finally {
    await s.cleanup();
  }
});

test('disabling a blocked rule leaves the occupying listener alone', async () => {
  const s = await setup();
  try {
    const port = await freePort();
    await s.manager.store.add(rule('first', port));
    await s.manager.store.add(rule('second', port));
    await s.manager.start();

    const blocked = s.manager.list().find((item) => !item.active);
    const owner = s.manager.list().find((item) => item.active);
    await s.manager.update(blocked.id, { enabled: false });

    const after = s.manager.list();
    assert.equal(after.find((item) => item.id === owner.id).active, true);
    assert.equal(after.find((item) => item.id === blocked.id).active, false);
  } finally {
    await s.cleanup();
  }
});
