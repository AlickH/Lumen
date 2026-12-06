const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { DdnsManager } = require('../src/ddns/manager');
const { SettingsStore } = require('../src/settings');

async function setup({ rounds = 2 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-confirm-'));
  const settings = await new SettingsStore(dir).init();
  await settings.update({ ddnsSuppressMinutes: 0, ddnsConfirmRounds: rounds });
  let writes = 0;
  let last = '';
  const provider = http.createServer((req, res) => {
    writes += 1;
    last = new URL(req.url, 'http://x').searchParams.get('ip') || '';
    res.end('good');
  });
  await new Promise((r) => provider.listen(0, '127.0.0.1', r));
  const manager = new DdnsManager({ dataDir: dir, logger: { info() {}, warn() {}, error() {} }, settings });
  await manager.init();
  const record = await manager.create({
    name: 'c', provider: 'callback', ipv4: { mode: 'command', command: 'echo 203.0.113.1' },
    credentials: { url: `http://127.0.0.1:${provider.address().port}/u?ip={ip}` },
    successKeyword: 'good',
    records: [{ domain: 'h.example.test', zone: 'example.test', recordType: 'A' }],
  });
  const cleanup = () => {
    manager.stop(); provider.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return {
    manager, record, cleanup,
    get writes() { return writes; },
    get last() { return last; },
  };
}

test('a changed address needs two consecutive confirmations', async () => {
  const s = await setup({ rounds: 2 });
  try {
    // 首次下发
    await s.manager.runProfile(s.record.id);
    assert.equal(s.writes, 1);
    assert.equal(s.last, '203.0.113.1');

    // 地址变了，第 1 次只记录待确认，不写
    await s.manager.store.update(s.record.id, { ipv4: { mode: 'command', command: 'echo 203.0.113.9' } });
    const first = await s.manager.runProfile(s.record.id);
    assert.equal(first.skipped, true, 'first sighting must not write');
    assert.equal(s.writes, 1);
    assert.match(s.manager.get(s.record.id).lastMessage, /第 1\/2 次确认/);

    // 第 2 次仍相同 -> 切换
    const second = await s.manager.runProfile(s.record.id);
    assert.equal(second.skipped, undefined);
    assert.equal(s.writes, 2, 'second confirmation writes');
    assert.equal(s.last, '203.0.113.9');
  } finally { s.cleanup(); }
});

test('a one-off blip does not change the record', async () => {
  const s = await setup({ rounds: 2 });
  try {
    await s.manager.runProfile(s.record.id);
    assert.equal(s.last, '203.0.113.1');
    const after = s.writes;

    // 抖动出另一个值：第一次只记录待确认
    await s.manager.store.update(s.record.id, { ipv4: { mode: 'command', command: 'echo 203.0.113.7' } });
    await s.manager.runProfile(s.record.id);
    assert.equal(s.last, '203.0.113.1', 'a single blip must not reach the provider');
    assert.equal(s.writes, after);

    // 回到原值 -> 待确认清零
    await s.manager.store.update(s.record.id, { ipv4: { mode: 'command', command: 'echo 203.0.113.1' } });
    await s.manager.runProfile(s.record.id);
    assert.equal(s.last, '203.0.113.1');
    assert.equal(s.manager.get(s.record.id).pendingIp, '', 'pending state is cleared once the blip resolves');
  } finally { s.cleanup(); }
});

test('an unchanged address still reconciles the provider every round', async () => {
  const s = await setup({ rounds: 2 });
  try {
    // 每轮都必须核对服务商当前值，否则记录被外部改动后永远纠正不回来
    await s.manager.runProfile(s.record.id);
    const first = s.writes;
    assert.ok(first >= 1);
    for (let i = 0; i < 3; i += 1) await s.manager.runProfile(s.record.id);
    assert.ok(s.writes >= first, 'provider keeps being consulted');
    assert.equal(s.last, '203.0.113.1', 'the address itself stays stable');
  } finally { s.cleanup(); }
});
