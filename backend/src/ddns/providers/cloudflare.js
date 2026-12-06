const { AppError } = require('../../errors');

const API_BASE = 'https://api.cloudflare.com/client/v4';

async function call(token, path, { method = 'GET', body } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.success === false) {
      const reason = data?.errors?.map((item) => `${item.code} ${item.message}`).join('; ') || `HTTP ${response.status}`;
      throw new AppError(`Cloudflare API 返回错误：${reason}`, { status: 502, code: 'upstream' });
    }
    return data.result;
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error.name === 'AbortError') throw new AppError('Cloudflare API 请求超时', { status: 504 });
    throw new AppError(`Cloudflare API 请求失败：${error.message}`, { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}

async function findZoneId(token, zone) {
  const zones = await call(token, `/zones?name=${encodeURIComponent(zone)}`);
  const exact = (zones || []).find((item) => item.name === zone);
  if (!exact) throw new AppError(`Cloudflare 账号下找不到区域 ${zone}`, { status: 400 });
  return exact.id;
}

async function syncRecord({ token, zone, domain, type, ip, ttl, proxied }) {
  const zoneId = await findZoneId(token, zone);
  const records = await call(
    token,
    `/zones/${zoneId}/dns_records?type=${type}&name=${encodeURIComponent(domain)}`,
  );
  const existing = (records || [])[0];
  const payload = {
    type,
    name: domain,
    content: ip,
    ttl: ttl || 1,
    proxied: type === 'A' || type === 'AAAA' ? Boolean(proxied) : false,
  };
  if (!existing) {
    await call(token, `/zones/${zoneId}/dns_records`, { method: 'POST', body: payload });
    return { changed: true, action: 'created' };
  }
  if (existing.content === ip && existing.ttl === payload.ttl && Boolean(existing.proxied) === payload.proxied) {
    return { changed: false, action: 'unchanged' };
  }
  await call(token, `/zones/${zoneId}/dns_records/${existing.id}`, { method: 'PUT', body: payload });
  return { changed: true, action: 'updated' };
}

async function deleteRecord({ token, zone, domain, type }) {
  const zoneId = await findZoneId(token, zone);
  const records = await call(token, `/zones/${zoneId}/dns_records?type=${type}&name=${encodeURIComponent(domain)}`);
  for (const record of records || []) {
    await call(token, `/zones/${zoneId}/dns_records/${record.id}`, { method: 'DELETE' });
  }
}

module.exports = {
  id: 'cloudflare',
  label: 'Cloudflare',
  credentialFields: [
    { key: 'token', label: 'API 令牌', type: 'password', required: true, hint: '需具备 Zone.DNS 编辑权限的区域令牌' },
  ],
  supportsProxied: true,
  // Cloudflare 允许 1（自动）。
  minTtl: 1,
  async sync(record, changes) {
    const token = record.credentials.token;
    if (!token) throw new AppError('Cloudflare 需要填写 API 令牌', { status: 400 });
    const results = [];
    for (const change of changes) {
      results.push({
        type: change.type,
        ...(await syncRecord({
          token,
          zone: record.zone,
          domain: record.domain,
          type: change.type,
          ip: change.ip,
          ttl: record.ttl,
          proxied: record.proxied,
        })),
      });
    }
    return results;
  },
  async removeTxt(record, domain) {
    await deleteRecord({ token: record.credentials.token, zone: record.zone, domain, type: 'TXT' });
  },
};
