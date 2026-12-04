const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { normalizeRecord, isValidDomain, guessZone } = require('../src/ddns/manager');
const { normalizeIp, isPublicIPv4, isPublicIPv6 } = require('../src/ddns/ip-source');
const { parseCertificateDetails, statusFor } = require('../src/certificates/manager');

test('isValidDomain accepts wildcards and rejects malformed input', () => {
  assert.equal(isValidDomain('home.example.com'), true);
  assert.equal(isValidDomain('*.example.com'), true);
  assert.equal(isValidDomain('example.com.'), false);
  assert.equal(isValidDomain('-bad.example.com'), false);
  assert.equal(isValidDomain('localhost'), false);
  assert.equal(isValidDomain(''), false);
});

test('guessZone keeps the registrable part', () => {
  assert.equal(guessZone('home.example.com'), 'example.com');
  assert.equal(guessZone('*.example.com'), 'example.com');
  assert.equal(guessZone('example.com'), 'example.com');
});

test('normalizeRecord defaults provider and result fields', () => {
  const record = normalizeRecord({ domain: 'home.example.com', provider: 'unknown-provider' });
  assert.equal(record.provider, 'cloudflare');
  assert.equal(record.recordType, 'A');
  assert.equal(record.enabled, true);
  assert.equal(record.ttl, 600);
  assert.deepEqual(record.history, []);
});

test('normalizeIp handles brackets and plain addresses', () => {
  assert.equal(normalizeIp('1.2.3.4'), '1.2.3.4');
  assert.equal(normalizeIp('[2001:db8::1]'), '2001:db8::1');
  assert.equal(normalizeIp('  "5.6.7.8"\n'), '5.6.7.8');
  assert.equal(normalizeIp('not-an-ip'), null);
});

test('public address helpers reject private ranges', () => {
  assert.equal(isPublicIPv4('8.8.8.8'), true);
  assert.equal(isPublicIPv4('192.168.1.1'), false);
  assert.equal(isPublicIPv4('100.64.0.1'), false);
  assert.equal(isPublicIPv4('198.18.0.1'), false);
  assert.equal(isPublicIPv6('2001:db8::1'), true);
  assert.equal(isPublicIPv6('fd00::1'), false);
  assert.equal(isPublicIPv6('fe80::1'), false);
});

test('certificate status follows the configured renewal window', () => {
  const now = Date.now();
  assert.equal(statusFor(0, 30), 'missing');
  assert.equal(statusFor(now + 1000 * 3600 * 24 * 60, 30), 'valid');
  assert.equal(statusFor(now + 1000 * 3600 * 24 * 10, 30), 'expiring');
  assert.equal(statusFor(now - 1000, 30), 'expired');
});

test('parseCertificateDetails reads issuer, validity and SANs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-cert-'));
  const keyFile = path.join(dir, 'key.pem');
  const certFile = path.join(dir, 'cert.pem');
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30',
      '-subj', '/CN=example.com',
      '-addext', 'subjectAltName=DNS:example.com,DNS:*.example.com',
      '-keyout', keyFile, '-out', certFile,
    ], { stdio: 'ignore' });
    const details = parseCertificateDetails(fs.readFileSync(certFile, 'utf8'));
    assert.ok(details);
    assert.deepEqual(details.domains.sort(), ['*.example.com', 'example.com']);
    assert.ok(details.notAfter > Date.now());
    assert.ok(details.notBefore <= Date.now());
    assert.match(details.serial, /^[0-9A-F]+$/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
