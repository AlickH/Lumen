const { JsonCollection } = require('../store');
const { readJson } = require('../util');
const { cleanText, cleanNumber, randomId, isPlainObject } = require('../util');
const { detectPublicIp } = require('./ip-source');
const { getProvider } = require('./providers');
const { groupLegacyRecords, isLegacyRecord } = require('./legacy');

const RECORD_TYPES = ['A', 'AAAA', 'A+AAAA'];

// 域名记录：只描述「哪个域名、什么类型、TTL 多少」。
// IP 怎么取、走哪个服务商、用什么凭据，全部由它所属的主配置决定。
function normalizeRecord(input) {
  return {
    id: cleanText(input.id, 40) || randomId('rec_'),
    domain: cleanText(input.domain, 253).toLowerCase(),
    zone: cleanText(input.zone, 253).toLowerCase(),
    recordType: RECORD_TYPES.includes(input.recordType) ? input.recordType : 'A',
    ttl: cleanNumber(input.ttl, { min: 1, max: 86400, fallback: 600 }),
    proxied: Boolean(input.proxied),
    enabled: input.enabled !== false,
    remark: cleanText(input.remark, 60),
    lastRunAt: Number(input.lastRunAt) || 0,
    lastResult: ['ok', 'error'].includes(input.lastResult) ? input.lastResult : '',
    lastMessage: cleanText(input.lastMessage, 400),
    lastIp: cleanText(input.lastIp, 60),
    lastIpV6: cleanText(input.lastIpV6, 60),
    changedAt: Number(input.changedAt) || 0,
  };
}

const IP_MODES = ['sources', 'interface', 'router', 'command'];

// 取地址方式：外部接口 / 本机网卡 / 路由器 / 本地命令。
function normalizeIpSource(input) {
  const source = isPlainObject(input) ? input : {};
  const router = isPlainObject(source.router) ? source.router : {};
  let mode = IP_MODES.includes(source.mode) ? source.mode : 'sources';
  const command = cleanText(source.command, 300);
  // 命令模式必须有命令，否则回退到多源探测；不应保留自相矛盾的配置。
  if (mode === 'command' && !command) mode = 'sources';
  const iface = cleanText(source.interface, 32);
  if (mode === 'interface' && !iface) mode = 'sources';
  return {
    mode,
    command,
    interface: iface,
    router: {
      host: cleanText(router.host, 253),
      port: cleanNumber(router.port, { min: 1, max: 65535, fallback: 22 }),
      username: cleanText(router.username, 60),
      password: cleanText(router.password, 200),
      command: cleanText(router.command, 300),
    },
  };
}

// 兼容只有一组 ip* 字段的旧数据。
function legacySource(input) {
  if (!input.ipMode && !input.ipCommand && !input.ipInterface && !input.router) return null;
  return {
    mode: input.ipMode,
    command: input.ipCommand,
    interface: input.ipInterface,
    router: input.router,
  };
}

// 主配置：一个 DNS 服务商 + 一组凭据 + 两套取地址方式，下面挂多个域名。
function normalizeProfile(input) {
  const records = Array.isArray(input.records) ? input.records.map(normalizeRecord) : [];
  return {
    id: cleanText(input.id, 40) || randomId('ddns_'),
    name: cleanText(input.name, 60),
    provider: cleanText(input.provider, 32) || 'cloudflare',
    credentialId: cleanText(input.credentialId, 40),
    // 凭据内嵌仅用于兼容早期数据，正常走 credentialId。
    credentials: isPlainObject(input.credentials) ? input.credentials : {},
    // IPv4 与 IPv6 的获取机制不同（v4 常在 NAT 后需要外部查询，v6 多为网卡上的全球地址），
    // 因此分别配置。旧数据只有一组 ip* 字段，按同一套配置回填两边。
    ipv4: normalizeIpSource(input.ipv4 || legacySource(input)),
    ipv6: normalizeIpSource(input.ipv6 || legacySource(input)),
    enabled: input.enabled !== false,
    // 主配置级的同步结果，用于列表一眼看到状态。
    lastRunAt: Number(input.lastRunAt) || 0,
    lastResult: ['ok', 'error'].includes(input.lastResult) ? input.lastResult : '',
    lastMessage: cleanText(input.lastMessage, 400),
    lastIp: cleanText(input.lastIp, 60),
    lastIpV6: cleanText(input.lastIpV6, 60),
    lastAppliedIp: cleanText(input.lastAppliedIp, 60),
    lastAppliedAt: Number(input.lastAppliedAt) || 0,
    pendingIp: cleanText(input.pendingIp, 60),
    pendingCount: Number(input.pendingCount) || 0,
    createdAt: Number(input.createdAt) || Date.now(),
    records,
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
  constructor({ dataDir, logger, settings, credentials }) {
    this.logger = logger;
    this.settings = settings;
    this.credentials = credentials;
    this.store = new JsonCollection({ file: `${dataDir}/ddns.json`, normalize: normalizeProfile });
    this.running = false;
    this.timer = null;
    this.profileQueue = new Map();
  }

  async init() {
    // 旧格式是「一个域名一条任务」，必须在 normalize 之前读原始文件合并，
    // 否则 domain 等字段会被新 schema 丢弃。
    await this.migrateLegacy();
    await this.store.init();
    return this;
  }

  async migrateLegacy() {
    const raw = await readJson(this.store.file, null);
    if (!Array.isArray(raw) || !raw.some(isLegacyRecord)) return;
    const groups = groupLegacyRecords(raw);
    const fresh = groups.map((group) => normalizeProfile({ ...group, id: '' }));
    this.store.items = fresh;
    await this.store.save();
    this.logger.info('ddns', `已把 ${raw.length} 条旧任务合并为 ${fresh.length} 个主配置`);
  }

  resolveCredentials(profile) {
    if (profile.credentialId && this.credentials) {
      const found = this.credentials.get(profile.credentialId);
      if (found) return found.values;
    }
    return profile.credentials || {};
  }

  // 对外输出：域名记录上不再暴露任何凭据字段。
  decorate(profile) {
    const provider = getProvider(profile.provider);
    return {
      ...profile,
      credentials: undefined,
      providerLabel: provider?.label || profile.provider,
      minTtl: provider?.minTtl ?? 60,
    };
  }

  list() {
    return this.store.list().map((item) => this.decorate(item));
  }

  get(id) {
    return this.store.get(id);
  }

  validateProfile(input, { requireSecrets }) {
    const profile = normalizeProfile(input);
    const provider = getProvider(profile.provider);
    if (!provider) throw Object.assign(new Error(`不支持的 DNS 服务商：${profile.provider}`), { status: 400 });
    if (!profile.name) profile.name = `${provider.label}`;
    if (requireSecrets) {
      const credential = profile.credentialId && this.credentials
        ? this.credentials.get(profile.credentialId)
        : null;
      if (profile.credentialId && !credential) {
        throw Object.assign(new Error('所选凭据不存在'), { status: 400 });
      }
      const values = credential ? credential.values : profile.credentials;
      for (const field of provider.credentialFields) {
        if (field.required && !values[field.key]) {
          throw Object.assign(
            new Error(`${provider.label} 缺少必填项：${field.label}，请先在「DNS 凭据」中填写`),
            { status: 400 },
          );
        }
      }
    }
    const seen = new Set();
    for (const record of profile.records) {
      this.validateRecord(record, profile);
      if (seen.has(record.domain)) {
        throw Object.assign(new Error(`同一个配置下域名重复：${record.domain}`), { status: 409 });
      }
      seen.add(record.domain);
    }
    return profile;
  }

  validateRecord(record, profile) {
    if (!isValidDomain(record.domain)) {
      throw Object.assign(new Error(`域名格式不正确：${record.domain}`), { status: 400 });
    }
    const zone = record.zone || profile.records[0]?.zone || guessZone(record.domain);
    record.zone = zone;
    const inZone = record.domain === zone || record.domain.endsWith(`.${zone}`);
    if (!isValidDomain(zone) || !inZone) {
      throw Object.assign(
        new Error(`${record.domain} 不属于主域名 ${zone}，请检查「主域名」是否填写正确`),
        { status: 400 },
      );
    }
  }

  async create(payload) {
    const profile = this.validateProfile({ ...payload, id: '', records: payload.records || [] }, { requireSecrets: true });
    const created = await this.store.add(profile);
    this.scheduleNext();
    this.syncSoon(created.id);
    return this.decorate(created);
  }

  async update(id, payload) {
    const current = this.store.get(id);
    if (!current) return null;
    const merged = this.validateProfile(
      { ...current, ...payload, credentials: { ...current.credentials }, id },
      { requireSecrets: false },
    );
    const updated = await this.store.update(id, merged);
    this.scheduleNext();
    this.syncSoon(id);
    return updated ? this.decorate(updated) : null;
  }

  async remove(id) {
    const removed = await this.store.remove(id);
    if (removed) this.scheduleNext();
    return removed;
  }

  // ---- 域名记录 ----
  async addRecord(profileId, payload) {
    const profile = this.store.get(profileId);
    if (!profile) throw Object.assign(new Error('动态域名配置不存在'), { status: 404 });
    const record = normalizeRecord(payload);
    this.validateRecord(record, profile);
    if (profile.records.some((item) => item.domain === record.domain)) {
      throw Object.assign(new Error(`域名重复：${record.domain}`), { status: 409, code: 'conflict' });
    }
    const updated = await this.store.update(profileId, { records: [...profile.records, record] });
    this.syncSoon(profileId);
    return this.decorate(updated);
  }

  async updateRecord(profileId, recordId, payload) {
    const profile = this.store.get(profileId);
    if (!profile) throw Object.assign(new Error('动态域名配置不存在'), { status: 404 });
    const index = profile.records.findIndex((item) => item.id === recordId);
    if (index === -1) throw Object.assign(new Error('域名记录不存在'), { status: 404 });
    const merged = normalizeRecord({ ...profile.records[index], ...payload, id: recordId });
    this.validateRecord(merged, profile);
    if (profile.records.some((item, i) => i !== index && item.domain === merged.domain)) {
      throw Object.assign(new Error(`域名重复：${merged.domain}`), { status: 409, code: 'conflict' });
    }
    const records = [...profile.records];
    records[index] = merged;
    const updated = await this.store.update(profileId, { records });
    this.syncSoon(profileId);
    return this.decorate(updated);
  }

  async removeRecord(profileId, recordId) {
    const profile = this.store.get(profileId);
    if (!profile) throw Object.assign(new Error('动态域名配置不存在'), { status: 404 });
    const records = profile.records.filter((item) => item.id !== recordId);
    if (records.length === profile.records.length) {
      throw Object.assign(new Error('域名记录不存在'), { status: 404 });
    }
    const updated = await this.store.update(profileId, { records });
    this.scheduleNext();
    return this.decorate(updated);
  }

  // 域名或配置变动后立即同步到服务商，不必等下一个轮询周期。
  // 用短延迟合并连续改动，避免连续保存时重复请求。
  syncSoon(profileId) {
    if (!this.settings.get().ddnsEnabled) return;
    clearTimeout(this.immediateTimer);
    this.immediateTimer = setTimeout(() => {
      this.immediateTimer = null;
      // 配置在防抖窗口内被删掉时静默跳过，不必记一条「不存在」的错误。
      if (profileId && !this.store.get(profileId)) return;
      const task = profileId ? this.runProfile(profileId) : this.runAll();
      Promise.resolve(task).catch((error) => {
        this.logger.error('ddns', `立即同步失败：${error.message}`);
      });
    }, 400);
    this.immediateTimer.unref?.();
  }

  scheduleNext() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.settings.get().ddnsEnabled) return;
    if (!this.store.list().some((profile) => profile.enabled && profile.records.some((r) => r.enabled))) return;
    const intervalMs = Math.max(30, Number(this.settings.get().ddnsIntervalSeconds) || 300) * 1000;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.runAll().finally(() => this.scheduleNext());
    }, intervalMs);
    this.timer.unref?.();
  }

  async runAll() {
    if (this.running) return { skipped: true, message: '上一次同步尚未完成' };
    if (!this.settings.get().ddnsEnabled) return { skipped: true, message: '动态域名服务未启用' };
    const profiles = this.store.list().filter((profile) => profile.enabled && profile.records.some((r) => r.enabled));
    if (!profiles.length) return { skipped: true, message: '没有启用的动态域名配置' };

    this.running = true;
    const results = [];
    try {
      for (const profile of profiles) results.push(await this.runProfile(profile.id));
    } finally {
      this.running = false;
    }
    return { skipped: false, results };
  }

  async runOne(profileId) {
    return this.runProfile(profileId);
  }

  // 同一个配置的同步串行执行：手动同步和定时同步可能同时触发，
  // 并发写 DNS 会让「变更确认」计数和记录状态互相覆盖。
  async runProfile(profileId) {
    const previous = this.profileQueue.get(profileId) || Promise.resolve();
    const run = previous.catch(() => {}).then(() => this.syncProfile(profileId));
    this.profileQueue.set(profileId, run);
    try {
      return await run;
    } finally {
      if (this.profileQueue.get(profileId) === run) this.profileQueue.delete(profileId);
    }
  }

  // 一个主配置只取一次 IP，然后把它应用到该配置下的所有域名。
  async syncProfile(profileId) {
    const profile = this.store.get(profileId);
    if (!profile) throw Object.assign(new Error('动态域名配置不存在'), { status: 404 });
    const settings = this.settings.get();
    const startedAt = Date.now();
    const enabledRecords = profile.records.filter((record) => record.enabled);
    if (!enabledRecords.length) {
      return { skipped: true, message: '该配置下没有启用的域名' };
    }

    const families = new Set();
    for (const record of enabledRecords) {
      if (record.recordType === 'AAAA') families.add(6);
      else if (record.recordType === 'A+AAAA') { families.add(4); families.add(6); }
      else families.add(4);
    }

    const changes = [];
    const warnings = [];
    for (const family of [...families].sort()) {
      try {
        const source = family === 6 ? profile.ipv6 : profile.ipv4;
        const detected = await detectPublicIp({
          family,
          mode: source.mode,
          sources: family === 6 ? settings.ipSourcesV6 : settings.ipSourcesV4,
          interfaceName: source.interface,
          command: source.command,
          router: source.router,
          override: family === 6 ? '' : settings.publicIpOverride,
        });
        changes.push({ type: family === 6 ? 'AAAA' : 'A', ip: detected.ip, source: detected.source });
      } catch (error) {
        warnings.push(error.message);
      }
    }
    if (!changes.length) {
      return this.recordProfileFailure(profile, new Error(warnings.join('；') || '没有获取到公网地址'), startedAt);
    }

    const primary = changes.find((item) => item.type === 'A') || changes[0];
    const keep = async (note) => {
      const updated = await this.store.update(profileId, {
        lastRunAt: startedAt,
        lastResult: warnings.length ? 'error' : 'ok',
        lastMessage: note,
      });
      return { record: this.decorate(updated), skipped: true };
    };

    // 取到的地址和上一轮相同，也仍然要逐条核对 DNS 的真实值：
    // 记录可能被外部改动，只看「自己上次写了什么」会把错误状态一直保留下去。
    // 每个 provider 的 sync() 会先读当前值再决定是否写入，代价可接受。
    const backToApplied = Boolean(profile.lastAppliedIp && primary && primary.ip === profile.lastAppliedIp);
    if (backToApplied && profile.pendingIp) {
      // 抖动后回到正在使用的地址，清掉待确认状态，后续按「未变化」处理。
      profile.pendingIp = '';
      profile.pendingCount = 0;
      await this.store.update(profileId, { pendingIp: '', pendingCount: 0 });
    }

    // 地址变了：连续 N 轮确认一致才切换。
    const rounds = Math.max(1, Number(settings.ddnsConfirmRounds) || 2);
    if (profile.lastAppliedIp && primary && !backToApplied) {
      const samePending = profile.pendingIp === primary.ip;
      const count = samePending ? profile.pendingCount + 1 : 1;
      if (count < rounds) {
        await this.store.update(profileId, { pendingIp: primary.ip, pendingCount: count });
        return keep(`${primary.type}=${primary.ip} 与当前解析不同（${profile.lastAppliedIp}），第 ${count}/${rounds} 次确认`);
      }
    }

    const provider = getProvider(profile.provider);
    const credentials = this.resolveCredentials(profile);
    const records = profile.records.map((record) => ({ ...record }));
    const results = [];

    for (const record of records) {
      if (!record.enabled) continue;
      const relevant = changes.filter((change) =>
        record.recordType === 'A+AAAA' ? true : record.recordType === change.type,
      );
      if (!relevant.length) {
        record.lastResult = 'error';
        record.lastMessage = warnings.join('；') || '没有可用的地址';
        continue;
      }
      try {
        const synced = await provider.sync(
          {
            domain: record.domain,
            zone: record.zone,
            provider: profile.provider,
            credentials,
            ttl: record.ttl,
            proxied: record.proxied,
          },
          relevant,
        );
        const applied = synced
          .map((item) => `${item.type}=${relevant.find((c) => c.type === item.type)?.ip || ''} (${item.action})`)
          .join('，');
        record.lastResult = 'ok';
        record.lastMessage = applied;
        record.lastRunAt = startedAt;
        record.lastIp = relevant.find((item) => item.type === 'A')?.ip || record.lastIp;
        record.lastIpV6 = relevant.find((item) => item.type === 'AAAA')?.ip || record.lastIpV6;
        if (synced.some((item) => item.changed)) record.changedAt = startedAt;
        results.push({ domain: record.domain, ...synced[0], ok: true });
      } catch (error) {
        record.lastResult = 'error';
        record.lastMessage = error.message;
        record.lastRunAt = startedAt;
        results.push({ domain: record.domain, ok: false, error: error.message });
      }
    }

    const enabledCount = records.filter((r) => r.enabled).length;
    const failed = records.filter((record) => record.enabled && record.lastResult === 'error');
    // 按错误内容归类，避免 20 条相同错误刷屏，同时保证每种原因都可见。
    const grouped = new Map();
    for (const record of failed) {
      const reason = record.lastMessage || '未知错误';
      if (!grouped.has(reason)) grouped.set(reason, []);
      grouped.get(reason).push(record.domain);
    }
    let summary;
    if (!failed.length) {
      summary = `${changes.map((c) => `${c.type}=${c.ip}`).join('，')} 已同步到 ${enabledCount} 个域名`;
    } else {
      const detail = [...grouped.entries()]
        .map(([reason, domains]) => `${domains.length} 个（${domains.slice(0, 3).join('、')}${domains.length > 3 ? ' 等' : ''}）：${reason}`)
        .join('；');
      summary = `${failed.length}/${enabledCount} 个域名同步失败 —— ${detail}`;
    }

    const updated = await this.store.update(profileId, {
      records: this.mergeRecords(profileId, records),
      lastRunAt: startedAt,
      lastResult: failed.length ? 'error' : 'ok',
      lastMessage: summary,
      lastIp: changes.find((item) => item.type === 'A')?.ip || profile.lastIp,
      lastIpV6: changes.find((item) => item.type === 'AAAA')?.ip || profile.lastIpV6,
      lastAppliedIp: primary?.ip || profile.lastAppliedIp,
      lastAppliedAt: startedAt,
      pendingIp: '',
      pendingCount: 0,
    });
    this.logger.info('ddns', `${profile.name}：${summary}`);
    return { record: this.decorate(updated), results };
  }

  // 同步期间用户可能增删了域名，写回时按 id 合并，避免整份快照覆盖新数据。
  mergeRecords(profileId, synced) {
    const current = this.store.get(profileId);
    if (!current) return synced;
    const byId = new Map(synced.map((record) => [record.id, record]));
    return current.records.map((record) => byId.get(record.id) || record);
  }

  async recordProfileFailure(profile, error, startedAt) {
    const message = error?.message || String(error);
    const records = profile.records.map((record) => ({
      ...record,
      lastRunAt: startedAt,
      lastResult: 'error',
      lastMessage: message,
    }));
    const updated = await this.store.update(profile.id, {
      lastRunAt: startedAt,
      lastResult: 'error',
      lastMessage: message,
      records: this.mergeRecords(profile.id, records),
    });
    this.logger.error('ddns', `${profile.name} 同步失败：${message}`);
    return { record: updated ? this.decorate(updated) : this.decorate(profile), error: message };
  }

  stop() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.immediateTimer) {
      clearTimeout(this.immediateTimer);
      this.immediateTimer = null;
    }
  }
}

module.exports = { DdnsManager, normalizeProfile, normalizeRecord, isValidDomain, guessZone };
