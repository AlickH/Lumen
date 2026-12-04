const net = require('node:net');
const os = require('node:os');
const { AppError } = require('../errors');

function isPublicIPv4(ip) {
  if (!net.isIPv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  if (a === 10 || a === 127 || a === 0) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 169 && b === 254) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a >= 224) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  return true;
}

function isPublicIPv6(ip) {
  if (!net.isIPv6(ip)) return false;
  const lower = ip.toLowerCase();
  if (lower === '::1' || lower === '::') return false;
  if (lower.startsWith('fe80') || lower.startsWith('fc') || lower.startsWith('fd')) return false;
  if (lower.startsWith('::ffff:')) return false;
  return true;
}

function normalizeIp(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const withoutBrackets = text.replace(/^\[|\]$/g, '');
  if (net.isIP(withoutBrackets)) return withoutBrackets;
  const match = text.match(/([0-9a-fA-F:.]*:[0-9a-fA-F:.]*|\d+\.\d+\.\d+\.\d+)/);
  if (match && net.isIP(match[1])) return match[1];
  return null;
}

async function fetchFromSource(url, family, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: 'follow' });
    if (!response.ok) return null;
    const text = await response.text();
    const ip = normalizeIp(text);
    if (!ip) return null;
    if (family === 4 && !net.isIPv4(ip)) return null;
    if (family === 6 && !net.isIPv6(ip)) return null;
    return ip;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function interfaceAddresses(family) {
  const found = [];
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    for (const entry of entries || []) {
      const isV4 = entry.family === 'IPv4' || entry.family === 4;
      const isV6 = entry.family === 'IPv6' || entry.family === 6;
      if (family === 4 && !isV4) continue;
      if (family === 6 && !isV6) continue;
      if (family === 4 && !isPublicIPv4(entry.address)) continue;
      if (family === 6 && !isPublicIPv6(entry.address)) continue;
      found.push({ name, address: entry.address });
    }
  }
  return found;
}

async function detectPublicIp({ family, sources, interfaceName, override, timeoutMs = 8000 }) {
  if (override) {
    const ip = normalizeIp(override);
    if (!ip) throw new AppError(`手动指定的 IPv${family} 地址无效：${override}`, { status: 400 });
    return { ip, source: 'override' };
  }
  if (interfaceName) {
    const match = interfaceAddresses(family).find((entry) => entry.name === interfaceName);
    if (!match) {
      throw new AppError(`网卡 ${interfaceName} 上没有找到公网 IPv${family} 地址`, { status: 400 });
    }
    return { ip: match.address, source: `interface:${interfaceName}` };
  }

  const attempts = [];
  for (const url of sources) {
    if (!url) continue;
    attempts.push(fetchFromSource(url, family, timeoutMs).then((ip) => ({ url, ip })));
    if (attempts.length >= 3) {
      const results = await Promise.all(attempts);
      const hit = results.find((item) => item.ip);
      if (hit) return { ip: hit.ip, source: hit.url };
      attempts.length = 0;
    }
  }
  if (attempts.length) {
    const results = await Promise.all(attempts);
    const hit = results.find((item) => item.ip);
    if (hit) return { ip: hit.ip, source: hit.url };
  }

  const local = interfaceAddresses(family)[0];
  if (local) return { ip: local.address, source: `interface:${local.name}` };

  throw new AppError(`无法获取公网 IPv${family} 地址：所有接口均返回失败`, { status: 502 });
}

module.exports = {
  detectPublicIp,
  normalizeIp,
  isPublicIPv4,
  isPublicIPv6,
  interfaceAddresses,
};
