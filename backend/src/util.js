const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true });
}

async function writeFileAtomic(file, data, mode) {
  await ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  await fs.writeFile(tmp, data);
  if (mode !== undefined) await fs.chmod(tmp, mode);
  await fs.rename(tmp, file);
}

async function readJson(file, fallback = null) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

async function writeJson(file, value, mode) {
  await writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`, mode);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanText(value, max = 200) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}

function cleanMultiline(value, max = 8000) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);
}

function requireEnum(value, allowed, field) {
  if (!allowed.includes(value)) {
    const error = new Error(`${field} 取值无效：${value}`);
    error.status = 400;
    throw error;
  }
  return value;
}

function requireText(value, field, { max = 200, pattern } = {}) {
  const text = cleanText(value, max);
  if (!text) {
    const error = new Error(`${field} 不能为空`);
    error.status = 400;
    throw error;
  }
  if (pattern && !pattern.test(text)) {
    const error = new Error(`${field} 格式不正确`);
    error.status = 400;
    throw error;
  }
  return text;
}

function requirePort(value, field) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    const error = new Error(`${field} 必须是 1-65535 的端口`);
    error.status = 400;
    throw error;
  }
  return port;
}

function assertNoPortConflict(target) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', (error) => {
      const wrapped = new Error(error.code === 'EADDRINUSE' ? `端口 ${target.port} 已被占用` : error.message);
      wrapped.status = 400;
      reject(wrapped);
    });
    server.listen(target.port, target.host || '0.0.0.0', () => server.close(resolve));
  });
}

function cleanNumber(value, { min = 0, max = Number.MAX_SAFE_INTEGER, fallback = 0 } = {}) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function randomId(prefix = '') {
  return `${prefix}${crypto.randomBytes(6).toString('hex')}`;
}

module.exports = {
  sleep,
  ensureDir,
  writeFileAtomic,
  readJson,
  writeJson,
  isPlainObject,
  cleanText,
  cleanMultiline,
  requireEnum,
  requireText,
  requirePort,
  assertNoPortConflict,
  cleanNumber,
  randomId,
};
