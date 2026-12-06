const { JsonCollection } = require('./store');
const { cleanText, randomId, isPlainObject } = require('./util');
const { AppError } = require('./errors');
const { getProvider } = require('./ddns/providers');

// 一组 DNS 服务商凭据可被任意多条动态域名任务和证书复用。
function normalizeCredential(input) {
  return {
    id: cleanText(input.id, 40) || randomId('cred_'),
    name: cleanText(input.name, 60),
    provider: cleanText(input.provider, 32) || 'cloudflare',
    // 复制粘贴密钥常带入首尾空白或换行，直接 trim，否则签名校验会失败。
    values: isPlainObject(input.values)
      ? Object.fromEntries(
          Object.entries(input.values).map(([key, value]) => [
            key,
            typeof value === 'string' ? value.trim() : value,
          ]),
        )
      : {},
    createdAt: Number(input.createdAt) || Date.now(),
    updatedAt: Number(input.updatedAt) || Date.now(),
  };
}

class CredentialStore {
  constructor({ dataDir }) {
    this.store = new JsonCollection({ file: `${dataDir}/credentials.json`, normalize: normalizeCredential });
  }

  async init() {
    await this.store.init();
    await this.renameLegacyLabels();
    return this;
  }

  // 早期版本会把内部迁移痕迹写进名称；同时名称若与厂商名完全相同，补上账号标识便于区分。
  async renameLegacyLabels() {
    let changed = false;
    const seen = new Map();
    for (const item of this.store.list()) {
      const provider = getProvider(item.provider);
      let name = String(item.name || '').replace(/（自动迁移）$/u, '').trim();
      const label = provider?.label || item.provider;
      const hint = item.values.accessKeyId || item.values.tokenId || item.values.token || '';
      const bare = name === label || !name;
      if (bare && hint) name = `${label} · ${String(hint).slice(0, 8)}`;
      else if (!name) name = label;
      // 同一厂商下重名时补序号
      if (seen.has(name)) {
        const count = seen.get(name) + 1;
        seen.set(name, count);
        name = `${name} (${count})`;
      } else {
        seen.set(name, 1);
      }
      if (name !== item.name) {
        item.name = name;
        changed = true;
      }
    }
    if (changed) await this.store.save();
  }

  list() {
    return this.store.list().map((item) => this.summarize(item));
  }

  // 凭据要能原样查看与修改，所以直接下发真实值，不做打码。
  // 接口本身已经限定在飞牛网关的管理员会话内。
  summarize(item) {
    const provider = getProvider(item.provider);
    return {
      id: item.id,
      name: item.name,
      provider: item.provider,
      providerLabel: provider?.label || item.provider,
      values: { ...item.values },
      hasSecrets: (provider?.credentialFields || []).some((field) => field.required && item.values[field.key]),
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  }

  get(id) {
    return this.store.get(id);
  }

  async create(payload) {
    const item = this.validate({ ...payload, id: '' });
    return this.summarize(await this.store.add(item));
  }

  async update(id, payload) {
    const current = this.store.get(id);
    if (!current) return null;
    const incoming = isPlainObject(payload.values) ? payload.values : {};
    const values = { ...current.values, ...incoming };
    const merged = this.validate({ ...current, ...payload, values, id, updatedAt: Date.now() });
    const updated = await this.store.update(id, merged);
    return updated ? this.summarize(updated) : null;
  }

  async remove(id) {
    return this.store.remove(id);
  }

  // 凭据允许先建空壳再逐项填写：界面是按字段失焦保存的，
  // 完整性由使用方校验（动态域名保存时、证书签发时），不在存储层拦截。
  validate(input) {
    const item = normalizeCredential(input);
    const provider = getProvider(item.provider);
    if (!provider) throw new AppError(`不支持的 DNS 服务商：${item.provider}`, { status: 400 });
    if (!item.name) item.name = provider.label;
    return item;
  }

  // 首次启动时把任务/证书里内嵌的凭据抽出来合并，避免同一组密钥重复 N 份。
  async migrateEmbedded(recordStore) {
    const groups = new Map();
    const keyOf = (provider, values) => `${provider}|${JSON.stringify(Object.entries(values).sort())}`;

    for (const record of recordStore.list()) {
      const values = record.credentials || {};
      if (!values || !Object.keys(values).length) continue;
      // 已经绑定凭据的不再处理
      if (record.credentialId) continue;
      const key = keyOf(record.provider, values);
      if (!groups.has(key)) groups.set(key, { provider: record.provider, values, users: [] });
      groups.get(key).users.push(record);
    }

    for (const group of groups.values()) {
      const provider = getProvider(group.provider);
      const existing = this.store.list().find(
        (item) => item.provider === group.provider
          && JSON.stringify(Object.entries(item.values).sort()) === JSON.stringify(Object.entries(group.values).sort()),
      );
      // 名称要能区分不同账号：带上 AccessKey ID 的前几位或 Token 尾号。
      const hint = group.values.accessKeyId || group.values.tokenId || group.values.token || '';
      const suffix = hint ? ` · ${String(hint).slice(0, 8)}` : '';
      const credential = existing || await this.store.add({
        name: `${provider?.label || group.provider}${suffix}`,
        provider: group.provider,
        values: group.values,
      });
      for (const record of group.users) {
        await recordStore.update(record.id, { credentials: {}, credentialId: credential.id });
      }
    }
  }
}

module.exports = { CredentialStore, normalizeCredential };
