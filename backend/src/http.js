const { AppError } = require('./errors');

async function request(url, { method = 'GET', headers = {}, body, timeoutMs = 15000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method,
      headers,
      body,
      signal: controller.signal,
    });
    const text = await response.text();
    let data = text;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!response.ok) {
      throw new AppError(`请求 ${new URL(url).host} 失败：HTTP ${response.status}`, {
        status: 502,
        code: 'upstream',
        details: typeof data === 'string' ? data.slice(0, 400) : data,
      });
    }
    return data;
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error.name === 'AbortError') {
      throw new AppError(`请求 ${new URL(url).host} 超时`, { status: 504, code: 'timeout' });
    }
    throw new AppError(`请求 ${new URL(url).host} 失败：${error.message}`, { status: 502, code: 'network' });
  } finally {
    clearTimeout(timer);
  }
}

function buildQuery(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    search.set(key, String(value));
  }
  return search.toString();
}

async function fetchText(url, options = {}) {
  const data = await request(url, options);
  return typeof data === 'string' ? data : JSON.stringify(data);
}

module.exports = { request, fetchText, buildQuery };
