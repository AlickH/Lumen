const { AppError } = require('../../errors');

function tokenOf(record) {
  const token = record.credentials.token;
  if (!token) throw new AppError('dynv6 需要填写 HTTP Token', { status: 400 });
  return token;
}

async function dynv6Request(token, path, method) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(`https://dynv6.com/api/v2${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new AppError(`dynv6 ${method} ${path} 返回 HTTP ${response.status}：${text.slice(0, 200)}`, {
        status: 502,
        code: 'upstream',
      });
    }
    return text ? JSON.parse(text) : null;
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error.name === 'AbortError') throw new AppError('dynv6 请求超时', { status: 504 });
    throw new AppError(`dynv6 请求失败：${error.message}`, { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}

async function findZone(token, zone) {
  const zones = await dynv6Request(token, '/zones', 'GET');
  const exact = (zones || []).find((item) => item.name === zone || item.name === `${zone}.dynv6.net`);
  if (!exact) throw new AppError(`dynv6 账号下找不到区域 ${zone}`, { status: 400 });
  return exact;
}

async function syncRecord(record, change) {
  const token = tokenOf(record);
  const zone = await findZone(token, record.zone);
  const records = await dynv6Request(token, `/zones/${zone.id}/records`, 'GET');
  const type = change.type === 'AAAA' ? 'AAAA' : 'A';
  const hostname = record.domain;
  const existing = (records || []).find((item) => item.name === hostname && item.type === type);
  if (existing && existing.data === change.ip) {
    return { type: change.type, changed: false, action: 'unchanged' };
  }
  if (existing) {
    await dynv6Request(token, `/zones/${zone.id}/records/${existing.id}`, 'PATCH');
    return { type: change.type, changed: true, action: 'updated' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(`https://dynv6.com/api/v2/zones/${zone.id}/records`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: hostname, type, data: change.ip, priority: 0, ttl: record.ttl || 60 }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const text = await response.text();
      throw new AppError(`dynv6 创建记录失败：HTTP ${response.status} ${text.slice(0, 200)}`, { status: 502 });
    }
  } finally {
    clearTimeout(timer);
  }
  return { type: change.type, changed: true, action: 'created' };
}

async function deleteRecord(record, domain) {
  const token = tokenOf(record);
  const zone = await findZone(token, record.zone);
  const records = await dynv6Request(token, `/zones/${zone.id}/records`, 'GET');
  for (const item of records || []) {
    if (item.name !== domain || item.type !== 'TXT') continue;
    await dynv6Request(token, `/zones/${zone.id}/records/${item.id}`, 'DELETE');
  }
}

module.exports = {
  id: 'dynv6',
  label: 'dynv6',
  credentialFields: [{ key: 'token', label: 'HTTP Token', type: 'password', required: true }],
  supportsProxied: false,
  async sync(record, changes) {
    const results = [];
    for (const change of changes) results.push(await syncRecord(record, change));
    return results;
  },
  async removeTxt(record, domain) {
    await deleteRecord(record, domain);
  },
};
