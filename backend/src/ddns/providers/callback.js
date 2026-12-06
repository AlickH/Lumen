const { AppError } = require('../../errors');

function renderTemplate(template, vars) {
  return String(template ?? '').replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match));
}

async function syncRecord(record, change) {
  const config = record.credentials;
  if (!config.url) throw new AppError('自定义回调需要填写请求地址', { status: 400 });

  const vars = { ip: change.ip, domain: record.domain, type: change.type, zone: record.zone };
  const successKeyword = record.successKeyword || config.successKeyword;
  const url = renderTemplate(config.url, vars);
  const method = (config.method || 'GET').toUpperCase();
  const headers = { Accept: '*/*' };
  if (config.userAgent) headers['User-Agent'] = config.userAgent;
  if (config.headers) {
    const extra = JSON.parse(config.headers);
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) {
      throw new AppError('自定义回调的请求头必须是 JSON 对象', { status: 400 });
    }
    Object.assign(headers, extra);
  }
  if (config.username) {
    headers.Authorization = `Basic ${Buffer.from(`${config.username}:${config.password || ''}`).toString('base64')}`;
  }

  let body;
  if (method !== 'GET' && method !== 'HEAD') {
    const contentType = config.contentType || 'application/json';
    headers['Content-Type'] = contentType;
    if (config.body) {
      body = renderTemplate(config.body, vars);
    } else {
      body = JSON.stringify({ ip: change.ip, domain: record.domain, type: change.type });
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url, { method, headers, body, signal: controller.signal });
    const text = await response.text();
    if (!response.ok) {
      throw new AppError(`自定义回调返回 HTTP ${response.status}：${text.slice(0, 200)}`, { status: 502 });
    }
    if (successKeyword && !text.includes(successKeyword)) {
      throw new AppError(`自定义回调返回内容中没有成功标识「${successKeyword}」：${text.slice(0, 200)}`, { status: 502 });
    }
    return { type: change.type, changed: true, action: 'callback' };
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error.name === 'AbortError') throw new AppError('自定义回调请求超时', { status: 504 });
    throw new AppError(`自定义回调请求失败：${error.message}`, { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  id: 'callback',
  label: '自定义回调',
  credentialFields: [],
  supportsProxied: false,
  minTtl: 60,
  async sync(record, changes) {
    const results = [];
    for (const change of changes) results.push(await syncRecord(record, change));
    return results;
  },
  async removeTxt(record, domain) {
    const url = record.credentials.removeUrl;
    if (!url) return;
    const rendered = renderTemplate(url, { domain, zone: record.zone, type: 'TXT' });
    const response = await fetch(rendered, { method: record.credentials.removeMethod || 'POST' });
    if (!response.ok) {
      throw new AppError(`删除 TXT 记录失败：HTTP ${response.status}`, { status: 502 });
    }
  },
};
