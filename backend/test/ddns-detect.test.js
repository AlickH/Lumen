const test = require('node:test');
const assert = require('node:assert/strict');
const { detectFromSources, detectFromCommand } = require('../src/ddns/ip-source');

// 起一个本地 HTTP 服务，按路径返回预设的 IP
function startResolver(map) {
  const http = require('node:http');
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const value = map[req.url];
      if (value === undefined) { res.writeHead(500); res.end('err'); return; }
      if (value === null) { res.writeHead(503); res.end('down'); return; }
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(value);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

test('sources agree: the shared address is used', async () => {
  const server = await startResolver({ '/a': '203.0.113.10', '/b': '203.0.113.10' });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const result = await detectFromSources({ family: 4, sources: [`${base}/a`, `${base}/b`], timeoutMs: 3000 });
    assert.equal(result.ip, '203.0.113.10');
    assert.equal(result.votes, '2/2');
  } finally {
    server.close();
  }
});

test('sources disagree: refuses to pick one', async () => {
  const server = await startResolver({ '/a': '203.0.113.10', '/b': '198.51.100.7' });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await assert.rejects(
      () => detectFromSources({ family: 4, sources: [`${base}/a`, `${base}/b`], timeoutMs: 3000 }),
      /探测结果不一致/,
    );
  } finally {
    server.close();
  }
});

test('sources disagree but majority agrees: majority wins', async () => {
  const server = await startResolver({ '/a': '203.0.113.10', '/b': '203.0.113.10', '/c': '198.51.100.7' });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const result = await detectFromSources({ family: 4, sources: [`${base}/a`, `${base}/b`, `${base}/c`], timeoutMs: 3000 });
    assert.equal(result.ip, '203.0.113.10');
    assert.equal(result.votes, '2/3');
  } finally {
    server.close();
  }
});

test('dead sources are ignored while a live one answers', async () => {
  const server = await startResolver({ '/a': null, '/b': '203.0.113.10' });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const result = await detectFromSources({ family: 4, sources: [`${base}/a`, `${base}/b`], timeoutMs: 3000 });
    assert.equal(result.ip, '203.0.113.10');
    assert.equal(result.votes, '1/1');
  } finally {
    server.close();
  }
});

test('all sources down raises an error listing each failure', async () => {
  const server = await startResolver({ '/a': null, '/b': null });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await assert.rejects(
      () => detectFromSources({ family: 4, sources: [`${base}/a`, `${base}/b`], timeoutMs: 3000 }),
      /所有探测接口都失败了/,
    );
  } finally {
    server.close();
  }
});

test('command mode reads the first valid IPv4 from noisy output', async () => {
  const result = await detectFromCommand({ command: 'echo "your ipv4 is 203.0.113.9 ok"', family: 4, timeoutMs: 5000 });
  assert.equal(result.ip, '203.0.113.9');
});

test('command mode rejects output without an IP', async () => {
  await assert.rejects(
    () => detectFromCommand({ command: 'echo no-address-here', family: 4, timeoutMs: 5000 }),
    /命令输出里没有找到/,
  );
});

test('command mode surfaces failures', async () => {
  await assert.rejects(
    () => detectFromCommand({ command: 'exit 4', family: 4, timeoutMs: 5000 }),
    /执行取 IP 命令失败/,
  );
});

test('router mode requires host and command', async () => {
  const { detectFromRouter } = require('../src/ddns/ip-source');
  await assert.rejects(
    () => detectFromRouter({ router: { host: '', command: '' }, family: 4, timeoutMs: 2000 }),
    /路由器模式需要填写路由器地址与执行命令/,
  );
});

test('all four acquisition modes are selectable', async () => {
  const { detectPublicIp } = require('../src/ddns/ip-source');
  // network / router / command 三种之外，sources 已由其它用例覆盖
  const modes = ['sources', 'interface', 'router', 'command'];
  for (const mode of modes) {
    if (mode === 'sources') continue;
    // 缺少必要参数时必须给出明确错误，而不是静默失败
    await assert.rejects(
      () => detectPublicIp({ family: 4, mode, timeoutMs: 1500 }),
      /需要填写|没有找到/,
      `${mode} should validate its inputs`,
    );
  }
});

test('explicit source options override global settings', async () => {
  const { detectPublicIp } = require('../src/ddns/ip-source');
  const result = await detectPublicIp({
    family: 4,
    mode: 'command',
    command: 'echo 198.51.100.77',
    sources: ['http://127.0.0.1:1/unused'],
    timeoutMs: 5000,
  });
  assert.equal(result.ip, '198.51.100.77');
});

test('adding a domain syncs to the provider immediately', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const http = require('node:http');
  const { DdnsManager } = require('../src/ddns/manager');
  const { SettingsStore } = require('../src/settings');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-immediate-'));
  const settings = await new SettingsStore(dir).init();
  let writes = 0;
  const server = http.createServer((req, res) => { writes += 1; res.end('good'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));

  const manager = new DdnsManager({ dataDir: dir, logger: { info() {}, warn() {}, error() {} }, settings });
  await manager.init();
  try {
    const profile = await manager.create({
      name: 'p', provider: 'callback',
      credentials: { url: `http://127.0.0.1:${server.address().port}/u?domain={domain}&ip={ip}` },
      successKeyword: 'good',
      ipv4: { mode: 'command', command: 'echo 203.0.113.1' },
      records: [],
    });
    await new Promise((r) => setTimeout(r, 800));
    const before = writes;

    // 新增域名后应自动同步，而不是等 300 秒轮询
    await manager.addRecord(profile.id, { domain: 'new.example.test', zone: 'example.test' });
    await new Promise((r) => setTimeout(r, 1500));
    assert.ok(writes > before, 'adding a domain triggers an immediate provider write');
  } finally {
    manager.stop();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
