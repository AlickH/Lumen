const { AppError } = require('../../errors');

const ENDPOINT = 'https://dnsapi.cn';

async function call(record, action, params) {
  const tokenId = record.credentials.tokenId;
  const token = record.credentials.token;
  if (!tokenId || !token) {
    throw new AppError('腾讯云 DNSPod 需要填写 Token ID 与 Token', { status: 400 });
  }
  const body = new URLSearchParams({
    login_token: `${tokenId},${token}`,
    format: 'json',
    ...params,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(`${ENDPOINT}/${action}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'Lumen/1.0 (fnOS)',
      },
      body: body.toString(),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => null);
    if (!data || !data.status) {
      throw new AppError(`DNSPod ${action} 返回内容无法解析（HTTP ${response.status}）`, { status: 502 });
    }
    if (data.status.code !== '1') {
      throw new AppError(`DNSPod ${action} 失败：${data.status.code} ${data.status.message || ''}`.trim(), {
        status: 502,
        code: 'upstream',
      });
    }
    return data;
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error.name === 'AbortError') throw new AppError('DNSPod 请求超时', { status: 504 });
    throw new AppError(`DNSPod 请求失败：${error.message}`, { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}

function relativeName(record) {
  const value = record.domain === record.zone ? '@' : record.domain.slice(0, record.domain.length - record.zone.length - 1);
  return value || '@';
}

async function syncRecord(record, change) {
  const type = ['A', 'AAAA', 'CNAME', 'TXT'].includes(change.type) ? change.type : 'A';
  const subDomain = relativeName(record);
  const line = record.line || '默认';

  const listed = await call(record, 'Record.List', {
    domain: record.zone,
    sub_domain: subDomain === '@' ? '' : subDomain,
    record_type: type,
  });
  const existing = (listed.records || []).find((item) => item.type === type);
  if (existing && existing.value === change.ip) {
    return { type: change.type, changed: false, action: 'unchanged' };
  }

  const base = {
    domain: record.zone,
    sub_domain: subDomain,
    record_type: type,
    record_line: line,
    value: change.ip,
    ttl: String(record.ttl || 600),
  };

  if (existing) {
    await call(record, 'Record.Modify', { ...base, record_id: existing.id });
    return { type: change.type, changed: true, action: 'updated' };
  }
  await call(record, 'Record.Create', base);
  return { type: change.type, changed: true, action: 'created' };
}

async function deleteRecord(record, domain) {
  const subDomain = domain === record.zone ? '@' : domain.slice(0, domain.length - record.zone.length - 1);
  const listed = await call(record, 'Record.List', {
    domain: record.zone,
    sub_domain: subDomain === '@' ? '' : subDomain,
    record_type: 'TXT',
  });
  for (const item of listed.records || []) {
    if (item.type !== 'TXT') continue;
    await call(record, 'Record.Remove', { domain: record.zone, record_id: item.id });
  }
}

module.exports = {
  id: 'dnspod',
  label: '腾讯云 DNSPod',
  credentialFields: [
    { key: 'tokenId', label: 'Token ID', type: 'text', required: true },
    { key: 'token', label: 'Token', type: 'password', required: true },
  ],
  supportsProxied: false,
  // DNSPod 要求 TTL ≥ 600。
  minTtl: 600,
  async sync(record, changes) {
    const results = [];
    for (const change of changes) results.push(await syncRecord(record, change));
    return results;
  },
  async removeTxt(record, domain) {
    await deleteRecord(record, domain);
  },
};
