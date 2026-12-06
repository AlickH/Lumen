const net = require('node:net');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { AppError } = require('../errors');

const execFileAsync = promisify(execFile);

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
    if (!response.ok) return { url, ip: null, error: `HTTP ${response.status}` };
    const ip = normalizeIp(await response.text());
    if (!ip) return { url, ip: null, error: '返回内容不是 IP' };
    if (family === 4 && !net.isIPv4(ip)) return { url, ip: null, error: '不是 IPv4' };
    if (family === 6 && !net.isIPv6(ip)) return { url, ip: null, error: '不是 IPv6' };
    return { url, ip, error: '' };
  } catch (error) {
    return { url, ip: null, error: error.name === 'AbortError' ? '超时' : error.message };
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

// 多源探测必须取得一致结论才采用：不同出口（多网卡、透明代理分流）会让
// 各个探测源返回不同地址，取「第一个响应的」会导致解析记录反复横跳。
function tally(candidates) {
  const groups = new Map();
  for (const item of candidates) {
    if (!groups.has(item.ip)) groups.set(item.ip, []);
    groups.get(item.ip).push(item.url);
  }
  return [...groups.entries()]
    .map(([ip, urls]) => ({ ip, urls, count: urls.length }))
    .sort((a, b) => b.count - a.count);
}

function describeResults(results) {
  return results
    .map((item) => `${item.url} → ${item.ip || `失败（${item.error || '未知'}）`}`)
    .join('；');
}

async function detectFromSources({ family, sources, timeoutMs }) {
  const list = (sources || []).filter(Boolean);
  if (!list.length) {
    throw new AppError(`没有配置 IPv${family} 探测接口`, { status: 400 });
  }

  const results = await Promise.all(list.map((url) => fetchFromSource(url, family, timeoutMs)));
  const candidates = results.filter((item) => item.ip);
  if (!candidates.length) {
    throw new AppError(`所有探测接口都失败了：${describeResults(results)}`, { status: 502 });
  }

  const groups = tally(candidates);
  const best = groups[0];
  const total = candidates.length;

  // 只要出现分歧就要求「严格多数」，否则宁可不动也不写错的地址。
  if (total >= 2 && best.count * 2 <= total) {
    const detail = groups.map((group) => `${group.ip}（${group.count} 票，${group.urls.join('、')}）`).join('；');
    throw new AppError(
      `探测结果不一致，已跳过本次同步以免解析记录反复变化：${detail}。请把探测接口收敛到同一出口，或在「设置 → 公网 IP 检测」中只保留一个可信接口`,
      { status: 409, code: 'inconsistent' },
    );
  }

  return {
    ip: best.ip,
    source: best.urls.join(', '),
    votes: `${best.count}/${total}`,
  };
}

async function detectFromCommand({ command, family, timeoutMs }) {
  const text = String(command || '').trim();
  if (!text) {
    throw new AppError('命令模式需要填写取 IP 的命令', { status: 400 });
  }
  try {
    const { stdout } = await execFileAsync('/bin/sh', ['-c', text], {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
    });
    const ip = normalizeIp(stdout);
    if (!ip) {
      throw new AppError(`命令输出里没有找到 IPv${family} 地址：${String(stdout).trim().slice(0, 200)}`, { status: 502 });
    }
    if (family === 4 && !net.isIPv4(ip)) {
      throw new AppError(`命令返回的不是 IPv4 地址：${ip}`, { status: 502 });
    }
    if (family === 6 && !net.isIPv6(ip)) {
      throw new AppError(`命令返回的不是 IPv6 地址：${ip}`, { status: 502 });
    }
    return { ip, source: `command: ${text.slice(0, 60)}`, votes: '1/1' };
  } catch (error) {
    if (error instanceof AppError) throw error;
    const detail = error.stderr ? String(error.stderr).trim().slice(0, 200) : error.message;
    throw new AppError(`执行取 IP 命令失败：${detail}`, { status: 502 });
  }
}

// 路由器模式：登录路由器执行命令，从输出里取 WAN 地址。
// 需要用户提供主机、账号与命令（不同厂商命令不同，不做硬编码猜测）。
async function detectFromRouter({ router, family, timeoutMs }) {
  const host = String(router?.host || '').trim();
  const username = String(router?.username || '').trim();
  const password = String(router?.password || '');
  const command = String(router?.command || '').trim();
  if (!host || !command) {
    throw new AppError('路由器模式需要填写路由器地址与执行命令', { status: 400 });
  }

  const base = ['-o', 'StrictHostKeyChecking=no', '-o', `ConnectTimeout=${Math.ceil(timeoutMs / 1000)}`, '-o', 'BatchMode=no'];
  if (router.port) base.push('-p', String(router.port));
  const target = username ? `${username}@${host}` : host;

  // 有密码时用 sshpass；没有则依赖免密登录。
  const needsPassword = Boolean(password);
  const cmd = needsPassword ? 'sshpass' : 'ssh';
  const args = needsPassword
    ? ['-p', password, 'ssh', ...base, target, command]
    : [...base, target, command];

  try {
    const { stdout } = await execFileAsync(cmd, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 });
    const ip = normalizeIp(stdout);
    if (!ip) {
      throw new AppError(`路由器输出里没有找到 IPv${family} 地址：${String(stdout).trim().slice(0, 200)}`, { status: 502 });
    }
    if (family === 4 && !net.isIPv4(ip)) throw new AppError(`路由器返回的不是 IPv4：${ip}`, { status: 502 });
    if (family === 6 && !net.isIPv6(ip)) throw new AppError(`路由器返回的不是 IPv6：${ip}`, { status: 502 });
    return { ip, source: `router: ${host}`, votes: '1/1' };
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error.code === 'ENOENT') {
      throw new AppError(`无法执行 ${cmd}：请先安装 ${needsPassword ? 'sshpass' : 'ssh 客户端'}`, { status: 500 });
    }
    if (!needsPassword) {
      const detail = error.stderr ? String(error.stderr).trim().slice(0, 200) : error.message;
      throw new AppError(`SSH 登录路由器失败：${detail}`, { status: 502 });
    }
    const detail = error.stderr ? String(error.stderr).trim().slice(0, 200) : error.message;
    throw new AppError(`连接路由器失败：${detail}`, { status: 502 });
  }
}

async function detectPublicIp({
  family,
  mode = 'sources',
  sources,
  interfaceName,
  command,
  router,
  override,
  timeoutMs = 8000,
}) {
  if (override) {
    const ip = normalizeIp(override);
    if (!ip) throw new AppError(`手动指定的 IPv${family} 地址无效：${override}`, { status: 400 });
    return { ip, source: 'override', votes: 'manual' };
  }

  if (mode === 'command') {
    return detectFromCommand({ command, family, timeoutMs });
  }

  if (mode === 'interface') {
    if (!interfaceName) {
      throw new AppError('本机网卡模式需要填写网卡名称', { status: 400 });
    }
    const match = interfaceAddresses(family).find((entry) => entry.name === interfaceName);
    if (!match) {
      throw new AppError(`网卡 ${interfaceName} 上没有找到公网 IPv${family} 地址`, { status: 400 });
    }
    return { ip: match.address, source: `interface:${interfaceName}`, votes: 'local' };
  }

  if (mode === 'router') {
    return detectFromRouter({ router, family, timeoutMs });
  }

  return detectFromSources({ family, sources, timeoutMs });
}

module.exports = {
  detectPublicIp,
  detectFromSources,
  detectFromCommand,
  detectFromRouter,
  normalizeIp,
  isPublicIPv4,
  isPublicIPv6,
  interfaceAddresses,
};
