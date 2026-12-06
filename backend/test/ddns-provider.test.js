const test = require('node:test');
const assert = require('node:assert/strict');
const dynv6 = require('../src/ddns/providers/dynv6');

test('updating an existing record sends the new address in the PATCH body', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET', body: options.body });
    if (String(url).endsWith('/zones')) {
      return new Response(JSON.stringify([{ id: 7, name: 'example.test' }]), {
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if ((options.method || 'GET') === 'GET') {
      return new Response(JSON.stringify([{ id: 9, name: 'home.example.test', type: 'A', data: '203.0.113.1' }]), {
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    const result = await dynv6.sync(
      { domain: 'home.example.test', zone: 'example.test', credentials: { token: 't' }, ttl: 60 },
      [{ type: 'A', ip: '203.0.113.2' }],
    );
    assert.equal(result[0].action, 'updated');
    const patch = calls.find((call) => call.method === 'PATCH');
    assert.ok(patch, 'a PATCH request must be sent');
    assert.match(patch.url, /\/zones\/7\/records\/9$/);
    const body = JSON.parse(patch.body);
    assert.equal(body.data, '203.0.113.2');
    assert.equal(body.name, 'home.example.test');
    assert.equal(body.type, 'A');
  } finally {
    global.fetch = originalFetch;
  }
});
