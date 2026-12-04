const { JsonCollection } = require('../store');
const { cleanText, cleanNumber, randomId, isPlainObject } = require('../util');
const { detectPublicIp } = require('./ip-source');
const { getProvider } = require('./providers');

const RECORD_TYPES = ['A', 'AAAA', 'A+AAAA'];

function normalizeRecord(input) {
  const provider = getProvider(cleanText(input.provider, 32)) || getProvider('cloudflare');
  return {
    id: cleanText(input.id, 40) || randomId('ddns_'),
    name: cleanText(input.name, 60) || cleanText(input.domain, 120),
    enabled: input.enabled !== false,
    provider: provider.id,
    zone: cleanText(input.zone, 120),
    domain: cleanText(input.domain, 120),
    recordType: RECORD_TYPES.includes(input.recordType) ? input.recordType : 'A',
    ttl: cleanNumber(input.ttl, { min: 1, max: 86400, fallback: 600 }),
    proxied: Boolean(input.proxied),
    ipInterface: cleanText(input.ipInterface, 32),
    credentials: isPlainObject(input.credentials) ? input.credentials : {},
    successKeyword: cleanText(input.successKeyword, 60),
    lastRunAt: Number(input.lastRunAt) || 0,
    lastResult: ['ok', 'error'].includes(input.lastResult) ? input.lastResult : '',
    lastMessage: cleanText(input.lastMessage, 400),
    lastIp: cleanText(input.lastIp, 60),
    lastIpV6: cleanText(input.lastIpV6, 60),
    changedAt: Number(input.changedAt) || 0,
    history: Array.isArray(input.history) ? input.history.slice(-20) : [],
  };
}

function isValidDomain(value) {
  const text = String(value || '').trim();
  if (text.length < 3 || text.length > 253) return false;
  if (!/^(\*\.)?[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)+$/.test(text)) return false;
  return !text.endsWith('.');
}

function guessZone(domain) {
  const parts = String(domain || '').replace(/^\*\./, '').split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  return parts.slice(-2).join('.');
}

class DdnsManager {
  constructor({ dataDir, logger, settings }) {
    this.logger = logger;
    this.settings = settings;
    this.store = new JsonCollection({ file: `${dataDir}/ddns.json`, normalize: normalizeRecord });
    this.running = false;
    this.timer = null;
  }

  async init() {
    await this.store.init();
    return this;
  }

  decorate(record) {
    const provider = getProvider(record.provider);
    return { ...record, providerLabel: provider?.label || record.provider };
  }

  list() {
    return this.store.list().map((record) => this.decorate(record));
  }

  get(id) {
    return this.store.get(id);
  }

  async create(payload) {
    const created = await this.store.add(this.validate({ ...payload, id: '' }, { requireSecrets: true }));
    this.scheduleNext();
    return this.decorate(created);
  }

  async update(id, payload) {
    const current = this.store.get(id);
    if (!current) return null;
    const merged = {
      ...current,
      ...payload,
      credentials: { ...current.credentials, ...(payload.credentials || {}) },
    };
    const updated = await this.store.update(id, this.validate(merged, { requireSecrets: false }));
    this.scheduleNext();
    return updated ? this.decorate(updated) : null;
  }

  async remove(id) {
    const removed = await this.store.remove(id);
    if (removed) this.scheduleNext();
    return removed;
  }

  validate(input, { requireSecrets }) {
    const record = normalizeRecord(input);
    if (!isValidDomain(record.domain)) {
      throw Object.assign(new Error('域名格式不正确'), { status: 400 });
    }
    if (!record.zone) record.zone = guessZone(record.domain);
    if (!isValidDomain(record.zone) || !record.domain.endsWith(record.zone)) {
      throw Object.assign(new Error('主域名必须是被解析域名的上级域名'), { status: 400 });
    }
    if (record.domain.length === record.zone.length && record.domain !== record.zone) {
      throw Object.assign(new Error('主域名必须是完整域名的上级域名'), { status: 400 });
    }
    const provider = getProvider(record.provider);
    if (!provider) {
      throw Object.assign(new Error(`不支持的 DNS 服务商：${record.provider}`), { status: 400 });
    }
    if (requireSecrets) {
      for (const field of provider.credentialFields) {
        if (field.required && !record.credentials[field.key]) {
          throw Object.assign(new Error(`${provider.label} 缺少必填项：${field.label}`), { status: 400 });
        }
      }
    }
    return record;
  }

  scheduleNext() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.settings.get().ddnsEnabled) return;
    if (!this.store.list().some((record) => record.enabled)) return;
    const intervalMs = Math.max(30, Number(this.settings.get().ddnsIntervalSeconds) || 300) * 1000;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.runAll('scheduled').finally(() => this.scheduleNext());
    }, intervalMs);
    this.timer.unref?.();
  }

  async runAll() {
    if (this.running) return { skipped: true, message: '上一次同步尚未完成' };
    if (!this.settings.get().ddnsEnabled) return { skipped: true, message: '动态域名服务未启用' };
    const records = this.store.list().filter((record) => record.enabled);
    if (!records.length) return { skipped: true, message: '没有启用的动态域名任务' };

    this.running = true;
    const results = [];
    try {
      for (const record of records) results.push(await this.runOne(record.id));
    } finally {
      this.running = false;
    }
    return { skipped: false, results };
  }

  async runOne(id) {
    const record = this.store.get(id);
    if (!record) {
      throw Object.assign(new Error('动态域名任务不存在'), { status: 404 });
    }
    const settings = this.settings.get();
    const startedAt = Date.now();

    const families = [];
    if (record.recordType === 'A' || record.recordType === 'A+AAAA') families.push(4);
    if (record.recordType === 'AAAA' || record.recordType === 'A+AAAA') families.push(6);

    const changes = [];
    const warnings = [];
    for (const family of families) {
      try {
        const detected = await detectPublicIp({
          family,
          sources: family === 6 ? settings.ipSourcesV6 : settings.ipSourcesV4,
          interfaceName: record.ipInterface,
          override: family === 6 ? '' : settings.publicIpOverride,
        });
        changes.push({ type: family === 6 ? 'AAAA' : 'A', ip: detected.ip, source: detected.source });
      } catch (error) {
        warnings.push(error.message);
      }
    }
    if (!changes.length) {
      return this.recordFailure(record, new Error(warnings.join('；') || '没有获取到公网地址'), startedAt);
    }

    const provider = getProvider(record.provider);
    let results;
    try {
      results = await provider.sync(record, changes);
    } catch (error) {
      return this.recordFailure(record, error, startedAt);
    }

    const applied = results
      .map((item) => `${item.type}=${changes.find((change) => change.type === item.type)?.ip || ''} (${item.action})`)
      .join('，');
    const summary = warnings.length ? `${applied}；${warnings.join('；')}` : applied;
    const patch = {
      lastRunAt: startedAt,
      lastResult: 'ok',
      lastMessage: summary,
      lastIp: changes.find((item) => item.type === 'A')?.ip || record.lastIp,
      lastIpV6: changes.find((item) => item.type === 'AAAA')?.ip || record.lastIpV6,
      changedAt: results.some((item) => item.changed) ? startedAt : record.changedAt,
      history: [...(record.history || []), { at: startedAt, ok: true, message: summary }].slice(-20),
    };
    const updated = await this.store.update(record.id, patch);
    this.logger.info('ddns', `${record.domain} 同步成功：${summary}`);
    return { record: this.decorate(updated), results };
  }

  async recordFailure(record, error, startedAt) {
    const message = error?.message || String(error);
    const updated = await this.store.update(record.id, {
      lastRunAt: startedAt,
      lastResult: 'error',
      lastMessage: message,
      history: [...(record.history || []), { at: startedAt, ok: false, message }].slice(-20),
    });
    this.logger.error('ddns', `${record.domain} 同步失败：${message}`);
    return { record: updated ? this.decorate(updated) : this.decorate(record), error: message };
  }

  stop() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

module.exports = { DdnsManager, normalizeRecord, isValidDomain, guessZone };
