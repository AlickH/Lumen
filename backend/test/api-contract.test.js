const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LumenService } = require('../src/service');
const { createApp } = require('../src/app');

function stubLogger() {
  return {
    info() {},
    warn() {},
    error() {},
    debug() {},
    list() { return []; },
    latestId() { return 0; },
    clear() {},
  };
}

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-api-'));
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
  const logger = stubLogger();
  const service = new LumenService({ env, logger });
  await service.init();
  // 关掉后台同步，避免创建配置后触发真实的 DNS 请求。
  await service.updateSettings({ ddnsEnabled: false, webEnabled: false, frpEnabled: false });
  const app = createApp({ env, service, logger });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  const call = async (method, route, body) => {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(method === 'GET' ? {} : { 'X-Lumen-Request': '1' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };

  return {
    call,
    service,
    cleanup: async () => {
      await new Promise((resolve) => server.close(resolve));
      await service.shutdown();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('a credential can be created empty and filled in afterwards', async () => {
  const s = await setup();
  try {
    const created = await s.call('POST', '/api/credentials', { name: 'cf', provider: 'cloudflare', values: {} });
    assert.equal(created.status, 201);
    assert.equal(created.body.credential.values.token, undefined);

    const filled = await s.call('PATCH', `/api/credentials/${created.body.credential.id}`, { values: { token: 'abc' } });
    assert.equal(filled.status, 200);
    assert.equal(filled.body.credential.values.token, 'abc');
  } finally {
    await s.cleanup();
  }
});

test('saving a DDNS profile still requires the provider fields to be present', async () => {
  const s = await setup();
  try {
    const credential = await s.call('POST', '/api/credentials', { name: 'cf', provider: 'cloudflare', values: {} });
    const saved = await s.call('POST', '/api/ddns', {
      name: 'home',
      provider: 'cloudflare',
      credentialId: credential.body.credential.id,
      records: [{ domain: 'home.example.test', zone: 'example.test' }],
    });
    assert.equal(saved.status, 400);
    assert.match(saved.body.error, /缺少必填项/);
  } finally {
    await s.cleanup();
  }
});

test('DDNS profile routes answer with the profile key the UI reads', async () => {
  const s = await setup();
  try {
    const credential = await s.call('POST', '/api/credentials', { name: 'cb', provider: 'callback', values: {} });
    const created = await s.call('POST', '/api/ddns', {
      name: 'home',
      provider: 'callback',
      credentialId: credential.body.credential.id,
      records: [{ domain: 'home.example.test', zone: 'example.test' }],
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.profile.name, 'home');
    const id = created.body.profile.id;
    assert.ok(id);

    const updated = await s.call('PATCH', `/api/ddns/${id}`, { name: 'home2' });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.profile.name, 'home2');

    const removed = await s.call('DELETE', `/api/ddns/${id}`);
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.body.profiles, []);
  } finally {
    await s.cleanup();
  }
});

test('reloading web listeners answers with proxy stats', async () => {
  const s = await setup();
  try {
    const reloaded = await s.call('POST', '/api/web/reload');
    assert.equal(reloaded.status, 200);
    assert.equal(reloaded.body.stats.listeners, 0);
  } finally {
    await s.cleanup();
  }
});

test('a certificate keeps the credential it was created with', async () => {
  const s = await setup();
  try {
    const credential = await s.call('POST', '/api/credentials', {
      name: 'cf',
      provider: 'cloudflare',
      values: { token: 'secret-token' },
    });
    const created = await s.call('POST', '/api/certificates', {
      name: 'home',
      domains: ['home.example.test'],
      challenge: 'dns-01',
      provider: 'cloudflare',
      zone: 'example.test',
      credentialId: credential.body.credential.id,
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.certificate.credentialId, credential.body.credential.id);
    assert.equal(created.body.certificate.zone, 'example.test');

    const record = s.service.certificates.get(created.body.certificate.id);
    assert.deepEqual(s.service.certificates.resolveCredentials(record), { token: 'secret-token' });
  } finally {
    await s.cleanup();
  }
});

test('issuing a certificate answers immediately instead of holding the request', async () => {
  const s = await setup();
  try {
    const credential = await s.call('POST', '/api/credentials', {
      name: 'cf',
      provider: 'cloudflare',
      values: { token: 'secret-token' },
    });
    const created = await s.call('POST', '/api/certificates', {
      name: 'home',
      domains: ['home.example.test'],
      challenge: 'dns-01',
      provider: 'cloudflare',
      credentialId: credential.body.credential.id,
    });
    const id = created.body.certificate.id;

    const started = [];
    s.service.certificates.issue = (certificateId) => {
      started.push(certificateId);
      return new Promise(() => {});
    };
    const accepted = await s.call('POST', `/api/certificates/${id}/issue`);
    assert.equal(accepted.status, 202);
    assert.deepEqual(started, [id]);

    s.service.certificates.busy.add(id);
    const conflict = await s.call('POST', `/api/certificates/${id}/issue`);
    assert.equal(conflict.status, 409);
    s.service.certificates.busy.delete(id);

    const missing = await s.call('POST', '/api/certificates/not-a-cert/issue');
    assert.equal(missing.status, 404);
  } finally {
    await s.cleanup();
  }
});

test('checking certificates runs in the background', async () => {
  const s = await setup();
  try {
    s.service.certificates.checkAll = () => new Promise(() => {});
    const accepted = await s.call('POST', '/api/certificates/check');
    assert.equal(accepted.status, 202);

    s.service.certificates.checking = true;
    const conflict = await s.call('POST', '/api/certificates/check');
    assert.equal(conflict.status, 409);
  } finally {
    await s.cleanup();
  }
});
