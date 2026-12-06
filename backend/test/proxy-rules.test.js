const test = require('node:test');
const assert = require('node:assert/strict');
const { WebProxyManager, normalizeSubrule, parseBasicAuth, buildTargetUrl } = require('../src/proxy/manager');
const { domainMatches } = require('../src/certificates/manager');

test('parseBasicAuth accepts multiple users and blank passwords', () => {
  const users = parseBasicAuth('u1:p1\n# comment\n\n:empty\nsolo');
  assert.deepEqual(users, [
    { user: 'u1', password: 'p1' },
    { user: '', password: 'empty' },
    { user: 'solo', password: '' },
  ]);
});

test('buildTargetUrl rewrites the path prefix when enabled', () => {
  const rule = normalizeSubrule({ target: 'http://127.0.0.1:8080/app', pathPrefix: '/svc', rewrite: true });
  const target = buildTargetUrl(rule, { url: '/svc/inner?x=1' });
  assert.equal(target.toString(), 'http://127.0.0.1:8080/app/inner?x=1');
});

test('buildTargetUrl keeps the prefix when rewrite is disabled', () => {
  const rule = normalizeSubrule({ target: 'http://127.0.0.1:8080', pathPrefix: '/svc', rewrite: false });
  const target = buildTargetUrl(rule, { url: '/svc/inner' });
  assert.equal(target.toString(), 'http://127.0.0.1:8080/svc/inner');
});

test('normalizeSubrule defaults to a proxy rule with sane timeouts', () => {
  const rule = normalizeSubrule({ target: 'https://127.0.0.1:5667' });
  assert.equal(rule.ruleType, 'proxy');
  assert.equal(rule.pathPrefix, '/');
  assert.equal(rule.connectTimeoutMs, 15000);
  assert.equal(rule.rewrite, true);
  assert.deepEqual(rule.domains, []);
});

test('domainMatches handles exact and wildcard domains', () => {
  assert.equal(domainMatches('example.com', 'example.com'), true);
  assert.equal(domainMatches('*.example.com', 'a.example.com'), true);
  assert.equal(domainMatches('*.example.com', 'example.com'), true);
  assert.equal(domainMatches('*.example.com', 'b.a.example.com'), true);
  assert.equal(domainMatches('example.com', 'a.example.com'), false);
  assert.equal(domainMatches('example.com', ''), false);
});

test('path prefixes match whole segments only', () => {
  const matcher = Object.create(WebProxyManager.prototype);
  const entry = {
    listener: {
      subrules: [{ id: 's', name: 's', enabled: true, domains: [], pathPrefix: '/api', target: 'http://127.0.0.1:1', ruleType: 'proxy' }],
      defaultSubrule: null,
    },
  };
  const hit = (path) => matcher.matchSubrule(entry, { headers: { host: 'x' }, url: path }) !== null;

  assert.equal(hit('/apixyz/secret'), false);
  assert.equal(hit('/api'), true);
  assert.equal(hit('/api/'), true);
  assert.equal(hit('/api/users'), true);
});
