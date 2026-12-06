const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const tls = require('node:tls');
const { JsonCollection } = require('../store');
const { cleanText, cleanMultiline, randomId, writeFileAtomic, ensureDir } = require('../util');
const { AppError } = require('../errors');
const { issueCertificate, createAccountKey, resolveDirectory } = require('./acme');
const { HttpChallengeServer } = require('./http-challenge');

// 证书只有一种形态：由 ACME 自动签发、到期前自动续签。
// 迁移进来的旧证书会保留现有证书材料，但它同样走 ACME 续签。
const SOURCE_TYPES = ['acme'];
const CHALLENGE_TYPES = ['dns-01', 'http-01'];

function normalizeCertificate(input) {
  return {
    id: cleanText(input.id, 40) || randomId('cert_'),
    name: cleanText(input.name, 60),
    domains: Array.isArray(input.domains)
      ? input.domains.map((item) => cleanText(item, 253).toLowerCase()).filter(Boolean)
      : [],
    source: 'acme',
    challenge: CHALLENGE_TYPES.includes(input.challenge) ? input.challenge : 'dns-01',
    provider: cleanText(input.provider, 32),
    zone: cleanText(input.zone, 253).toLowerCase(),
    credentialId: cleanText(input.credentialId, 40),
    credentials: input.credentials && typeof input.credentials === 'object' ? input.credentials : {},
    httpPort: Number(input.httpPort) || 80,
    keyType: input.keyType === 'rsa-2048' ? 'rsa-2048' : 'ec-256',
    importPath: '',
    keyPath: '',
    enabled: input.enabled !== false,
    status: ['missing', 'valid', 'expiring', 'expired', 'error', 'pending'].includes(input.status)
      ? input.status
      : 'missing',
    notBefore: Number(input.notBefore) || 0,
    notAfter: Number(input.notAfter) || 0,
    issuer: cleanText(input.issuer, 160),
    serial: cleanText(input.serial, 80),
    lastIssuedAt: Number(input.lastIssuedAt) || 0,
    storedAt: Number(input.storedAt) || 0,
    lastCheckedAt: Number(input.lastCheckedAt) || 0,
    lastError: cleanText(input.lastError, 600),
    autoRenew: input.autoRenew !== false,
    certificatePem: cleanMultiline(input.certificatePem || '', 60000),
    keyPem: cleanMultiline(input.keyPem || '', 60000),
  };
}

function parseCertificateDetails(pem) {
  try {
    const certificate = new crypto.X509Certificate(pem);
    return {
      notBefore: new Date(certificate.validFrom).getTime(),
      notAfter: new Date(certificate.validTo).getTime(),
      issuer: certificate.issuer.replace(/\n/g, ', '),
      serial: certificate.serialNumber,
      domains: (certificate.subjectAltName || '')
        .split(',')
        .map((item) => item.trim().replace(/^DNS:/, ''))
        .filter(Boolean),
    };
  } catch {
    return null;
  }
}

function statusFor(notAfter, renewDays) {
  if (!notAfter) return 'missing';
  const remainingDays = (notAfter - Date.now()) / 86400000;
  if (remainingDays <= 0) return 'expired';
  if (remainingDays <= renewDays) return 'expiring';
  return 'valid';
}

class CertificateManager {
  constructor({ dataDir, logger, settings, credentials, onChanged, dnsResolver, findUsers }) {
    this.dataDir = dataDir;
    this.logger = logger;
    this.settings = settings;
    this.credentials = credentials;
    this.onChanged = onChanged;
    this.dnsResolver = dnsResolver;
    this.findUsers = findUsers;
    this.store = new JsonCollection({ file: `${dataDir}/certificates.json`, normalize: normalizeCertificate });
    this.certDir = path.join(dataDir, 'certificates');
    this.timer = null;
    this.busy = new Set();
    this.checking = false;
    this.httpServer = new HttpChallengeServer({ logger });
  }

  async init() {
    await ensureDir(this.certDir);
    await this.store.init();
    await this.backfillStoredFiles();
    return this;
  }

  async backfillStoredFiles() {
    const entries = await fs.readdir(this.certDir).catch(() => []);
    const stored = new Set(entries.map((name) => name.replace(/\.(crt|key)$/, '')));
    for (const record of this.store.list()) {
      if (record.storedAt) continue;
      if (!stored.has(record.id)) continue;
      await this.store.update(record.id, { storedAt: Date.now() });
    }
  }

  list() {
    return this.store.list().map((record) => this.summarize(record));
  }

  summarize(record) {
    const renewDays = Number(this.settings.get().sslRenewDays) || 30;
    const { keyPem, certificatePem, credentials, ...rest } = record;
    return {
      ...rest,
      hasKey: Boolean(keyPem) || record.storedAt > 0,
      hasCertificate: Boolean(certificatePem) || record.storedAt > 0,
      daysLeft: record.notAfter ? Math.max(0, Math.round((record.notAfter - Date.now()) / 86400000)) : null,
      effectiveStatus: statusFor(record.notAfter, renewDays),
    };
  }

  get(id) {
    return this.store.get(id);
  }

  getPublic(id) {
    const record = this.store.get(id);
    return record ? this.summarize(record) : null;
  }

  filesFor(record) {
    return {
      certificate: path.join(this.certDir, `${record.id}.crt`),
      key: path.join(this.certDir, `${record.id}.key`),
    };
  }

  async readPem(record) {
    if (record.certificatePem && record.keyPem) {
      return { certificatePem: record.certificatePem, keyPem: record.keyPem };
    }
    const files = this.filesFor(record);
    try {
      const [certificatePem, keyPem] = await Promise.all([
        fs.readFile(files.certificate, 'utf8'),
        fs.readFile(files.key, 'utf8'),
      ]);
      return { certificatePem, keyPem };
    } catch {
      return null;
    }
  }

  async readPemById(id) {
    const record = this.store.get(id);
    if (!record) return null;
    return this.readPem(record);
  }

  async persistPem(record, certificatePem, keyPem) {
    const files = this.filesFor(record);
    await writeFileAtomic(files.certificate, certificatePem, 0o600);
    await writeFileAtomic(files.key, keyPem, 0o600);
    const details = parseCertificateDetails(certificatePem);
    const status = statusFor(details?.notAfter, Number(this.settings.get().sslRenewDays) || 30);
    const updated = await this.store.update(record.id, {
      certificatePem: '',
      keyPem: '',
      domains: record.domains.length ? record.domains : details?.domains || [],
      notBefore: details?.notBefore || 0,
      notAfter: details?.notAfter || 0,
      issuer: details?.issuer || '',
      serial: details?.serial || '',
      status,
      storedAt: Date.now(),
      lastCheckedAt: Date.now(),
      lastError: '',
    });
    this.notifyChanged();
    return updated;
  }

  // ACME 账号由账号密钥标识；不落盘就会每次签发都注册新账号，撞上 CA 的注册频率限制。
  async accountKeyFor(directoryUrl) {
    const name = crypto.createHash('sha256').update(directoryUrl).digest('hex').slice(0, 16);
    const file = path.join(this.certDir, `account-${name}.key`);
    try {
      return await fs.readFile(file, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const key = String(await createAccountKey());
    await writeFileAtomic(file, key, 0o600);
    return key;
  }

  // DNS-01 走共享凭据；迁移来的旧证书可能仍把凭据内嵌在记录里。
  resolveCredentials(record) {
    if (record.credentialId && this.credentials) {
      const found = this.credentials.get(record.credentialId);
      if (found) return found.values;
    }
    return record.credentials || {};
  }

  async create(payload) {
    const record = normalizeCertificate({ ...payload, id: '' });
    if (!record.name) record.name = record.domains[0] || '未命名证书';
    if (!record.domains.length) {
      throw new AppError('请至少填写一个域名', { status: 400 });
    }
    const created = await this.store.add(record);
    // 迁移/导入时若带有证书材料，先落盘作为初始证书；之后仍由 ACME 续签。
    if (record.certificatePem && record.keyPem) {
      return this.summarize(await this.persistPem(created, record.certificatePem, record.keyPem));
    }
    return this.summarize(created);
  }

  async update(id, payload) {
    const current = this.store.get(id);
    if (!current) return null;
    const merged = {
      ...current,
      ...payload,
      credentials: { ...current.credentials, ...(payload.credentials || {}) },
    };
    if (payload.domains === undefined) merged.domains = current.domains;
    const normalized = normalizeCertificate(merged);
    if (payload.certificatePem && payload.keyPem) {
      const updated = await this.store.update(id, { ...normalized, certificatePem: '', keyPem: '' });
      const result = await this.persistPem(updated, payload.certificatePem, payload.keyPem);
      return this.summarize(result);
    }
    const updated = await this.store.update(id, { ...normalized, certificatePem: '', keyPem: '' });
    this.notifyChanged();
    return updated ? this.summarize(updated) : null;
  }

  async remove(id) {
    const record = this.store.get(id);
    if (!record) return false;
    const users = typeof this.findUsers === 'function' ? this.findUsers(id) : [];
    if (users.length) {
      throw new AppError(`证书正在被 Web 服务规则使用：${users.join('、')}，请先解除绑定`, {
        status: 409,
        code: 'conflict',
      });
    }
    const files = this.filesFor(record);
    await fs.rm(files.certificate, { force: true });
    await fs.rm(files.key, { force: true });
    const removed = await this.store.remove(id);
    this.notifyChanged();
    return removed;
  }

  async issue(id, { force = false } = {}) {
    if (this.busy.has(id)) throw new AppError('该证书正在签发中，请稍后再试', { status: 409 });
    const record = this.store.get(id);
    if (!record) throw new AppError('证书不存在', { status: 404 });
    if (!record.domains.length) throw new AppError('请先填写要签发的域名', { status: 400 });

    this.busy.add(id);
    await this.store.update(id, { status: 'pending', lastError: '' });
    try {
      const directoryUrl = resolveDirectory(this.settings.get(), record.directory);
      const { certificatePem, keyPem } = await issueCertificate({
        record: { ...record, credentials: this.resolveCredentials(record) },
        accountKey: await this.accountKeyFor(directoryUrl),
        logger: this.logger,
        settings: this.settings.get(),
        onHttpChallenge: (domain, token, keyAuthorization) => this.httpChallengeHook(domain, token, keyAuthorization, record.httpPort),
        challengePort: record.challenge === 'http-01' ? record.httpPort : undefined,
        dnsResolver: this.dnsResolver,
      });
      const updated = await this.persistPem(this.store.get(id), certificatePem, keyPem);
      await this.store.update(id, { lastIssuedAt: Date.now(), status: statusFor(updated.notAfter, Number(this.settings.get().sslRenewDays) || 30) });
      this.logger.info('cert', `${record.domains.join(', ')} 签发成功，有效期至 ${new Date(updated.notAfter).toLocaleString('zh-CN')}`);
      this.notifyChanged();
      return this.summarize(this.store.get(id));
    } catch (error) {
      await this.store.update(id, { status: 'error', lastError: error.message, lastCheckedAt: Date.now() });
      this.logger.error('cert', `${record.domains.join(', ')} 签发失败：${error.message}`);
      this.notifyChanged();
      throw error;
    } finally {
      this.busy.delete(id);
    }
  }

  storeIssueKey(id, keyPem) {
    this.issueKeys.set(id, keyPem);
  }

  async httpChallengeHook(domain, token, keyAuthorization, port) {
    await this.httpServer.start(port || 80);
    this.httpServer.setToken(domain, token, keyAuthorization);
    return () => this.httpServer.removeToken(domain, token);
  }

  schedule() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const settings = this.settings.get();
    if (!settings.sslEnabled) return;
    const hours = Math.max(1, Number(settings.sslCheckHours) || 6);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.checkAll().finally(() => this.schedule());
    }, hours * 3600 * 1000);
    this.timer.unref?.();
  }

  isBusy(id) {
    return this.busy.has(id);
  }

  isChecking() {
    return this.checking;
  }

  async checkAll() {
    if (this.checking) return { skipped: true, message: '正在检查证书' };
    const settings = this.settings.get();
    if (!settings.sslEnabled) return { skipped: true };
    this.checking = true;
    try {
      const records = this.store.list().filter((record) => record.enabled && record.domains.length > 0);
      const results = [];
      for (const record of records) {
        const renewDays = Number(settings.sslRenewDays) || 30;
        const status = statusFor(record.notAfter, renewDays);
        if (status === 'valid') {
          await this.store.update(record.id, { status, lastCheckedAt: Date.now() });
          continue;
        }
        if (!record.autoRenew && status !== 'expired') {
          await this.store.update(record.id, { status, lastCheckedAt: Date.now() });
          continue;
        }
        try {
          results.push(await this.issue(record.id, { force: true }));
        } catch (error) {
          results.push({ id: record.id, error: error.message });
        }
      }
      this.notifyChanged();
      return { results };
    } finally {
      this.checking = false;
    }
  }

  async serverCertificate(host) {
    const domain = String(host || '').toLowerCase().split(':')[0];
    const records = this.store.list().filter((record) => record.enabled && record.status !== 'missing');
    const matches = [];
    for (const record of records) {
      const pem = await this.readPem(record);
      if (!pem) continue;
      const recorded = record.domains.length ? record.domains : parseCertificateDetails(pem.certificatePem)?.domains || [];
      if (recorded.some((item) => domainMatches(item, domain))) {
        matches.push({ record, pem, notAfter: record.notAfter });
      }
    }
    if (!matches.length) return null;
    matches.sort((a, b) => b.notAfter - a.notAfter);
    return { certificatePem: matches[0].pem.certificatePem, keyPem: matches[0].pem.keyPem };
  }

  async anyCertificate() {
    const records = this.store.list().filter((record) => record.enabled && record.status !== 'missing');
    if (!records.length) return null;
    records.sort((a, b) => b.notAfter - a.notAfter);
    return this.readPem(records[0]);
  }

  async tlsContext(host) {
    const pem = (host ? await this.serverCertificate(host) : null) || (await this.anyCertificate());
    if (!pem) return null;
    try {
      return tls.createSecureContext({ cert: pem.certificatePem, key: pem.keyPem });
    } catch (error) {
      this.logger.error('cert', `加载证书失败：${error.message}`);
      return null;
    }
  }

  notifyChanged() {
    if (typeof this.onChanged === 'function') this.onChanged();
  }

  stop() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    void this.httpServer.stop();
  }
}

function domainMatches(pattern, host) {
  const value = String(pattern || '').toLowerCase().replace(/^\*\./, '');
  if (!host) return false;
  if (pattern.startsWith('*.')) return host === value || host.endsWith(`.${value}`);
  return host === value;
}

module.exports = { CertificateManager, normalizeCertificate, parseCertificateDetails, statusFor, domainMatches };
