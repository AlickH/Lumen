const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { DdnsManager } = require('../src/ddns/manager');
const { SettingsStore } = require('../src/settings');

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-profile-'));
  const settings = await new SettingsStore(dir).init();
  await settings.update({ ddnsSuppressMinutes: 0, ddnsConfirmRounds: 2 });
  let writes = 0;
  const seen = [];
  const provider = http.createServer((req, res) => {
    writes += 1;
    seen.push(new URL(req.url, 'http://x').searchParams.get('domain') || '');
    res.end('good');
  });
  await new Promise((r) => provider.listen(0, '127.0.0.1', r));
  const manager = new DdnsManager({ dataDir: dir, logger: { info() {}, warn() {}, error() {} }, settings });
  await manager.init();
  return {
    manager, settings,
    get writes() { return writes; },
    get seen() { return seen; },
    cleanup: () => { manager.stop(); provider.close(); fs.rmSync(dir, { recursive: true, force: true }); },
    url: `http://127.0.0.1:${provider.address().port}/u?domain={domain}&ip={ip}`,
  };
}

test('one profile holds the IP settings and many domains', async () => {
  const s = await setup();
  try {
    const profile = await s.manager.create({
      name: '阿里云',
      provider: 'callback',
      credentials: { url: s.url },
      successKeyword: 'good',
      ipv4: { mode: 'command', command: 'echo 203.0.113.5' },
      ipv6: { mode: 'sources' },
      records: [
        { domain: 'a.example.test', zone: 'example.test', recordType: 'A' },
        { domain: 'b.example.test', zone: 'example.test', recordType: 'A' },
        { domain: 'c.example.test', zone: 'example.test', recordType: 'A' },
      ],
    });

    assert.equal(profile.records.length, 3);
    // 域名记录里不应出现任何凭据/服务商字段
    for (const record of profile.records) {
      assert.equal(record.credentials, undefined);
      assert.equal(record.provider, undefined);
    }

    const result = await s.manager.runProfile(profile.id);
    assert.equal(result.results.length, 3, 'all three domains synced');
    assert.equal(s.writes, 3);
    assert.deepEqual(s.seen.sort(), ['a.example.test', 'b.example.test', 'c.example.test']);
  } finally { s.cleanup(); }
});

test('adding a domain does not require resupplying credentials', async () => {
  const s = await setup();
  try {
    const profile = await s.manager.create({
      name: 'p', provider: 'callback', credentials: { url: s.url }, successKeyword: 'good',
      ipv4: { mode: 'command', command: 'echo 203.0.113.5' },
      records: [{ domain: 'a.example.test', zone: 'example.test' }],
    });
    const updated = await s.manager.addRecord(profile.id, {
      domain: 'new.example.test', zone: 'example.test', recordType: 'A',
    });
    assert.equal(updated.records.length, 2);
    // 凭据仍然是主配置那一份
    assert.equal(updated.credentials, undefined);
    assert.equal(updated.credentialId, profile.credentialId);
  } finally { s.cleanup(); }
});

test('duplicate domains inside one profile are rejected', async () => {
  const s = await setup();
  try {
    const profile = await s.manager.create({
      name: 'p', provider: 'callback', credentials: { url: s.url }, successKeyword: 'good',
      ipv4: { mode: 'command', command: 'echo 203.0.113.5' },
      records: [{ domain: 'a.example.test', zone: 'example.test' }],
    });
    await assert.rejects(
      () => s.manager.addRecord(profile.id, { domain: 'a.example.test', zone: 'example.test' }),
      /域名重复/,
    );
  } finally { s.cleanup(); }
});

test('a disabled domain is skipped while others still sync', async () => {
  const s = await setup();
  try {
    const profile = await s.manager.create({
      name: 'p', provider: 'callback', credentials: { url: s.url }, successKeyword: 'good',
      ipv4: { mode: 'command', command: 'echo 203.0.113.5' },
      records: [
        { domain: 'on.example.test', zone: 'example.test', enabled: true },
        { domain: 'off.example.test', zone: 'example.test', enabled: false },
      ],
    });
    await s.manager.runProfile(profile.id);
    assert.deepEqual(s.seen, ['on.example.test'], 'only the enabled domain is written');
  } finally { s.cleanup(); }
});

test('IP is fetched once per profile, not once per domain', async () => {
  const s = await setup();
  try {
    const profile = await s.manager.create({
      name: 'p', provider: 'callback', credentials: { url: s.url }, successKeyword: 'good',
      // 每次执行都追加一行计数，用于确认只执行了一次
      ipv4: { mode: 'command', command: 'echo 203.0.113.5 >> /tmp/_lumen_ipcalls.txt; echo 203.0.113.5' },
      records: [
        { domain: 'a.example.test', zone: 'example.test' },
        { domain: 'b.example.test', zone: 'example.test' },
      ],
    });
    try { fs.rmSync('/tmp/_lumen_ipcalls.txt', { force: true }); } catch { /* ignore */ }
    await s.manager.runProfile(profile.id);
    const calls = fs.readFileSync('/tmp/_lumen_ipcalls.txt', 'utf8').trim().split('\n').length;
    assert.equal(calls, 1, 'IP command runs once per profile');
    fs.rmSync('/tmp/_lumen_ipcalls.txt', { force: true });
  } finally { s.cleanup(); }
});

test('legacy per-domain tasks are merged into profiles on startup', async () => {
  const fsx = require('node:fs');
  const osx = require('node:os');
  const pathx = require('node:path');
  const dir = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'lumen-legacy2-'));
  fsx.writeFileSync(pathx.join(dir, 'ddns.json'), JSON.stringify([
    { id: 'l1', name: 'Ali', provider: 'aliyun', zone: 'z.com', domain: 'a.z.com',
      recordType: 'A', ttl: 600, ipMode: 'command', ipCommand: 'echo 1.1.1.1',
      credentials: { accessKeyId: 'K', accessKeySecret: 'S' } },
    { id: 'l2', name: 'b', provider: 'aliyun', zone: 'z.com', domain: 'b.z.com',
      recordType: 'A', ttl: 600, ipMode: 'command', ipCommand: 'echo 1.1.1.1',
      credentials: { accessKeyId: 'K', accessKeySecret: 'S' } },
  ]));
  const settings = await new SettingsStore(dir).init();
  const manager = new DdnsManager({ dataDir: dir, logger: { info() {}, warn() {}, error() {} }, settings });
  await manager.init();
  try {
    const profiles = manager.list();
    assert.equal(profiles.length, 1, 'two legacy tasks become one profile');
    assert.equal(profiles[0].records.length, 2);
    assert.deepEqual(profiles[0].records.map((r) => r.domain).sort(), ['a.z.com', 'b.z.com']);
    assert.equal(profiles[0].ipv4.mode, 'command');
    assert.equal(profiles[0].ipv4.command, 'echo 1.1.1.1');
    assert.equal(profiles[0].ipv6.mode, 'command', 'legacy single config applies to v6 too');
  } finally {
    manager.stop();
    fsx.rmSync(dir, { recursive: true, force: true });
  }
});

test('IPv4 and IPv6 sources are configured independently', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-ipsrc-'));
  const settings = await new SettingsStore(dir).init();
  const manager = new DdnsManager({ dataDir: dir, logger: { info() {}, warn() {}, error() {} }, settings });
  await manager.init();
  try {
    const profile = await manager.create({
      name: 'split',
      provider: 'callback',
      credentials: { url: 'http://127.0.0.1:1/x' },
      ipv4: { mode: 'command', command: 'echo 203.0.113.10' },
      ipv6: { mode: 'interface', interface: 'eth0' },
      records: [{ domain: 'a.example.test', zone: 'example.test', recordType: 'A+AAAA' }],
    });
    assert.equal(profile.ipv4.mode, 'command');
    assert.equal(profile.ipv4.command, 'echo 203.0.113.10');
    assert.equal(profile.ipv6.mode, 'interface');
    assert.equal(profile.ipv6.interface, 'eth0');
  } finally {
    manager.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy single IP config is applied to both families', async () => {
  const { normalizeProfile } = require('../src/ddns/manager');
  // 旧数据只有一组 ip* 字段
  const profile = normalizeProfile({
    name: 'old', provider: 'aliyun', ipMode: 'command', ipCommand: 'echo 203.0.113.1',
  });
  assert.equal(profile.ipv4.mode, 'command');
  assert.equal(profile.ipv6.mode, 'command');
  assert.equal(profile.ipv4.command, 'echo 203.0.113.1');
  assert.equal(profile.ipv6.command, 'echo 203.0.113.1');
});
