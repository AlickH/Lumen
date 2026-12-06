const { AppError } = require('../errors');

// 旧版本把每个域名存成一条独立任务（带自己的凭据与取 IP 方式）。
// 迁移时按「服务商 + 凭据」合并成主配置，域名收进 records。
function isLegacyRecord(item) {
  return Boolean(item && item.domain && !Array.isArray(item.records));
}

function groupLegacyRecords(items) {
  const groups = new Map();
  for (const item of items) {
    if (!isLegacyRecord(item)) continue;
    const key = `${item.provider}|${item.credentialId || ''}`;
    if (!groups.has(key)) {
      groups.set(key, {
        name: item.providerLabel || item.name || item.provider,
        provider: item.provider,
        credentialId: item.credentialId || '',
        credentials: item.credentials || {},
        ipMode: item.ipMode || 'sources',
        ipCommand: item.ipCommand || '',
        ipInterface: item.ipInterface || '',
        enabled: item.enabled !== false,
        records: [],
      });
    }
    const group = groups.get(key);
    group.records.push({
      id: item.id,
      domain: item.domain,
      zone: item.zone,
      recordType: item.recordType || 'A',
      ttl: item.ttl || 600,
      proxied: Boolean(item.proxied),
      enabled: item.enabled !== false,
      remark: item.name || '',
      lastRunAt: item.lastRunAt || 0,
      lastResult: item.lastResult || '',
      lastMessage: item.lastMessage || '',
      lastIp: item.lastIp || '',
      lastIpV6: item.lastIpV6 || '',
      changedAt: item.changedAt || 0,
    });
  }
  return [...groups.values()];
}

module.exports = { isLegacyRecord, groupLegacyRecords };
